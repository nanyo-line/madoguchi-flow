# データ層: SQLite と PostgreSQL を、同じ呼び出し方で使えるようにする（設計メモ: データ層を分けて作る）
# 切り替えは config.json の database.kind で行う。呼び出し側の SQL は ? 記法で統一し、PostgreSQL では %s へ置き換える
import os
import threading

_lock = threading.RLock()

# id を自動で振る表（INSERT の戻り値として id が要る表）
_ID_TABLES = {"visits", "orders", "events", "procedures", "life_events", "conditions", "departments", "sections", "work_segments"}

_COLUMNS = """
  visits(id {ID}, number INTEGER NOT NULL, date TEXT NOT NULL, created_at TEXT NOT NULL,
         purposes TEXT NOT NULL, proxy INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL);
  orders(id {ID}, visit_id INTEGER NOT NULL, procedure_id TEXT NOT NULL, procedure_name TEXT NOT NULL,
         dept_id TEXT NOT NULL, counter_type TEXT NOT NULL, seat_no INTEGER,
         prereq_type TEXT NOT NULL DEFAULT 'なし', prereq_order_id INTEGER, status TEXT NOT NULL,
         wait_since TEXT, queue_key REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
  events(id {ID}, visit_id INTEGER, order_id INTEGER, kind TEXT NOT NULL, detail TEXT, at TEXT NOT NULL);
  procedures(id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT, dept_id TEXT, counter_type TEXT,
             version INTEGER NOT NULL DEFAULT 1);
  life_events(id TEXT PRIMARY KEY, name TEXT NOT NULL);
  conditions(id TEXT PRIMARY KEY, event_id TEXT NOT NULL, procedure_id TEXT NOT NULL, question TEXT,
             is_base INTEGER NOT NULL DEFAULT 0);
  prerequisites(procedure_id TEXT NOT NULL, prereq_procedure_id TEXT NOT NULL, type TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(procedure_id, prereq_procedure_id));
  departments(id TEXT PRIMARY KEY, name TEXT NOT NULL);
  sections(id {ID}, category TEXT NOT NULL, dept_id TEXT NOT NULL, name TEXT NOT NULL);
  counter_settings(dept_id TEXT NOT NULL, counter_type TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
                   PRIMARY KEY(dept_id, counter_type));
  calendar_cells(dept_id TEXT NOT NULL, counter_type TEXT NOT NULL, weekday INTEGER NOT NULL,
                 band TEXT NOT NULL, date TEXT NOT NULL, available INTEGER NOT NULL,
                 seats INTEGER NOT NULL DEFAULT 1,
                 PRIMARY KEY(dept_id, counter_type, weekday, band, date));
  seat_states(dept_id TEXT NOT NULL, counter_type TEXT NOT NULL, date TEXT NOT NULL, seat_no INTEGER NOT NULL,
              status TEXT NOT NULL, PRIMARY KEY(dept_id, counter_type, date, seat_no));
  reception_purposes(label TEXT PRIMARY KEY, sort_order INTEGER NOT NULL DEFAULT 0,
                     route_type TEXT NOT NULL DEFAULT 'general',
                     dept_id TEXT NOT NULL DEFAULT '', counter_type TEXT NOT NULL DEFAULT '');
  work_tasks(id TEXT PRIMARY KEY, dept_id TEXT NOT NULL, name TEXT NOT NULL,
             category TEXT NOT NULL DEFAULT '手続き', procedure_id TEXT NOT NULL DEFAULT '',
             counter_type TEXT NOT NULL DEFAULT '手続き用窓口', enabled INTEGER NOT NULL DEFAULT 1);
  work_segments(id {ID}, order_id INTEGER NOT NULL, task_id TEXT NOT NULL DEFAULT '',
                task_name TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT);
  settings(key TEXT PRIMARY KEY, value TEXT);
"""


def _schema(id_type):
    return "\n".join(f"CREATE TABLE IF NOT EXISTS {stmt.strip()};"
                     for stmt in _COLUMNS.format(ID=id_type).split(";") if stmt.strip())


