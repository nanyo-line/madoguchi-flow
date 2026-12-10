# Webサーバー: Python 3 標準ライブラリだけ（設定定義書の決めごと）
# 起動: python3 src/server.py
import csv
import hashlib
import io
import json
import os
import secrets
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import DB
import core
import init_db

BASE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(BASE, "static")

with open(os.path.join(BASE, "config.json"), encoding="utf-8") as f:
    CFG = json.load(f)
core.IGNORE_SCHEDULE = bool(CFG.get("test_ignore_schedule", False))

from db import make_db
db = make_db(CFG, BASE)


def ensure_sections(database):
    database.init_schema()
    if hasattr(database, "conn"):
        cols = [r["name"] for r in database.q("PRAGMA table_info(sections)")]
        if "id" not in cols:
            old_rows = database.q("SELECT category, dept_id, name FROM sections")
            database.run("DROP TABLE sections")
            database.init_schema()
            if old_rows:
                database.run_many("INSERT INTO sections(category, dept_id, name) VALUES(?,?,?)",
                                  [(r["category"], r["dept_id"], r["name"]) for r in old_rows])
        pcols = [r["name"] for r in database.q("PRAGMA table_info(prerequisites)")]
        if "note" not in pcols:
            database.run("ALTER TABLE prerequisites ADD COLUMN note TEXT NOT NULL DEFAULT ''")
    core.ensure_work_tasks_seed(database)
    cnt = database.one("SELECT COUNT(*) AS c FROM sections")
    if cnt and cnt["c"] == 0:
        defaults = [
            ("住民", "住民課", "住民係"), ("戸籍", "住民課", "戸籍係"), ("国保", "保険年金課", "国保年金係"),
            ("税", "税務課", "税務係"), ("子育て", "福祉課", "子育て支援係"), ("介護", "福祉課", "介護保険係"),
            ("障がい", "福祉課", "障がい福祉係"), ("教育", "福祉課", "教育総務係"), ("環境", "福祉課", "環境衛生係"),
            ("住宅", "福祉課", "住宅係"), ("水道", "福祉課", "水道係"),
        ]
        database.run_many("INSERT INTO sections(category, dept_id, name) VALUES(?,?,?)", defaults)
    existing_counters = database.q("SELECT DISTINCT dept_id, counter_type FROM calendar_cells")
    if existing_counters:
        database.run_many("INSERT OR IGNORE INTO counter_settings(dept_id, counter_type, enabled) VALUES(?,?,1)",
                          [(r["dept_id"], r["counter_type"]) for r in existing_counters])
    rp_cnt = database.one("SELECT COUNT(*) AS c FROM reception_purposes")
    if rp_cnt and rp_cnt["c"] == 0:
        tax_dept = database.one("SELECT id FROM departments WHERE id='税務課'")
        ins_dept = database.one("SELECT dept_id FROM procedures WHERE category='国保' LIMIT 1")
        ins_id = ins_dept["dept_id"] if ins_dept else ("市民課" if database.one("SELECT 1 FROM departments WHERE id='市民課'") else "保険年金課")
        rp_defaults = [
            ("転入（市外から引っ越し）", 1, "general", "", ""),
            ("転出（市外へ引っ越し）", 2, "general", "", ""),
            ("転居（市内での引っ越し）", 3, "general", "", ""),
            ("赤ちゃんが生まれた", 4, "general", "", ""),
            ("結婚", 5, "general", "", ""),
            ("離婚", 6, "general", "", ""),
            ("おくやみ", 7, "general", "", ""),
            ("証明書がほしい", 8, "general", "", ""),
            ("保険のこと", 9, "direct" if ins_id else "general", ins_id, "手続き用窓口" if ins_id else ""),
            ("税金のこと", 10, "direct" if tax_dept else "general", "税務課" if tax_dept else "", "手続き用窓口" if tax_dept else ""),
            ("その他・分からない", 11, "general", "", ""),
        ]
        database.run_many(
            "INSERT OR IGNORE INTO reception_purposes(label, sort_order, route_type, dept_id, counter_type) VALUES(?,?,?,?,?)",
            rp_defaults)
    else:
        if database.one("SELECT 1 FROM reception_purposes WHERE label='保険・年金のこと'") and not database.one("SELECT 1 FROM reception_purposes WHERE label='保険のこと'"):
            database.run("UPDATE reception_purposes SET label='保険のこと' WHERE label='保険・年金のこと'")
    # 「他」分野を廃止し、未移行の手続きを適切な分野・担当課へマッピングする
    database.run("DELETE FROM sections WHERE category='他'")
    other_map = [
        ("戸籍", "住民課", "他-001"),
        ("税", "税務課", "他-002"),
        ("環境", "福祉課", "他-003"),
        ("環境", "福祉課", "他-004"),
        ("子育て", "福祉課", "他-005"),
    ]
    for cat, dept, pid in other_map:
        database.run("UPDATE procedures SET category=?, dept_id=? WHERE id=? AND category='他'", (cat, dept, pid))
    database.run("DELETE FROM orders WHERE visit_id NOT IN (SELECT id FROM visits)")


