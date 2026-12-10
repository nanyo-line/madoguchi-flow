# 初期化: データベースを作り、初期データを入れる（設定定義書の手順3）
# 実行: python3 src/init_db.py
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import DB
import core

BASE = os.path.dirname(os.path.abspath(__file__))


def load_config():
    with open(os.path.join(BASE, "config.json"), encoding="utf-8") as f:
        return json.load(f)


DEPT_BY_CATEGORY = {
    "住民": "住民課", "戸籍": "住民課",
    "国保": "保険年金課",
    "税": "税務課",
    "子育て": "福祉課", "介護": "福祉課", "障がい": "福祉課",
    "教育": "福祉課", "環境": "福祉課", "住宅": "福祉課", "水道": "福祉課",
}
DEPARTMENTS = ["住民課", "税務課", "福祉課", "保険年金課"]
COUNTERS = {
    "住民課": ["総合窓口", "証明書の案内窓口", "手続き用窓口"],
    "税務課": ["手続き用窓口"],
    "福祉課": ["手続き用窓口"],
    "保険年金課": ["手続き用窓口"],
}
# デモ用の前提データの見本（転入届が前提になるつながり）。他はすべて「なし」
PREREQ_SEED = [
    ("国保-001", "住民-001", "必須"), ("国保-011", "住民-001", "必須"),
    ("国保-012", "住民-001", "必須"), ("子育て-001", "住民-001", "必須"),
    ("子育て-005", "住民-001", "必須"), ("介護-001", "住民-001", "必須"),
    ("住民-004", "住民-001", "先が望ましい"), ("住民-006", "住民-001", "先が望ましい"),
]


def counter_type_for(dept, name):
    if dept == "住民課" and "証明書" in name:
        return "証明書の案内窓口"
    return "手続き用窓口"


def seed_from_initial_json(db, seed_path):
    """実機で確定した初期設定一式（initial_seed.json）をDBへ投入する"""
    if not os.path.exists(seed_path):
        return False
    with open(seed_path, encoding="utf-8") as f:
        seed = json.load(f)
    pk_tables = [
        ("departments", ["id", "name"]),
        ("life_events", ["id", "name"]),
        ("counter_settings", ["dept_id", "counter_type", "enabled"]),
        ("reception_purposes", ["label", "sort_order", "route_type", "dept_id", "counter_type"]),
        ("procedures", ["id", "name", "category", "dept_id", "counter_type", "version"]),
        ("conditions", ["id", "event_id", "procedure_id", "question", "is_base"]),
        ("prerequisites", ["procedure_id", "prereq_procedure_id", "type", "note", "version"]),
        ("calendar_cells", ["dept_id", "counter_type", "weekday", "band", "date", "available", "seats"]),
    ]
    for tbl, cols in pk_tables:
        rows = seed.get(tbl) or []
        if rows:
            sql = f"INSERT OR IGNORE INTO {tbl}({', '.join(cols)}) VALUES({', '.join('?' for _ in cols)})"
            db.run_many(sql, [tuple(r[k] for k in cols) for r in rows])
    sec_rows = seed.get("sections") or []
    if sec_rows and db.one("SELECT COUNT(*) AS c FROM sections")["c"] == 0:
        db.run_many("INSERT INTO sections(category, dept_id, name) VALUES(?,?,?)",
                    [(r["category"], r["dept_id"], r["name"]) for r in sec_rows])
    return True


def main():
    cfg = load_config()
    from db import make_db
    db = make_db(cfg, BASE)
    if db.one("SELECT COUNT(*) AS c FROM procedures")["c"] > 0:
        print("すでに初期化されています。再初期化する場合は、データベースを空にしてから実行してください")
        return
    seed_path = os.path.join(BASE, "initial_seed.json")
    if seed_from_initial_json(db, seed_path):
        print("初期化が終わりました（initial_seed.json を使用）")
        print(f"手続き {db.one('SELECT COUNT(*) AS c FROM procedures')['c']} 件、条件 {db.one('SELECT COUNT(*) AS c FROM conditions')['c']} 件、部署 {db.one('SELECT COUNT(*) AS c FROM departments')['c']} 件")
        return
    master_path = os.path.join(BASE, cfg.get("master_path", "../../life-event-navigator/src/master.json"))
    with open(master_path, encoding="utf-8") as f:
        master = json.load(f)
    cats = {c["category_id"]: c["code"] for c in master["categories"]}
    db.run_many("INSERT INTO departments(id, name) VALUES(?,?)", [(d, d) for d in DEPARTMENTS])
    db.run_many("INSERT INTO life_events(id, name) VALUES(?,?)",
                [(e["event_id"], e["name"]) for e in master["events"] if not e.get("deleted")])
    proc_rows = []
    for p in master["procedures"]:
        if p.get("deleted"):
            continue
        dept = DEPT_BY_CATEGORY.get(cats.get(p["category_id"], "他"), "福祉課")
        proc_rows.append((p["proc_no"], p["short_name"], cats.get(p["category_id"], ""), dept,
                          counter_type_for(dept, p["short_name"]), 1))
    proc_rows.append(("SEL", "選定", "", "住民課", "総合窓口", 1))
    db.run_many("INSERT INTO procedures(id, name, category, dept_id, counter_type, version) VALUES(?,?,?,?,?,?)", proc_rows)
    db.run_many("INSERT OR IGNORE INTO conditions(id, event_id, procedure_id, question, is_base) VALUES(?,?,?,?,?)",
                [(c["condition_id"], c["event_id"], c["proc_no"], c.get("question"), 1 if c.get("is_base") else 0)
                 for c in master["conditions"] if not c.get("deleted")])
    db.run_many("INSERT OR IGNORE INTO prerequisites(procedure_id, prereq_procedure_id, type, version) VALUES(?,?,?,1)",
                PREREQ_SEED)
    # 窓口カレンダー表の既定値: 平日 8:30-17:15 を白（対応可）、席は1。土日は黒
    cal_rows = []
    for dept, counters in COUNTERS.items():
        for ct in counters:
            for wd in range(7):
                for band in core.BANDS:
                    cal_rows.append((dept, ct, wd, band, 1 if wd <= 4 else 0))
    db.run_many("INSERT OR IGNORE INTO calendar_cells(dept_id, counter_type, weekday, band, date, available, seats)"
                " VALUES(?,?,?,?,'',?,1)", cal_rows)
    print("初期化が終わりました")
    print(f"手続き {db.one('SELECT COUNT(*) AS c FROM procedures')['c']} 件、条件 {db.one('SELECT COUNT(*) AS c FROM conditions')['c']} 件")


if __name__ == "__main__":
    main()