SQLITE_SCHEMA = _schema("INTEGER PRIMARY KEY AUTOINCREMENT")
PG_SCHEMA = _schema("SERIAL PRIMARY KEY")


class SQLiteDB:
    def __init__(self, path):
        import sqlite3
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.lock = _lock

    def init_schema(self):
        with self.lock:
            self.conn.executescript(SQLITE_SCHEMA)
            self.conn.commit()

    def q(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql, args).fetchall()]

    def one(self, sql, args=()):
        rows = self.q(sql, args)
        return rows[0] if rows else None

    def run(self, sql, args=()):
        with self.lock:
            cur = self.conn.execute(sql, args)
            self.conn.commit()
            return cur.lastrowid

    def run_many(self, sql, seq):
        with self.lock:
            self.conn.executemany(sql, seq)
            self.conn.commit()


def _table_of_insert(sql):
    parts = sql.replace("INSERT OR IGNORE INTO", "INSERT INTO").split()
    if len(parts) >= 3 and parts[0].upper() == "INSERT" and parts[1].upper() == "INTO":
        return parts[2].split("(")[0].strip().lower()
    return None


class PostgresDB:
    """psycopg（第3版）を優先し、無ければ psycopg2 を使う"""

    def __init__(self, dsn):
        self.lock = _lock
        try:
            import psycopg
            from psycopg.rows import dict_row
            self.conn = psycopg.connect(dsn, row_factory=dict_row, autocommit=True)
            self._v3 = True
        except ImportError:
            import psycopg2
            import psycopg2.extras
            self.conn = psycopg2.connect(dsn)
            self.conn.autocommit = True
            self._v3 = False

    @staticmethod
    def _tr(sql):
        return sql.replace("INSERT OR IGNORE", "INSERT").replace("?", "%s")

    def init_schema(self):
        with self.lock:
            for stmt in PG_SCHEMA.split(";"):
                if stmt.strip():
                    self._exec(stmt)

    def _exec(self, sql, args=()):
        sql = self._tr(sql)
        if self._v3:
            return self.conn.execute(sql, args or None)
        cur = self.conn.cursor()
        cur.execute(sql, args or None)
        return cur

    def q(self, sql, args=()):
        with self.lock:
            cur = self._exec(sql, args)
            rows = cur.fetchall()
            if self._v3:
                return [dict(r) for r in rows]
            cols = [d[0] for d in cur.description]
            return [dict(zip(cols, r)) for r in rows]

    def one(self, sql, args=()):
        rows = self.q(sql, args)
        return rows[0] if rows else None

    def run(self, sql, args=()):
        with self.lock:
            table = _table_of_insert(sql)
            if table in _ID_TABLES and "RETURNING" not in sql.upper():
                sql = sql.rstrip().rstrip(";") + " RETURNING id"
                cur = self._exec(sql, args)
                row = cur.fetchone()
                if row is None:
                    return None
                return row["id"] if isinstance(row, dict) else row[0]
            self._exec(sql, args)
            return None

    def run_many(self, sql, seq):
        with self.lock:
            sql = self._tr(sql)
            if self._v3:
                with self.conn.cursor() as cur:
                    cur.executemany(sql, list(seq))
            else:
                cur = self.conn.cursor()
                cur.executemany(sql, list(seq))


def make_db(cfg, base_dir):
    """config.json の database 欄からデータ層を作る。無ければ SQLite（従来どおり）"""
    dbcfg = (cfg or {}).get("database") or {}
    kind = dbcfg.get("kind", "sqlite")
    if kind == "postgres":
        dsn = os.environ.get("MADOGUCHI_PG_DSN") or dbcfg.get("dsn")
        if not dsn:
            raise RuntimeError("PostgreSQLの接続先がありません。環境変数 MADOGUCHI_PG_DSN か config.json の database.dsn を設定してください")
        db = PostgresDB(dsn)
    else:
        path = os.path.join(base_dir, (cfg or {}).get("db_path", "data/madoguchi.db"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        db = SQLiteDB(path)
    db.init_schema()
    return db


# 互換: 従来の DB(path) 呼び出し（テスト用）
DB = SQLiteDB