ensure_sections(db)
TOKENS = set()


def admin_token():
    return hashlib.sha256((CFG.get("admin_pass_sha256", "") + ":fd_session").encode()).hexdigest()


def admin_ok(handler, token=None):
    tok = token if token is not None else handler.headers.get("X-Admin-Token")
    return tok in TOKENS or tok == admin_token()


CSV_TARGETS = {
    "departments": ["id", "name"],
    "sections": ["category", "dept_id", "name"],
    "counter_settings": ["dept_id", "counter_type", "enabled"],
    "reception_purposes": ["label", "sort_order", "route_type", "dept_id", "counter_type"],
    "procedures": ["id", "name", "category", "dept_id", "counter_type", "version"],
    "prerequisites": ["procedure_id", "prereq_procedure_id", "type", "note", "version"],
    "calendar_cells": ["dept_id", "counter_type", "weekday", "band", "available", "seats"],
    "work_tasks": ["id", "dept_id", "name", "category", "procedure_id", "counter_type", "enabled"],
}
CSV_LABELS = {
    "departments": ["課ID", "課名"],
    "sections": ["分野コード", "課ID", "係名"],
    "counter_settings": ["課ID", "窓口名", "受付状態"],
    "reception_purposes": ["用件名", "表示順", "案内ルート", "課ID", "窓口名"],
    "procedures": ["手続きID", "手続き名", "分野コード", "課ID", "窓口名", "版"],
    "prerequisites": ["手続きID", "前提手続きID", "種別", "案内メモ", "版"],
    "calendar_cells": ["課ID", "窓口名", "曜日", "時間帯", "対応可否", "席数"],
    "work_tasks": ["業務ID", "課ID", "業務名", "区分", "紐づく手続きID", "窓口名", "有効"],
}


def export_config_csv(database, target):
    if target not in CSV_TARGETS:
        raise ValueError("不正な出力対象です")
    cols = CSV_TARGETS[target]
    labels = CSV_LABELS[target]
    if target == "procedures":
        rows = database.q(f"SELECT {', '.join(cols)} FROM procedures WHERE id<>'SEL' ORDER BY category, id")
    elif target == "calendar_cells":
        rows = database.q(f"SELECT {', '.join(cols)} FROM calendar_cells WHERE date='' ORDER BY dept_id, counter_type, weekday, band")
    elif target == "reception_purposes":
        rows = database.q(f"SELECT {', '.join(cols)} FROM reception_purposes ORDER BY sort_order, label")
    elif target == "sections":
        rows = database.q(f"SELECT {', '.join(cols)} FROM sections ORDER BY dept_id, category")
    else:
        rows = database.q(f"SELECT {', '.join(cols)} FROM {target} ORDER BY 1")
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(labels)
    for r in rows:
        w.writerow([r[c] if r[c] is not None else "" for c in cols])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def import_config_csv(database, target, csv_text):
    if target not in CSV_TARGETS:
        raise ValueError("不正な取込対象です")
    cols = CSV_TARGETS[target]
    labels = CSV_LABELS[target]
    label_to_col = dict(zip(labels, cols))
    reader = csv.DictReader(io.StringIO((csv_text or "").lstrip("\ufeff")))
    if not reader.fieldnames:
        raise ValueError("CSVヘッダーが見つかりません")
    reader.fieldnames = [label_to_col.get(h.strip(), h.strip()) for h in reader.fieldnames]
    if any(c not in reader.fieldnames for c in cols):
        raise ValueError(f"必要な列が足りません（必須列: {', '.join(labels)}）")
    rows = []
    for idx, raw in enumerate(reader, 2):
        row = {c: (raw.get(c) or "").strip() for c in cols}
        if not any(row.values()):
            continue
        if target == "departments":
            if not row["id"] or not row["name"]:
                raise ValueError(f"{idx}行目: id と name は必須です")
        elif target == "sections":
            if not row["category"] or not row["dept_id"] or not row["name"]:
                raise ValueError(f"{idx}行目: category, dept_id, name は必須です")
        elif target == "counter_settings":
            if not row["dept_id"] or not row["counter_type"]:
                raise ValueError(f"{idx}行目: dept_id と counter_type は必須です")
            row["enabled"] = 1 if str(row["enabled"]) in ("1", "true", "True", "有効", "受け付ける") else 0
        elif target == "reception_purposes":
            if not row["label"] or row["route_type"] not in ("general", "direct"):
                raise ValueError(f"{idx}行目: label と route_type（general / direct）を確認してください")
            row["sort_order"] = int(row["sort_order"] or idx)
            if row["route_type"] == "direct" and (not row["dept_id"] or not row["counter_type"]):
                raise ValueError(f"{idx}行目: direct の場合は dept_id と counter_type が必須です")
            if row["route_type"] == "general":
                row["dept_id"] = ""
                row["counter_type"] = ""
        elif target == "procedures":
            if not row["id"] or not row["name"] or not row["dept_id"] or not row["counter_type"]:
                raise ValueError(f"{idx}行目: id, name, dept_id, counter_type は必須です")
            if row["id"] == "SEL":
                continue
            row["version"] = int(row["version"] or 1)
        elif target == "prerequisites":
            if not row["procedure_id"] or not row["prereq_procedure_id"] or row["type"] not in ("必須", "先が望ましい", "なし"):
                raise ValueError(f"{idx}行目: procedure_id, prereq_procedure_id, type（必須／先が望ましい／なし）を確認してください")
            row["version"] = int(row["version"] or 1)
        elif target == "calendar_cells":
            if not row["dept_id"] or not row["counter_type"] or not row["band"]:
                raise ValueError(f"{idx}行目: dept_id, counter_type, band は必須です")
            row["weekday"] = int(row["weekday"])
            row["available"] = 1 if str(row["available"]) in ("1", "true", "True", "可") else 0
            row["seats"] = max(0, int(row["seats"] or 0))
        elif target == "work_tasks":
            if not row["id"] or not row["dept_id"] or not row["name"]:
                raise ValueError(f"{idx}行目: id, dept_id, name は必須です")
            row["category"] = row["category"] or "手続き"
            row["counter_type"] = row["counter_type"] or "手続き用窓口"
            row["enabled"] = 1 if str(row["enabled"]) in ("1", "true", "True", "有効") else 0
        rows.append(row)
    if target == "procedures":
        database.run("DELETE FROM procedures WHERE id<>'SEL'")
    elif target == "calendar_cells":
        database.run("DELETE FROM calendar_cells WHERE date=''")
    else:
        database.run(f"DELETE FROM {target}")
    if rows:
        if target == "calendar_cells":
            db_cols = cols + ["date"]
            sql = f"INSERT INTO calendar_cells({', '.join(db_cols)}) VALUES({', '.join('?' for _ in db_cols)})"
            database.run_many(sql, [tuple(r[c] for c in cols) + ("",) for r in rows])
        else:
            sql = f"INSERT INTO {target}({', '.join(cols)}) VALUES({', '.join('?' for _ in cols)})"
            database.run_many(sql, [tuple(r[c] for c in cols) for r in rows])
    core.auto_call_all(database)
    return len(rows)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n == 0:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def do_GET(self):
        u = urlparse(self.path)
        path = u.path
        if path == "/" or path == "/index.html":
            return self._file("index.html", "text/html; charset=utf-8")
        if path == "/app.js":
            return self._file("app.js", "text/javascript; charset=utf-8")
        if path == "/style.css":
            return self._file("style.css", "text/css; charset=utf-8")
        if path == "/api/state":
            core.maybe_auto_close(db, CFG.get("close_time", "17:15"))
            core.auto_call_all(db)
            return self._json(core.full_state(db))
        if path == "/api/masters":
            return self._json({
                "procedures": db.q("SELECT * FROM procedures WHERE id<>'SEL' ORDER BY category, id"),
                "life_events": db.q("SELECT * FROM life_events ORDER BY id"),
                "conditions": db.q("SELECT * FROM conditions"),
                "prerequisites": db.q("SELECT * FROM prerequisites"),
                "departments": db.q("SELECT * FROM departments"),
                "sections": db.q("SELECT * FROM sections ORDER BY dept_id, category"),
                "calendar": db.q("SELECT * FROM calendar_cells WHERE date='' ORDER BY dept_id, counter_type, weekday, band"),
                "calendar_overrides": db.q("SELECT * FROM calendar_cells WHERE date<>'' ORDER BY date, dept_id, counter_type, band"),
                "counter_settings": db.q("SELECT * FROM counter_settings ORDER BY dept_id, counter_type"),
                "reception_purposes": db.q("SELECT * FROM reception_purposes ORDER BY sort_order, label"),
                "business_hours": core.get_business_hours(db),
                "backoffice_mode": core.get_backoffice_mode(db),
                "work_tasks": db.q("SELECT * FROM work_tasks ORDER BY dept_id, category, id"),
            })
        if path == "/api/stats":
            qs = parse_qs(u.query)
            df = qs.get("from", [core.today_str()])[0]
            dt = qs.get("to", [core.today_str()])[0]
            return self._json(core.stats(db, df, dt))
        if path == "/api/dashboard":
            qs = parse_qs(u.query)
            df = qs.get("from", [core.today_str()])[0]
            dt = qs.get("to", [core.today_str()])[0]
            gr = qs.get("granularity", ["hour"])[0]
            dept = qs.get("dept_id", [""])[0]
            return self._json(core.dashboard_stats(db, df, dt, gr, dept))
        if path == "/api/dashboard/export.csv":
            qs = parse_qs(u.query)
            df = qs.get("from", [core.today_str()])[0]
            dt = qs.get("to", [core.today_str()])[0]
            dept = qs.get("dept_id", [""])[0]
            rows = core.dashboard_stats(db, df, dt, "hour", dept)["by_procedure"]
            buf = io.StringIO()
            w = csv.writer(buf)
            w.writerow(["課ID", "手続き名", "完了件数", "平均待ち(分)", "最大待ち(分)", "平均対応(分)", "中央値対応(分)", "最大対応(分)", "平均バックオフィス(分)", "総負荷(分)", "不在件数"])
            for r in rows:
                w.writerow([r["dept_id"], r["procedure_name"], r["count"], r["avg_wait"], r["max_wait"], r["avg_proc"], r["median_proc"], r["max_proc"], r["avg_back"], r["total_minutes"], r["absent_count"]])
            body = ("\ufeff" + buf.getvalue()).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", "attachment; filename=madoguchi_dashboard.csv")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/api/stats/export.csv":
            qs = parse_qs(u.query)
            df = qs.get("from", [core.today_str()])[0]
            dt = qs.get("to", [core.today_str()])[0]
            evs = db.q("SELECT * FROM events WHERE substr(at,1,10) BETWEEN ? AND ? ORDER BY at", (df, dt))
            buf = io.StringIO()
            w = csv.writer(buf)
            w.writerow(["時刻", "受付番号(訪問ID)", "手続き", "種類", "内容"])
            for e in evs:
                v = db.one("SELECT number FROM visits WHERE id=?", (e["visit_id"],)) if e["visit_id"] else None
                o = db.one("SELECT procedure_name FROM orders WHERE id=?", (e["order_id"],)) if e["order_id"] else None
                w.writerow([e["at"], v["number"] if v else "", o["procedure_name"] if o else "", e["kind"], e["detail"] or ""])
            body = ("﻿" + buf.getvalue()).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", "attachment; filename=madoguchi_events.csv")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/api/admin/config/export.csv":
            qs = parse_qs(u.query)
            tok = qs.get("token", [""])[0] or self.headers.get("X-Admin-Token", "")
            if not admin_ok(self, tok):
                return self._json({"error": "管理画面に入ってください"}, 403)
            target = qs.get("target", [""])[0]
            try:
                body = export_config_csv(db, target)
            except ValueError as e:
                return self._json({"error": str(e)}, 400)
            self.send_response(200)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", f"attachment; filename=madoguchi_{target}.csv")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        return self._json({"error": "not found"}, 404)

    def _file(self, name, ctype):
        p = os.path.join(STATIC, name)
        if not os.path.exists(p):
            return self._json({"error": "not found"}, 404)
        with open(p, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        u = urlparse(self.path)
        path = u.path
        try:
            b = self._body()
            with db.lock:
                if path == "/api/visit":
                    purposes = b.get("purposes") or []
                    if not purposes:
                        raise ValueError("ご用件を1つ以上選んでください")
                    return self._json(core.create_visit(db, purposes, bool(b.get("proxy"))))
                if path == "/api/selection/issue":
                    return self._json({"created": core.issue_orders(db, int(b["visit_id"]), b.get("procedure_ids") or [])})
                if path == "/api/order/add":
                    return self._json({"order_id": core.add_order(db, int(b["visit_id"]), b["procedure_id"])})
                if path == "/api/order/start":
                    tids = b.get("task_ids") if isinstance(b.get("task_ids"), list) else None
                    core.start_order(db, int(b["order_id"]), (b.get("task_id") or "").strip(), tids)
                    return self._json({"ok": True})
                if path == "/api/order/task":
                    return self._json({"ok": True, **core.switch_order_task(db, int(b["order_id"]), (b.get("task_id") or "").strip())})
                if path == "/api/order/task/add":
                    items = core.add_order_task(db, int(b["order_id"]), (b.get("task_id") or "").strip(), bool(b.get("switch_now")))
                    return self._json({"ok": True, "planned_tasks": items})
                if path == "/api/order/task/remove":
                    items = core.remove_order_task(db, int(b["order_id"]), (b.get("task_id") or "").strip())
                    return self._json({"ok": True, "planned_tasks": items})
                if path == "/api/order/end":
                    return self._json(core.end_order(db, int(b["order_id"])))
                if path == "/api/order/backoffice/start":
                    core.backoffice_start(db, int(b["order_id"]))
                    return self._json({"ok": True})
                if path == "/api/order/backoffice/end":
                    core.backoffice_end(db, int(b["order_id"]))
                    return self._json({"ok": True})
                if path == "/api/order/absent":
                    core.mark_absent(db, int(b["order_id"]))
                    return self._json({"ok": True})
                if path == "/api/order/recall":
                    core.recall_order(db, int(b["order_id"]))
                    return self._json({"ok": True})
                if path == "/api/order/cancel":
                    core.cancel_order(db, int(b["order_id"]))
                    return self._json({"ok": True})
                if path == "/api/order/out-of-hours":
                    return self._json(core.special_out_of_hours(db, int(b["order_id"]), bool(b.get("approve"))))
                if path == "/api/order/hold":
                    core.resolve_hold(db, int(b["order_id"]), b.get("decision", ""))
                    return self._json({"ok": True})
                if path == "/api/order/fix":
                    core.manual_fix(db, int(b["order_id"]), b.get("status", ""))
                    return self._json({"ok": True})
                if path == "/api/visit/cancel":
                    core.cancel_visit(db, int(b["visit_id"]))
                    return self._json({"ok": True})
                if path == "/api/seat":
                    core.suspend_seat(db, b["dept_id"], b["counter_type"], int(b["seat_no"]), bool(b.get("suspend")))
                    return self._json({"ok": True})
                if path == "/api/admin/login":
                    h = hashlib.sha256((b.get("pass") or "").encode()).hexdigest()
                    if h != CFG.get("admin_pass_sha256"):
                        return self._json({"error": "合言葉が違います"}, 403)
                    t = admin_token()
                    TOKENS.add(t)
                    return self._json({"token": t})
                if path.startswith("/api/admin/"):
                    if not admin_ok(self):
                        return self._json({"error": "管理画面に入ってください"}, 403)
                    if path == "/api/admin/calendar":
                        db.run("INSERT INTO calendar_cells(dept_id, counter_type, weekday, band, date, available, seats)"
                               " VALUES(?,?,?,?,'',?,?) ON CONFLICT(dept_id, counter_type, weekday, band, date)"
                               " DO UPDATE SET available=excluded.available, seats=excluded.seats",
                               (b["dept_id"], b["counter_type"], int(b["weekday"]), b["band"],
                                1 if b.get("available") else 0, int(b.get("seats", 1))))
                        core.auto_call_all(db)
                        return self._json({"ok": True})
                    if path == "/api/admin/calendar/bulk":
                        target = b.get("target", "weekdays")
                        wds = {"weekdays": [0, 1, 2, 3, 4], "weekend": [5, 6], "all": list(range(7))}.get(target)
                        if wds is None:
                            raise ValueError("対象曜日の指定が正しくありません")
                        avail = 1 if b.get("available") else 0
                        seats = max(0, int(b.get("seats", 1)))
                        values = [(b["dept_id"], b["counter_type"], wd, band, avail, seats)
                                  for wd in wds for band in core.BANDS]
                        db.run_many(
                            "INSERT INTO calendar_cells(dept_id, counter_type, weekday, band, date, available, seats)"
                            " VALUES(?,?,?,?,'',?,?) ON CONFLICT(dept_id, counter_type, weekday, band, date)"
                            " DO UPDATE SET available=excluded.available, seats=excluded.seats",
                            values,
                        )
                        core.auto_call_all(db)
                        return self._json({"ok": True})
                    if path == "/api/admin/calendar-date":
                        db.run("INSERT INTO calendar_cells(dept_id, counter_type, weekday, band, date, available, seats)"
                               " VALUES(?,?,-1,?,?,?,?) ON CONFLICT(dept_id, counter_type, weekday, band, date)"
                               " DO UPDATE SET available=excluded.available, seats=excluded.seats",
                               (b["dept_id"], b["counter_type"], b["band"], b["date"],
                                1 if b.get("available") else 0, int(b.get("seats", 1))))
                        core.auto_call_all(db)
                        return self._json({"ok": True})
                    if path == "/api/admin/calendar-date/delete":
                        db.run("DELETE FROM calendar_cells WHERE dept_id=? AND counter_type=? AND date=? AND band=?",
                               (b["dept_id"], b["counter_type"], b["date"], b["band"]))
                        core.auto_call_all(db)
                        return self._json({"ok": True})
                    if path == "/api/admin/procedure":
                        if "name" in b:
                            name = (b.get("name") or "").strip()
                            if not name:
                                raise ValueError("手続き名を入力してください")
                            db.run("UPDATE procedures SET name=?, category=?, dept_id=?, counter_type=?, version=version+1 WHERE id=?",
                                   (name, (b.get("category") or "").strip(), b["dept_id"], b["counter_type"], b["procedure_id"]))
                        else:
                            db.run("UPDATE procedures SET dept_id=?, counter_type=?, version=version+1 WHERE id=?",
                                   (b["dept_id"], b["counter_type"], b["procedure_id"]))
                        return self._json({"ok": True})
                    if path == "/api/admin/procedure/add":
                        name = (b.get("name") or "").strip()
                        if not name:
                            raise ValueError("手続き名を入力してください")
                        pid = f"CUSTOM-{secrets.token_hex(3).upper()}"
                        db.run("INSERT INTO procedures(id, name, category, dept_id, counter_type, version) VALUES(?,?,?,?,?,1)",
                               (pid, name, (b.get("category") or "").strip(), b["dept_id"], b["counter_type"]))
                        return self._json({"ok": True, "id": pid})
                    if path == "/api/admin/department":
                        dept_id = (b.get("id") or "").strip()
                        name = (b.get("name") or "").strip()
                        if not dept_id or not name:
                            raise ValueError("課の名前を入力してください")
                        db.run("UPDATE departments SET name=? WHERE id=?", (name, dept_id))
                        return self._json({"ok": True})
                    if path == "/api/admin/department/add":
                        name = (b.get("name") or "").strip()
                        if not name:
                            raise ValueError("課の名前を入力してください")
                        if db.one("SELECT id FROM departments WHERE id=? OR name=?", (name, name)):
                            raise ValueError("同じ課がすでに存在します")
                        db.run("INSERT INTO departments(id, name) VALUES(?,?)", (name, name))
                        cal_rows = [(name, "手続き用窓口", wd, band, 1 if wd <= 4 else 0)
                                    for wd in range(7) for band in core.BANDS]
                        db.run_many("INSERT OR IGNORE INTO calendar_cells(dept_id, counter_type, weekday, band, date, available, seats)"
                                    " VALUES(?,?,?,?,'',?,1)", cal_rows)
                        db.run("INSERT OR IGNORE INTO counter_settings(dept_id, counter_type, enabled) VALUES(?,?,1)", (name, "手続き用窓口"))
                        return self._json({"ok": True, "id": name})
                    if path == "/api/admin/counter":
                        dept_id = (b.get("dept_id") or "").strip()
                        counter_type = (b.get("counter_type") or "").strip()
                        enabled = 1 if b.get("enabled", True) else 0
                        if not dept_id or not counter_type:
                            raise ValueError("課と窓口の種類を指定してください")
                        db.run(
                            "INSERT INTO counter_settings(dept_id, counter_type, enabled) VALUES(?,?,?) "
                            "ON CONFLICT(dept_id, counter_type) DO UPDATE SET enabled=excluded.enabled",
                            (dept_id, counter_type, enabled),
                        )
                        has_cal = db.one("SELECT COUNT(*) AS c FROM calendar_cells WHERE dept_id=? AND counter_type=?", (dept_id, counter_type))
                        if not has_cal or has_cal["c"] == 0:
                            seats = max(0, int(b.get("seats", 1)))
                            cal_rows = [(dept_id, counter_type, wd, band, 1 if wd <= 4 else 0, seats)
                                        for wd in range(7) for band in core.BANDS]
                            db.run_many("INSERT OR IGNORE INTO calendar_cells(dept_id, counter_type, weekday, band, date, available, seats)"
                                        " VALUES(?,?,?,?,'',?,?)", cal_rows)
                        core.auto_call_all(db)
                        return self._json({"ok": True})
                    if path == "/api/admin/counter/rename":
                        dept_id = (b.get("dept_id") or "").strip()
                        old_ct = (b.get("old_counter_type") or "").strip()
                        new_ct = (b.get("new_counter_type") or "").strip()
                        if not dept_id or not old_ct or not new_ct:
                            raise ValueError("課と窓口の種類を指定してください")
                        if old_ct != new_ct:
                            dup = db.one("SELECT 1 FROM counter_settings WHERE dept_id=? AND counter_type=?", (dept_id, new_ct))
                            if dup:
                                raise ValueError("その窓口名はすでに存在します")
                            for tbl in ("counter_settings", "calendar_cells", "seat_states", "procedures", "orders"):
                                db.run(f"UPDATE {tbl} SET counter_type=? WHERE dept_id=? AND counter_type=?", (new_ct, dept_id, old_ct))
                        if "seats" in b and b["seats"] is not None:
                            seats = max(0, int(b["seats"]))
                            avail_cnt = db.one("SELECT COUNT(*) AS c FROM calendar_cells WHERE dept_id=? AND counter_type=? AND date='' AND available=1", (dept_id, new_ct))
                            if avail_cnt and avail_cnt["c"] > 0:
                                db.run("UPDATE calendar_cells SET seats=? WHERE dept_id=? AND counter_type=? AND date='' AND available=1", (seats, dept_id, new_ct))
                            else:
                                db.run("UPDATE calendar_cells SET seats=? WHERE dept_id=? AND counter_type=? AND date=''", (seats, dept_id, new_ct))
                        core.auto_call_all(db)
                        return self._json({"ok": True})
                    if path == "/api/admin/counter/delete":
                        dept_id = (b.get("dept_id") or "").strip()
                        ct = (b.get("counter_type") or "").strip()
                        if not dept_id or not ct:
                            raise ValueError("課と窓口の種類を指定してください")
                        if ct == "総合窓口" or db.one("SELECT 1 FROM procedures WHERE id='SEL' AND dept_id=? AND counter_type=?", (dept_id, ct)):
                            raise ValueError("総合窓口は削除できません")
                        used_proc = db.one("SELECT COUNT(*) AS c FROM procedures WHERE dept_id=? AND counter_type=?", (dept_id, ct))
                        if used_proc and used_proc["c"] > 0:
                            raise ValueError("この窓口を使用している手続きがあるため削除できません（先に手続きメンテナンスで別の窓口へ変更してください）")
                        used_ord = db.one(
                            "SELECT COUNT(*) AS c FROM orders WHERE dept_id=? AND counter_type=? AND status NOT IN ('対応済み','処理キャンセル','途中終了')",
                            (dept_id, ct))
                        if used_ord and used_ord["c"] > 0:
                            raise ValueError("処理中または待機中の案件があるため削除できません")
                        for tbl in ("counter_settings", "calendar_cells", "seat_states"):
                            db.run(f"DELETE FROM {tbl} WHERE dept_id=? AND counter_type=?", (dept_id, ct))
                        core.auto_call_all(db)
                        return self._json({"ok": True})
                    if path == "/api/admin/purpose/add":
                        label = (b.get("label") or "").strip()
                        route_type = b.get("route_type", "general")
                        dept_id = (b.get("dept_id") or "").strip()
                        ct = (b.get("counter_type") or "").strip()
                        if not label or route_type not in ("general", "direct"):
                            raise ValueError("用件名とルート種別を正しく指定してください")
                        if db.one("SELECT 1 FROM reception_purposes WHERE label=?", (label,)):
                            raise ValueError("同じ用件名がすでに登録されています")
                        if route_type == "direct":
                            if not dept_id or not ct:
                                raise ValueError("担当課へ直行する場合は課と窓口を指定してください")
                            cs = db.one("SELECT enabled FROM counter_settings WHERE dept_id=? AND counter_type=?", (dept_id, ct))
                            if cs is not None and not cs["enabled"]:
                                raise ValueError("停止中の窓口は直行先に設定できません")
                        else:
                            dept_id = ""
                            ct = ""
                        mx = db.one("SELECT COALESCE(MAX(sort_order),0) AS m FROM reception_purposes")
                        sort_order = int(b["sort_order"]) if b.get("sort_order") is not None else ((mx["m"] if mx else 0) + 1)
                        db.run(
                            "INSERT INTO reception_purposes(label, sort_order, route_type, dept_id, counter_type) VALUES(?,?,?,?,?)",
                            (label, sort_order, route_type, dept_id, ct))
                        return self._json({"ok": True})
                    if path == "/api/admin/purpose":
                        old_label = (b.get("old_label") or b.get("label") or "").strip()
                        label = (b.get("label") or "").strip()
                        route_type = b.get("route_type", "general")
                        dept_id = (b.get("dept_id") or "").strip()
                        ct = (b.get("counter_type") or "").strip()
                        if not old_label or not label or route_type not in ("general", "direct"):
                            raise ValueError("用件名とルート種別を正しく指定してください")
                        if label != old_label and db.one("SELECT 1 FROM reception_purposes WHERE label=?", (label,)):
                            raise ValueError("同じ用件名がすでに登録されています")
                        if route_type == "direct":
                            if not dept_id or not ct:
                                raise ValueError("担当課へ直行する場合は課と窓口を指定してください")
                            cs = db.one("SELECT enabled FROM counter_settings WHERE dept_id=? AND counter_type=?", (dept_id, ct))
                            if cs is not None and not cs["enabled"]:
                                raise ValueError("停止中の窓口は直行先に設定できません")
                        else:
                            dept_id = ""
                            ct = ""
                        cur = db.one("SELECT sort_order FROM reception_purposes WHERE label=?", (old_label,))
                        sort_order = int(b["sort_order"]) if b.get("sort_order") is not None else (cur["sort_order"] if cur else 0)
                        db.run(
                            "UPDATE reception_purposes SET label=?, sort_order=?, route_type=?, dept_id=?, counter_type=? WHERE label=?",
                            (label, sort_order, route_type, dept_id, ct, old_label))
                        return self._json({"ok": True})
                    if path == "/api/admin/purpose/delete":
                        label = (b.get("label") or "").strip()
                        if not label:
                            raise ValueError("用件名を指定してください")
                        db.run("DELETE FROM reception_purposes WHERE label=?", (label,))
                        return self._json({"ok": True})
                    if path == "/api/admin/section":
                        sid = b.get("id")
                        dept_id = (b.get("dept_id") or "").strip()
                        name = (b.get("name") or "").strip()
                        cat = (b.get("category") or "").strip() or name
                        if not cat or not dept_id or not name:
                            raise ValueError("所属課・係名を入力してください")
                        if sid:
                            old = db.one("SELECT * FROM sections WHERE id=?", (int(sid),))
                            db.run("UPDATE sections SET category=?, dept_id=?, name=? WHERE id=?", (cat, dept_id, name, int(sid)))
                            if old and old["category"] != cat:
                                db.run("UPDATE procedures SET category=?, dept_id=?, version=version+1 WHERE category=?", (cat, dept_id, old["category"]))
                            else:
                                db.run("UPDATE procedures SET dept_id=?, version=version+1 WHERE category=?", (dept_id, cat))
                        else:
                            if db.one("SELECT id FROM sections WHERE dept_id=? AND name=? AND category=?", (dept_id, name, cat)):
                                raise ValueError("同じ係がすでに登録されています")
                            db.run("INSERT INTO sections(category, dept_id, name) VALUES(?,?,?)", (cat, dept_id, name))
                        return self._json({"ok": True})
                    if path == "/api/admin/section/delete":
                        sid = b.get("id")
                        if sid:
                            db.run("DELETE FROM sections WHERE id=?", (int(sid),))
                        else:
                            cat = (b.get("category") or "").strip()
                            if not cat:
                                raise ValueError("削除対象を指定してください")
                            db.run("DELETE FROM sections WHERE category=?", (cat,))
                        return self._json({"ok": True})
                    if path == "/api/admin/procedures/sync-sections":
                        rows = db.q(
                            "SELECT p.id, s.dept_id FROM procedures p "
                            "JOIN sections s ON p.category = s.category "
                            "WHERE p.id <> 'SEL' AND p.dept_id <> s.dept_id"
                        )
                        for r in rows:
                            db.run("UPDATE procedures SET dept_id=?, version=version+1 WHERE id=?", (r["dept_id"], r["id"]))
                        return self._json({"ok": True, "updated": len(rows)})
                    if path == "/api/admin/prereq":
                        pid = b["procedure_id"]
                        preid = b["prereq_procedure_id"]
                        orig_pid = b.get("orig_procedure_id")
                        orig_preid = b.get("orig_prereq_procedure_id")
                        if orig_pid and orig_preid and (orig_pid != pid or orig_preid != preid):
                            db.run("DELETE FROM prerequisites WHERE procedure_id=? AND prereq_procedure_id=?", (orig_pid, orig_preid))
                        if b.get("type") in ("なし", "", None):
                            db.run("DELETE FROM prerequisites WHERE procedure_id=? AND prereq_procedure_id=?", (pid, preid))
                        else:
                            if pid == preid:
                                raise ValueError("同じ手続きを前提にはできません")
                            note = (b.get("note") or "").strip()
                            db.run("INSERT INTO prerequisites(procedure_id, prereq_procedure_id, type, note, version) VALUES(?,?,?,?,1)"
                                   " ON CONFLICT(procedure_id, prereq_procedure_id) DO UPDATE SET type=excluded.type, note=excluded.note, version=prerequisites.version+1",
                                   (pid, preid, b["type"], note))
                        return self._json({"ok": True})
                    if path == "/api/admin/close-day":
                        return self._json({"closed": core.close_day(db)})
                    if path == "/api/admin/reset-initial":
                        return self._json(reset_to_initial(db))
                    if path == "/api/admin/config/import.csv":
                        cnt = import_config_csv(db, (b.get("target") or "").strip(), b.get("csv_text") or "")
                        return self._json({"ok": True, "count": cnt})
                    if path == "/api/admin/business-hours":
                        core.set_business_hours(db, (b.get("start") or "").strip(), (b.get("end") or "").strip())
                        return self._json({"ok": True, "business_hours": core.get_business_hours(db)})
                    if path == "/api/admin/backoffice-mode":
                        core.set_backoffice_mode(db, (b.get("mode") or "").strip())
                        return self._json({"ok": True, "backoffice_mode": core.get_backoffice_mode(db)})
                    if path == "/api/admin/work-task":
                        tid = (b.get("id") or "").strip()
                        dept_id = (b.get("dept_id") or "").strip()
                        name = (b.get("name") or "").strip()
                        cat = (b.get("category") or "手続き").strip()
                        pid = (b.get("procedure_id") or "").strip()
                        ct = (b.get("counter_type") or "手続き用窓口").strip()
                        en = 1 if b.get("enabled", True) else 0
                        if not tid or not dept_id or not name:
                            raise ValueError("業務ID・課・業務名は必須です")
                        db.run(
                            "INSERT INTO work_tasks(id, dept_id, name, category, procedure_id, counter_type, enabled) VALUES(?,?,?,?,?,?,?) "
                            "ON CONFLICT(id) DO UPDATE SET dept_id=excluded.dept_id, name=excluded.name, category=excluded.category, procedure_id=excluded.procedure_id, counter_type=excluded.counter_type, enabled=excluded.enabled",
                            (tid, dept_id, name, cat, pid, ct, en),
                        )
                        return self._json({"ok": True})
            return self._json({"error": "not found"}, 404)
        except ValueError as e:
            return self._json({"error": str(e)}, 400)
        except Exception as e:
            return self._json({"error": f"処理できませんでした: {e}"}, 500)


def reset_to_initial(database):
    """テスト後に initial_seed.json の初期値へ戻し、受付・呼び出し履歴も消去する"""
    seed_path = os.path.join(BASE, "initial_seed.json")
    if not os.path.exists(seed_path):
        raise ValueError("initial_seed.json が見つかりません")
    tables_to_clear = (
        "events", "orders", "visits", "seat_states", "settings",
        "calendar_cells", "prerequisites", "conditions", "procedures",
        "reception_purposes", "counter_settings", "life_events",
        "sections", "departments",
    )
    for tbl in tables_to_clear:
        database.run(f"DELETE FROM {tbl}")
    init_db.seed_from_initial_json(database, seed_path)
    return {
        "ok": True,
        "departments": database.one("SELECT COUNT(*) AS c FROM departments")["c"],
        "procedures": database.one("SELECT COUNT(*) AS c FROM procedures")["c"],
        "calendar_cells": database.one("SELECT COUNT(*) AS c FROM calendar_cells")["c"],
    }


def main():
    port = int(CFG.get("port", 8080))
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"窓口フロー デモを起動しました: http://localhost:{port}")
    srv.serve_forever()


if __name__ == "__main__":
    main()
