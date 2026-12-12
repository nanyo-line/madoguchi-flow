# 中核: 状態と流れの判断（画面から切り離し、自動テストで確かめられる形にする。設計メモの決定）
# 状態の変化は、ここを通して1か所で順番に処理する（排他制御つき）
import csv
import json
import os
from datetime import datetime, timedelta, timezone

JST = timezone(timedelta(hours=9))

BANDS = ["8:30", "9:00", "9:30", "10:00", "10:30", "11:00", "11:30", "12:00",
         "12:30", "13:00", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00",
         "16:30", "17:00"]

GENERAL_DEPT = "市民課"
GENERAL_COUNTER = "総合窓口"
SEL_PROC = "SEL"
IGNORE_SCHEDULE = False


def now_jst():
    return datetime.now(JST)


def to_jst(dt):
    return dt.astimezone(JST) if dt.tzinfo else dt.replace(tzinfo=JST)


def now_iso():
    return now_jst().isoformat(timespec="seconds")


def today_str():
    return now_jst().strftime("%Y-%m-%d")


def dynamic_bands(start_min=510, end_min=1035):
    if end_min <= start_min:
        start_min, end_min = 510, 1035
    bands = []
    cur = start_min
    while cur < end_min:
        bands.append(f"{cur // 60}:{cur % 60:02d}")
        cur += 30
    return bands


def band_of_bh(dt, bh):
    m = dt.hour * 60 + dt.minute
    start = bh["start_min"]
    end = bh["end_min"]
    if end <= start:
        return band_of(dt)
    if m < start:
        return f"{start // 60}:{start % 60:02d}"
    idx = (m - start) // 30
    slot = start + idx * 30
    if slot >= end:
        last_idx = max(0, (end - start - 1) // 30)
        slot = start + last_idx * 30
    return f"{slot // 60}:{slot % 60:02d}"


def band_of(dt):
    m = dt.hour * 60 + dt.minute
    start = 8 * 60 + 30
    if m < start:
        return BANDS[0]
    idx = (m - start) // 30
    if idx >= len(BANDS):
        return BANDS[-1]
    return BANDS[idx]


def event(db, visit_id, order_id, kind, detail=None, at=None):
    db.run("INSERT INTO events(visit_id, order_id, kind, detail, at) VALUES(?,?,?,?,?)",
           (visit_id, order_id, kind, detail, at or now_iso()))


# ---------- 訪問と選定 ----------

def _is_counter_suspended(db, dept_id, counter_type, date=None):
    date = date or today_str()
    seats = seats_for(db, dept_id, counter_type)
    if seats:
        return all(s["suspended"] for s in seats)
    st1 = db.one("SELECT status FROM seat_states WHERE dept_id=? AND counter_type=? AND date=? AND seat_no=1",
                 (dept_id, counter_type, date))
    return bool(st1 and st1["status"] == "休止")


def _find_open_counter_in_dept(db, dept_id, exclude_counter=None):
    rows = db.q("SELECT DISTINCT counter_type FROM calendar_cells WHERE dept_id=?", (dept_id,))
    cands = [r["counter_type"] for r in rows if r["counter_type"] != exclude_counter]
    prio = {"手続き用窓口": 0, GENERAL_COUNTER: 1}
    cands.sort(key=lambda c: (prio.get(c, 9), c))
    for ct in cands:
        cs = db.one("SELECT enabled FROM counter_settings WHERE dept_id=? AND counter_type=?", (dept_id, ct))
        if cs is not None and not cs["enabled"]:
            continue
        if not _is_counter_suspended(db, dept_id, ct):
            return ct
    return None


def create_visit(db, purposes, proxy=False):
    date = today_str()
    row = db.one("SELECT COALESCE(MAX(number),0) AS n FROM visits WHERE date=?", (date,))
    number = row["n"] + 1
    vid = db.run("INSERT INTO visits(number, date, created_at, purposes, proxy, status) VALUES(?,?,?,?,?,?)",
                 (number, date, now_iso(), json.dumps(purposes, ensure_ascii=False), 1 if proxy else 0, "受付済み"))
    event(db, vid, None, "目的タップ", "・".join(purposes))
    # 用件ごとのデフォルト窓口設定を確認（1つでも総合窓口ルート、または休止かつ課内振替不可なら総合窓口優先）
    direct_targets = []
    use_general = False
    suspended_notes = []
    redirect_notes = []
    for p in purposes:
        rp = db.one("SELECT * FROM reception_purposes WHERE label=?", (p,))
        if not rp or rp["route_type"] != "direct" or not rp["dept_id"] or not rp["counter_type"]:
            use_general = True
            break
        cs = db.one("SELECT enabled FROM counter_settings WHERE dept_id=? AND counter_type=?",
                    (rp["dept_id"], rp["counter_type"]))
        if cs is not None and not cs["enabled"]:
            use_general = True
            break
        target_ct = rp["counter_type"]
        if _is_counter_suspended(db, rp["dept_id"], target_ct, date):
            drow_s = db.one("SELECT name FROM departments WHERE id=?", (rp["dept_id"],))
            dname_s = drow_s["name"] if drow_s else rp["dept_id"]
            alt_ct = _find_open_counter_in_dept(db, rp["dept_id"], target_ct)
            if alt_ct:
                redirect_notes.append(f"{dname_s}（{target_ct}）は全席休止中のため、{dname_s}（{alt_ct}）へ振り替えました")
                target_ct = alt_ct
            else:
                suspended_notes.append(f"{dname_s}（{target_ct}）")
                use_general = True
                break
        direct_targets.append((rp["dept_id"], target_ct, p))
    if use_general or not direct_targets:
        sel_proc = db.one("SELECT dept_id, counter_type FROM procedures WHERE id=?", (SEL_PROC,))
        g_dept = sel_proc["dept_id"] if sel_proc else GENERAL_DEPT
        g_counter = sel_proc["counter_type"] if sel_proc else GENERAL_COUNTER
        _create_order(db, vid, SEL_PROC, "選定", g_dept, g_counter, "なし", None)
        auto_call_all(db)
        drow = db.one("SELECT name FROM departments WHERE id=?", (g_dept,))
        g_dname = drow["name"] if drow else g_dept
        guidance = f"{g_dname}（{g_counter}）へお越しください"
        if suspended_notes:
            guidance = f"※{'・'.join(suspended_notes)}は現在全席休止中のため、本日の手続きはできません\n（ご相談のみ{g_dname}（{g_counter}）で承ります）"
        return {"visit_id": vid, "number": number, "route": "general", "guidance": guidance}
    grouped = {}
    for d_id, ct, lbl in direct_targets:
        grouped.setdefault((d_id, ct), []).append(lbl)
    sorted_targets = sorted(grouped.items(), key=lambda item: _counter_availability(db, item[0][0], item[0][1]))
    target_labels = []
    for (d_id, ct), lbls in sorted_targets:
        _create_order(db, vid, "DIRECT", f"窓口受付（{'・'.join(lbls)}）", d_id, ct, "なし", None)
        drow = db.one("SELECT name FROM departments WHERE id=?", (d_id,))
        dname = drow["name"] if drow else d_id
        target_labels.append(f"{dname}（{ct}）")
    db.run("UPDATE visits SET status='進行中' WHERE id=?", (vid,))
    auto_call_all(db)
    if len(target_labels) == 1:
        guidance = f"{target_labels[0]}へお越しください"
    else:
        guidance = "次の順番でお越しください\n" + "\n".join(f"{i}. {lbl}" for i, lbl in enumerate(target_labels, 1))
    if redirect_notes:
        guidance = "※" + "／".join(dict.fromkeys(redirect_notes)) + "\n" + guidance
    return {"visit_id": vid, "number": number, "route": "direct", "guidance": guidance}


def _counter_availability(db, dept_id, counter_type):
    """空き席がある窓口・待ち人数が少ない窓口を優先するためのソートキーを返す"""
    seats = seats_for_active(db, dept_id, counter_type)
    free_count = 0
    for s in seats:
        if s["suspended"]:
            continue
        busy = db.one(
            "SELECT COUNT(*) AS c FROM orders o JOIN visits v ON o.visit_id=v.id "
            "WHERE o.dept_id=? AND o.counter_type=? AND o.seat_no=? "
            "AND v.status NOT IN ('取り消し','完了','途中終了') AND o.status IN ('呼び出し中','対応中')",
            (dept_id, counter_type, s["seat_no"]))
        if not busy or busy["c"] == 0:
            free_count += 1
    w = db.one(
        "SELECT COUNT(*) AS c FROM orders o JOIN visits v ON o.visit_id=v.id "
        "WHERE o.dept_id=? AND o.counter_type=? AND o.status IN ('待機中','保留') "
        "AND v.status NOT IN ('取り消し','完了','途中終了')",
        (dept_id, counter_type))
    waiting_count = w["c"] if w else 0
    return (-free_count, waiting_count)


def _create_order(db, visit_id, proc_id, proc_name, dept_id, counter_type, prereq_type, prereq_order_id):
    at = now_iso()
    key = db.one("SELECT COALESCE(MAX(queue_key),0) AS k FROM orders")
    oid = db.run(
        "INSERT INTO orders(visit_id, procedure_id, procedure_name, dept_id, counter_type, seat_no,"
        " prereq_type, prereq_order_id, status, wait_since, queue_key, created_at)"
        " VALUES(?,?,?,?,?,NULL,?,?, '待機中', ?, ?, ?)",
        (visit_id, proc_id, proc_name, dept_id, counter_type, prereq_type, prereq_order_id, at, key["k"] + 1.0, at))
    event(db, visit_id, oid, "作成", proc_name)
    return oid


def _link_prereq(db, visit_id, proc_id):
    """前提データにひもづきがあり、同じ訪問の中に前提の手続きのオーダーがあれば結びつける"""
    rows = db.q("SELECT * FROM prerequisites WHERE procedure_id=?", (proc_id,))
    for r in rows:
        if r["type"] == "なし":
            continue
        target = db.one(
            "SELECT id FROM orders WHERE visit_id=? AND procedure_id=? AND status NOT IN ('対応済み','処理キャンセル') ORDER BY id LIMIT 1",
            (visit_id, r["prereq_procedure_id"]))
        if target:
            return r["type"], target["id"]
    return "なし", None


def issue_orders(db, visit_id, procedure_ids):
    """選定を終え、選んだ手続きのオーダーを各課へ出す（選定も自動で終了になる。UI定義書の決定）"""
    sel = db.one("SELECT * FROM orders WHERE visit_id=? AND procedure_id=?", (visit_id, SEL_PROC))
    created = []
    for pid in procedure_ids:
        proc = db.one("SELECT * FROM procedures WHERE id=?", (pid,))
        if not proc:
            continue
        ptype, poid = _link_prereq(db, visit_id, pid)
        ct_use = proc["counter_type"]
        if _is_counter_suspended(db, proc["dept_id"], ct_use):
            alt_ct = _find_open_counter_in_dept(db, proc["dept_id"], ct_use)
            if alt_ct:
                ct_use = alt_ct
        oid = _create_order(db, visit_id, pid, proc["name"], proc["dept_id"], ct_use, ptype, poid)
        created.append(oid)
    if sel and sel["status"] in ("待機中", "呼び出し中", "対応中"):
        if sel["status"] != "対応中":
            db.run("UPDATE orders SET status='対応中' WHERE id=?", (sel["id"],))
            event(db, visit_id, sel["id"], "開始", "選定")
        db.run("UPDATE orders SET status='対応済み', seat_no=NULL WHERE id=?", (sel["id"],))
        event(db, visit_id, sel["id"], "終了", "選定")
    db.run("UPDATE visits SET status='進行中' WHERE id=? AND status='受付済み'", (visit_id,))
    auto_call_all(db)
    return created


def add_order(db, visit_id, procedure_id):
    proc = db.one("SELECT * FROM procedures WHERE id=?", (procedure_id,))
    if not proc:
        raise ValueError("手続きが見つかりません")
    ptype, poid = _link_prereq(db, visit_id, procedure_id)
    ct_use = proc["counter_type"]
    if _is_counter_suspended(db, proc["dept_id"], ct_use):
        alt_ct = _find_open_counter_in_dept(db, proc["dept_id"], ct_use)
        if alt_ct:
            ct_use = alt_ct
    oid = _create_order(db, visit_id, procedure_id, proc["name"], proc["dept_id"], ct_use, ptype, poid)
    auto_call_all(db)
    return oid


def cancel_visit(db, visit_id):
    rows = db.q("SELECT * FROM orders WHERE visit_id=? AND status NOT IN ('対応済み','処理キャンセル')", (visit_id,))
    for o in rows:
        _cancel_order(db, o, cascade=False)
    done_proc = db.one(
        "SELECT COUNT(*) AS c FROM orders WHERE visit_id=? AND procedure_id<>? AND status='対応済み'",
        (visit_id, SEL_PROC))
    if done_proc and done_proc["c"] > 0:
        db.run("UPDATE visits SET status='完了' WHERE id=?", (visit_id,))
        event(db, visit_id, None, "状態変更", "以降の手続きを取り消して完了")
    else:
        db.run("UPDATE visits SET status='取り消し' WHERE id=?", (visit_id,))
        event(db, visit_id, None, "状態変更", "訪問の取り消し")
    auto_call_all(db)


# ---------- 席と空き判定 ----------

def seats_for(db, dept_id, counter_type, at=None):
    cs = db.one("SELECT enabled FROM counter_settings WHERE dept_id=? AND counter_type=?", (dept_id, counter_type))
    if cs is not None and not cs["enabled"]:
        return []
    at = to_jst(at) if at else now_jst()
    date = at.strftime("%Y-%m-%d")
    cell = db.one(
        "SELECT * FROM calendar_cells WHERE dept_id=? AND counter_type=? AND date=? AND band=?",
        (dept_id, counter_type, date, band_of(at)))
    if cell is None:
        cell = db.one(
            "SELECT * FROM calendar_cells WHERE dept_id=? AND counter_type=? AND date='' AND weekday=? AND band=?",
            (dept_id, counter_type, at.weekday(), band_of(at)))
    if not cell or not cell["available"]:
        if IGNORE_SCHEDULE:
            n_seats = max(1, cell["seats"] if cell and cell["seats"] else 1)
            seats = []
            for n in range(1, n_seats + 1):
                st = db.one("SELECT status FROM seat_states WHERE dept_id=? AND counter_type=? AND date=? AND seat_no=?",
                            (dept_id, counter_type, date, n))
                seats.append({"seat_no": n, "suspended": bool(st and st["status"] == "休止")})
            return seats
        return []
    n_seats = max(1, cell["seats"]) if IGNORE_SCHEDULE else cell["seats"]
    seats = []
    for n in range(1, n_seats + 1):
        st = db.one("SELECT status FROM seat_states WHERE dept_id=? AND counter_type=? AND date=? AND seat_no=?",
                    (dept_id, counter_type, date, n))
        seats.append({"seat_no": n, "suspended": bool(st and st["status"] == "休止")})
    return seats


def seats_for_active(db, dept_id, counter_type, at=None):
    """通常枠に加え、時間外・休み枠でも待機者・未完了者がいれば1席確保して処理を続ける"""
    seats = seats_for(db, dept_id, counter_type, at)
    if seats:
        return seats
    waiting = db.one(
        "SELECT COUNT(*) AS c FROM orders WHERE dept_id=? AND counter_type=? "
        "AND status IN ('待機中','呼び出し中','対応中','裏作業中','不在保留')",
        (dept_id, counter_type))
    if waiting and waiting["c"] > 0:
        date = (to_jst(at) if at else now_jst()).strftime("%Y-%m-%d")
        st = db.one("SELECT status FROM seat_states WHERE dept_id=? AND counter_type=? AND date=? AND seat_no=1",
                    (dept_id, counter_type, date))
        return [{"seat_no": 1, "suspended": bool(st and st["status"] == "休止")}]
    return []


def _visit_busy(db, visit_id):
    row = db.one(
        "SELECT COUNT(*) AS c FROM orders o JOIN visits v ON o.visit_id=v.id "
        "WHERE o.visit_id=? AND v.status NOT IN ('取り消し','完了','途中終了') AND o.status IN ('呼び出し中','対応中')",
        (visit_id,))
    return row["c"] > 0


def _seat_busy(db, dept_id, counter_type, seat_no):
    row = db.one(
        "SELECT COUNT(*) AS c FROM orders o JOIN visits v ON o.visit_id=v.id "
        "WHERE o.dept_id=? AND o.counter_type=? AND o.seat_no=? "
        "AND v.status NOT IN ('取り消し','完了','途中終了') AND o.status IN ('呼び出し中','対応中','裏作業中')",
        (dept_id, counter_type, seat_no))
    return row["c"] > 0


def _eligible(db, dept_id, counter_type):
    rows = db.q(
        "SELECT o.* FROM orders o JOIN visits v ON o.visit_id=v.id "
        "WHERE o.dept_id=? AND o.counter_type=? AND o.status='待機中' "
        "AND v.status NOT IN ('取り消し','完了','途中終了') "
        "ORDER BY o.queue_key ASC, o.id ASC",
        (dept_id, counter_type))
    out = []
    for o in rows:
        if o["prereq_order_id"]:
            pre = db.one("SELECT status FROM orders WHERE id=?", (o["prereq_order_id"],))
            if o["prereq_type"] == "必須" and (not pre or pre["status"] != "対応済み"):
                continue
        if _visit_busy(db, o["visit_id"]):
            continue
        out.append(o)
    return out


def auto_call_all(db):
    """空いている席へ、待ち時間の長い人から自動で呼ぶ（設計メモの決定）"""
    with db.lock:
        counters = db.q("SELECT DISTINCT dept_id, counter_type FROM calendar_cells")
        for c in counters:
            if c["counter_type"] != GENERAL_COUNTER and is_counter_out_of_hours(db, c["dept_id"], c["counter_type"]):
                continue
            for seat in seats_for_active(db, c["dept_id"], c["counter_type"]):
                if seat["suspended"]:
                    continue
                busy = db.one(
                    "SELECT COUNT(*) AS c FROM orders o JOIN visits v ON o.visit_id=v.id "
                    "WHERE o.dept_id=? AND o.counter_type=? AND o.seat_no=? "
                    "AND v.status NOT IN ('取り消し','完了','途中終了') AND o.status IN ('呼び出し中','対応中','裏作業中')",
                    (c["dept_id"], c["counter_type"], seat["seat_no"]))
                if busy["c"] > 0:
                    continue
                cand = _eligible(db, c["dept_id"], c["counter_type"])
                if not cand:
                    break
                o = cand[0]
                db.run("UPDATE orders SET status='呼び出し中', seat_no=? WHERE id=?", (seat["seat_no"], o["id"]))
                event(db, o["visit_id"], o["id"], "呼び出し", f"{c['dept_id']} {c['counter_type']} {seat['seat_no']}番窓口")


# ---------- 窓口の操作 ----------

def ensure_work_tasks_seed(db, csv_path=None):
    """work_tasks が空のときだけ初期業務リスト（CSV 150件）を投入する"""
    row = db.one("SELECT COUNT(*) AS c FROM work_tasks")
    if row and row["c"] > 0:
        return 0
    path = csv_path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "work_tasks_seed.csv")
    if not os.path.exists(path):
        return 0
    rows = []
    with open(path, encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for r in reader:
            tid = (r.get("業務ID") or "").strip()
            name = (r.get("業務名") or "").strip()
            if not tid or not name:
                continue
            rows.append((
                tid,
                (r.get("課") or "").strip(),
                name,
                (r.get("区分") or "手続き").strip(),
                (r.get("紐づく手続きID") or "").strip(),
                (r.get("窓口の種類") or "手続き用窓口").strip(),
                1,
            ))
    if rows:
        db.run_many(
            "INSERT OR IGNORE INTO work_tasks(id, dept_id, name, category, procedure_id, counter_type, enabled) VALUES(?,?,?,?,?,?,?)",
            rows,
        )
    return len(rows)


def _close_open_segment(db, order_id, at=None):
    t = at or now_iso()
    db.run("UPDATE work_segments SET ended_at=? WHERE order_id=? AND ended_at IS NULL", (t, order_id))


def _require_active_work_task(db, task_id):
    row = db.one("SELECT id, name, enabled FROM work_tasks WHERE id=?", (task_id,))
    if not row:
        raise ValueError("指定された業務が見つかりません")
    if row["enabled"] == 0:
        raise ValueError("この業務は無効化されているため切り替えられません。×ボタンでリストから外してください")
    return row


def _open_segment(db, order_id, task_id="", at=None):
    t = at or now_iso()
    t_id, t_name = "", "未設定"
    if task_id:
        row = _require_active_work_task(db, task_id)
        t_id, t_name = row["id"], row["name"]
    _close_open_segment(db, order_id, t)
    db.run("INSERT INTO work_segments(order_id, task_id, task_name, started_at, ended_at) VALUES(?,?,?,?,NULL)",
           (order_id, t_id, t_name, t))
    return t_id, t_name


def _get_order_tasks(db, order_id):
    row = db.one("SELECT value FROM settings WHERE key=?", (f"order_tasks:{order_id}",))
    if not row or not row["value"]:
        return []
    try:
        return json.loads(row["value"])
    except Exception:
        return []


def _set_order_tasks(db, order_id, items):
    db.run("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
           (f"order_tasks:{order_id}", json.dumps(items, ensure_ascii=False)))


def add_order_task(db, order_id, task_id="", switch_now=False):
    with db.lock:
        o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
        if not o or o["status"] != "対応中":
            raise ValueError("対応中の手続きだけ業務を追加できます")
        items = _get_order_tasks(db, order_id)
        if task_id:
            row = _require_active_work_task(db, task_id)
            if not any(x.get("task_id") == row["id"] for x in items):
                items.append({"task_id": row["id"], "task_name": row["name"]})
                _set_order_tasks(db, order_id, items)
        if switch_now:
            _open_segment(db, order_id, task_id)
            event(db, o["visit_id"], order_id, "業務切替", items[-1]["task_name"] if items else "未設定")
        return items


def remove_order_task(db, order_id, task_id):
    with db.lock:
        o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
        if not o or o["status"] != "対応中":
            raise ValueError("対応中の手続きだけ業務を外せます")
        items = [x for x in _get_order_tasks(db, order_id) if x.get("task_id") != task_id]
        _set_order_tasks(db, order_id, items)
        return items


def start_order(db, order_id, task_id="", task_ids=None):
    with db.lock:
        o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
        if not o or o["status"] != "呼び出し中":
            raise ValueError("呼び出し中の手続きだけ開始できます")
        ts = now_iso()
        db.run("UPDATE orders SET status='対応中' WHERE id=?", (order_id,))
        event(db, o["visit_id"], order_id, "開始", o["procedure_name"], at=ts)
        if o["procedure_id"] != SEL_PROC:
            ids = [x for x in (task_ids or []) if x]
            if not ids and task_id:
                ids = [task_id]
            if not ids and o["procedure_id"] != "DIRECT":
                auto_row = db.one("SELECT id FROM work_tasks WHERE procedure_id=? AND enabled=1", (o["procedure_id"],))
                if auto_row:
                    ids = [auto_row["id"]]
                else:
                    _close_open_segment(db, order_id, ts)
                    _set_order_tasks(db, order_id, [{"task_id": o["procedure_id"], "task_name": o["procedure_name"]}])
                    db.run("INSERT INTO work_segments(order_id, task_id, task_name, started_at, ended_at) VALUES(?,?,?,?,NULL)",
                           (order_id, o["procedure_id"], o["procedure_name"], ts))
                    return
            items = []
            for tid in ids:
                row = _require_active_work_task(db, tid)
                if not any(x["task_id"] == row["id"] for x in items):
                    items.append({"task_id": row["id"], "task_name": row["name"]})
            _set_order_tasks(db, order_id, items)
            _open_segment(db, order_id, items[0]["task_id"] if items else "", at=ts)


def switch_order_task(db, order_id, task_id=""):
    with db.lock:
        o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
        if not o or o["status"] != "対応中":
            raise ValueError("対応中の手続きだけ業務を切り替えられます")
        ts = now_iso()
        t_id, t_name = _open_segment(db, order_id, task_id, at=ts)
        if t_id:
            items = _get_order_tasks(db, order_id)
            if not any(x.get("task_id") == t_id for x in items):
                items.append({"task_id": t_id, "task_name": t_name})
                _set_order_tasks(db, order_id, items)
        event(db, o["visit_id"], order_id, "業務切替", t_name, at=ts)
        return {"task_id": t_id, "task_name": t_name}


def _call_same_seat_next(db, visit_id, dept_id, counter_type, seat_no):
    """同じ窓口の同じ席で続けて行える同一訪問の次手続きがあれば優先して呼ぶ"""
    if not seat_no or _visit_busy(db, visit_id):
        return
    cs = db.one("SELECT enabled FROM counter_settings WHERE dept_id=? AND counter_type=?", (dept_id, counter_type))
    if cs is not None and not cs["enabled"]:
        return
    for o in _eligible(db, dept_id, counter_type):
        if o["visit_id"] == visit_id:
            db.run("UPDATE orders SET status='呼び出し中', seat_no=? WHERE id=?", (seat_no, o["id"]))
            event(db, o["visit_id"], o["id"], "呼び出し", f"{dept_id} {counter_type} {seat_no}番窓口")
            return


def end_order(db, order_id):
    with db.lock:
        o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
        if not o or o["status"] != "対応中":
            raise ValueError("対応中の手続きだけ終了できます")
        ts = now_iso()
        _close_open_segment(db, order_id, at=ts)
        db.run("UPDATE orders SET status='対応済み' WHERE id=?", (order_id,))
        event(db, o["visit_id"], order_id, "終了", o["procedure_name"], at=ts)
        done = _check_visit_done(db, o["visit_id"])
        _call_same_seat_next(db, o["visit_id"], o["dept_id"], o["counter_type"], o["seat_no"])
        auto_call_all(db)
        return {"visit_completed": done}


def get_backoffice_mode(db):
    row = db.one("SELECT value FROM settings WHERE key='backoffice_mode'")
    return row["value"] if row and row["value"] in ("free", "keep") else "free"


def set_backoffice_mode(db, mode):
    if mode not in ("free", "keep"):
        raise ValueError("backoffice_mode は 'free' または 'keep' を指定してください")
    db.run("INSERT INTO settings(key, value) VALUES('backoffice_mode', ?) "
           "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (mode,))


def backoffice_start(db, order_id, keep_seat=None):
    with db.lock:
        o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
        if not o or o["status"] != "対応中":
            raise ValueError("対応中の手続きだけバックオフィスにできます")
        ts = now_iso()
        _close_open_segment(db, order_id, at=ts)
        if keep_seat is None:
            keep_seat = (get_backoffice_mode(db) == "keep")
        if keep_seat:
            db.run("UPDATE orders SET status='裏作業中' WHERE id=?", (order_id,))
            event(db, o["visit_id"], order_id, "裏作業開始", f"{o['procedure_name']}（席保持）", at=ts)
        else:
            db.run("UPDATE orders SET status='裏作業中', seat_no=NULL WHERE id=?", (order_id,))
            event(db, o["visit_id"], order_id, "裏作業開始", o["procedure_name"], at=ts)
            auto_call_all(db)


def backoffice_end(db, order_id):
    o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
    if not o or o["status"] != "裏作業中":
        raise ValueError("バックオフィス中の手続きだけ戻せます")
    if o.get("seat_no") is not None:
        db.run("UPDATE orders SET status='呼び出し中' WHERE id=?", (order_id,))
        event(db, o["visit_id"], order_id, "裏作業終了", o["procedure_name"])
        event(db, o["visit_id"], order_id, "呼び出し", f"{o['dept_id']} {o['counter_type']} {o['seat_no']}番窓口（席保持のまま復帰）")
        return
    key = db.one("SELECT COALESCE(MIN(queue_key),1) AS k FROM orders WHERE status='待機中'")
    db.run("UPDATE orders SET status='待機中', queue_key=? WHERE id=?", (key["k"] - 1.0, order_id))
    event(db, o["visit_id"], order_id, "裏作業終了", o["procedure_name"])
    auto_call_all(db)
    after = db.one("SELECT status FROM orders WHERE id=?", (order_id,))
    if after and after["status"] == "待機中" and not _visit_busy(db, o["visit_id"]):
        seats = seats_for_active(db, o["dept_id"], o["counter_type"])
        free = next((s["seat_no"] for s in seats if not s["suspended"] and not _seat_busy(db, o["dept_id"], o["counter_type"], s["seat_no"])), None)
        if free is None and not _seat_busy(db, o["dept_id"], o["counter_type"], 1):
            free = 1
        if free is not None:
            db.run("UPDATE orders SET status='呼び出し中', seat_no=? WHERE id=?", (free, order_id))
            event(db, o["visit_id"], order_id, "呼び出し", f"{o['dept_id']} {o['counter_type']} {free}番窓口（バックオフィスから復帰）")


def mark_absent(db, order_id):
    o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
    if not o or o["status"] != "呼び出し中":
        raise ValueError("呼び出し中の手続きだけ不在にできます")
    _close_open_segment(db, order_id)
    db.run("UPDATE orders SET status='不在保留', seat_no=NULL WHERE id=?", (order_id,))
    event(db, o["visit_id"], order_id, "状態変更", "呼び出し不在")
    auto_call_all(db)


def recall_order(db, order_id):
    """もう一度呼ぶ: 待機列の先頭に戻し、次の空きで自動で呼ばれる（監修で決定）"""
    o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
    if not o or o["status"] != "不在保留":
        raise ValueError("呼び出し不在の手続きだけ呼び直せます")
    key = db.one("SELECT COALESCE(MIN(queue_key),1) AS k FROM orders WHERE dept_id=? AND counter_type=? AND status='待機中'",
                 (o["dept_id"], o["counter_type"]))
    db.run("UPDATE orders SET status='待機中', queue_key=?, wait_since=? WHERE id=?",
           (key["k"] - 1.0, now_iso(), order_id))
    event(db, o["visit_id"], order_id, "状態変更", "再呼び出し")
    auto_call_all(db)


def _cancel_order(db, o, cascade=True):
    _close_open_segment(db, o["id"])
    db.run("UPDATE orders SET status='処理キャンセル', seat_no=NULL WHERE id=?", (o["id"],))
    event(db, o["visit_id"], o["id"], "状態変更", "処理キャンセル")
    if cascade:
        succ = db.q("SELECT * FROM orders WHERE prereq_order_id=? AND status IN ('待機中','保留')", (o["id"],))
        for s in succ:
            if s["prereq_type"] == "必須":
                db.run("UPDATE orders SET status='保留' WHERE id=?", (s["id"],))
                event(db, s["visit_id"], s["id"], "状態変更", "前提キャンセル（要確認）")


def cancel_order(db, order_id):
    o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
    if not o:
        raise ValueError("手続きが見つかりません")
    if o["status"] == "対応中":
        raise ValueError("対応中の手続きは取り消せません。対応が終わってから取り消してください")
    if o["status"] in ("対応済み", "処理キャンセル"):
        raise ValueError("この手続きはすでに終わっています")
    _cancel_order(db, o)
    _check_visit_done(db, o["visit_id"])
    auto_call_all(db)


def resolve_hold(db, order_id, decision):
    o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
    if not o or o["status"] != "保留":
        raise ValueError("前提の確認待ちの手続きだけ選べます")
    if decision == "続ける":
        db.run("UPDATE orders SET status='待機中', prereq_order_id=NULL WHERE id=?", (order_id,))
        event(db, o["visit_id"], order_id, "状態変更", "前提の確認待ちを続ける")
        auto_call_all(db)
    elif decision == "取り消す":
        _cancel_order(db, o)
        _check_visit_done(db, o["visit_id"])
        auto_call_all(db)
    else:
        raise ValueError("続ける／取り消す のどちらかを選んでください")


def manual_fix(db, order_id, new_status):
    """状態が実際と食い違うとき、職員が手動で直す（F6の例外）"""
    allowed = ["待機中", "対応済み", "処理キャンセル", "不在保留"]
    if new_status not in allowed:
        raise ValueError("直せる状態は、待機中・対応済み・取り消し・呼び出し不在です")
    o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
    if not o:
        raise ValueError("手続きが見つかりません")
    if new_status != "対応中":
        _close_open_segment(db, order_id)
    seat = o["seat_no"] if new_status == "待機中" else None
    db.run("UPDATE orders SET status=?, seat_no=? WHERE id=?", (new_status, seat, order_id))
    event(db, o["visit_id"], order_id, "状態変更", f"手動で修正: {new_status}")
    _check_visit_done(db, o["visit_id"])
    auto_call_all(db)


def suspend_seat(db, dept_id, counter_type, seat_no, suspend=True):
    if suspend:
        busy = db.one(
            "SELECT COUNT(*) AS c FROM orders WHERE dept_id=? AND counter_type=? AND seat_no=? AND status IN ('呼び出し中', '対応中')",
            (dept_id, counter_type, seat_no))
        if busy["c"] > 0:
            raise ValueError("呼び出し中または対応中の席は休止できません。不在にするか対応が終わってから休止してください")
    date = today_str()
    db.run("INSERT INTO seat_states(dept_id, counter_type, date, seat_no, status) VALUES(?,?,?,?,?)"
           " ON CONFLICT(dept_id, counter_type, date, seat_no) DO UPDATE SET status=excluded.status",
           (dept_id, counter_type, date, seat_no, "休止" if suspend else "開いている"))
    if not suspend:
        auto_call_all(db)


def _check_visit_done(db, visit_id):
    sel = db.one("SELECT status FROM orders WHERE visit_id=? AND procedure_id=?", (visit_id, SEL_PROC))
    if sel and sel["status"] != "対応済み":
        return False
    rest = db.q("SELECT status FROM orders WHERE visit_id=? AND procedure_id<>?", (visit_id, SEL_PROC))
    if rest and all(r["status"] in ("対応済み", "処理キャンセル") for r in rest):
        db.run("UPDATE visits SET status='完了' WHERE id=?", (visit_id,))
        event(db, visit_id, None, "状態変更", "訪問の完了")
        return True
    return False


def close_day(db):
    """閉庁時の締め処理: 未完了の訪問・手続きをすべて強制終了（途中終了）にし、受付番号をリセットする（F12）"""
    today = today_str()
    visits = db.q("SELECT id, number FROM visits WHERE date=? AND status NOT IN ('完了','途中終了','取り消し') ORDER BY number", (today,))
    for v in visits:
        db.run("UPDATE orders SET status='途中終了', seat_no=NULL WHERE visit_id=? AND status NOT IN ('対応済み','処理キャンセル','途中終了')",
               (v["id"],))
        db.run("UPDATE visits SET status='途中終了' WHERE id=?", (v["id"],))
        event(db, v["id"], None, "状態変更", "途中終了（閉庁）")
    db.run("UPDATE orders SET status='途中終了', seat_no=NULL WHERE visit_id IN (SELECT id FROM visits WHERE date=?) AND status NOT IN ('対応済み','処理キャンセル','途中終了')",
           (today,))
    db.run("UPDATE work_segments SET ended_at=? WHERE ended_at IS NULL AND order_id IN (SELECT id FROM orders WHERE visit_id IN (SELECT id FROM visits WHERE date=?))",
           (now_iso(), today))
    done_row = db.one("SELECT COUNT(*) AS c FROM visits WHERE date=? AND status='完了'", (today,))
    close_summary = {
        "date": today,
        "at": now_jst().strftime("%H:%M"),
        "done_count": done_row["c"] if done_row else 0,
        "interrupted_count": len(visits),
        "interrupted_numbers": [v["number"] for v in visits],
    }
    max_row = db.one("SELECT COALESCE(MAX(id),0) AS m FROM visits WHERE date=?", (today,))
    max_id = max_row["m"] if max_row else 0
    for k, val in (("last_close_date", today), ("number_reset_date", today), ("number_reset_visit_id", str(max_id)), ("last_close_summary", json.dumps(close_summary, ensure_ascii=False))):
        db.run("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (k, val))
    return len(visits)


def maybe_auto_close(db, close_time):
    if IGNORE_SCHEDULE:
        return
    try:
        hh, mm = [int(x) for x in close_time.split(":")]
    except Exception:
        return
    now = now_jst()
    row = db.one("SELECT value FROM settings WHERE key='last_close_date'")
    if (now.hour, now.minute) >= (hh, mm) and (not row or row["value"] != today_str()):
        active = db.one("SELECT id FROM visits WHERE date=? AND status IN ('受付済み','進行中') LIMIT 1", (today_str(),))
        if active:
            return
        if db.q("SELECT id FROM visits WHERE date=? LIMIT 1", (today_str(),)):
            close_day(db)


# ---------- 状態の取り出し ----------

def _parse_hhmm(s):
    try:
        hh, mm = [int(x) for x in s.strip().split(":")]
        if not (0 <= hh <= 23 and 0 <= mm <= 59):
            raise ValueError
        return hh * 60 + mm
    except Exception:
        raise ValueError("時刻は HH:MM 形式で指定してください")


def get_business_hours(db):
    """営業時間パラメータ（開始・終了時刻、既定 08:30〜17:15）を返す"""
    r_s = db.one("SELECT value FROM settings WHERE key='business_start'")
    r_e = db.one("SELECT value FROM settings WHERE key='business_end'")
    start = r_s["value"] if r_s and r_s["value"] else "08:30"
    end = r_e["value"] if r_e and r_e["value"] else "17:15"
    return {"start": start, "end": end, "start_min": _parse_hhmm(start), "end_min": _parse_hhmm(end)}


def set_business_hours(db, start, end):
    """営業時間パラメータを検証して settings テーブルへ保存する"""
    s_min = _parse_hhmm(start)
    e_min = _parse_hhmm(end)
    if s_min >= e_min:
        raise ValueError("終了時刻は開始時刻より後にしてください")
    for k, v in (("business_start", start), ("business_end", end)):
        db.run("INSERT INTO settings(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))


def is_counter_out_of_hours(db, dept_id, counter_type, at=None):
    """現在時刻または指定時刻が、その課・窓口の通常予約枠外（営業時間外・休み・0席・停止）かを返す"""
    at = to_jst(at) if at else now_jst()
    bh = get_business_hours(db)
    mins = at.hour * 60 + at.minute
    if not (bh["start_min"] <= mins < bh["end_min"]):
        return True
    cs = db.one("SELECT enabled FROM counter_settings WHERE dept_id=? AND counter_type=?", (dept_id, counter_type))
    if cs is not None and not cs["enabled"]:
        return True
    date_str = at.strftime("%Y-%m-%d")
    band = band_of(at)
    cell = db.one("SELECT available, seats FROM calendar_cells WHERE dept_id=? AND counter_type=? AND date=? AND band=?",
                  (dept_id, counter_type, date_str, band))
    if cell is None:
        cell = db.one("SELECT available, seats FROM calendar_cells WHERE dept_id=? AND counter_type=? AND weekday=? AND date='' AND band=?",
                      (dept_id, counter_type, at.weekday(), band))
    return not (cell and cell["available"] == 1 and cell["seats"] > 0)


def special_out_of_hours(db, order_id, approve):
    """時間外特別対応の『する(approve=True)』『しない(approve=False)』を記録し状態を進める"""
    o = db.one("SELECT * FROM orders WHERE id=?", (order_id,))
    if not o:
        raise ValueError("手続きが見つかりません")
    if approve:
        event(db, o["visit_id"], order_id, "時間外特別対応", "時間外特別対応を実施")
        if o["status"] == "待機中":
            busy = db.one(
                "SELECT id FROM orders WHERE dept_id=? AND counter_type=? AND seat_no=1 AND status IN ('呼び出し中','対応中')",
                (o["dept_id"], o["counter_type"]),
            )
            if not busy:
                db.run("UPDATE orders SET seat_no=1, status='呼び出し中' WHERE id=?", (order_id,))
                db.run("UPDATE visits SET status='進行中' WHERE id=? AND status='受付済み'", (o["visit_id"],))
                event(db, o["visit_id"], order_id, "呼び出し", "1番窓口（時間外特別対応）")
        return {"ok": True, "approved": True}
    event(db, o["visit_id"], order_id, "時間外見送り", "時間外のため見送り")
    cancel_order(db, order_id)
    return {"ok": True, "approved": False}


def get_prev_day_summary(db):
    today = today_str()
    d_row = db.one("SELECT value FROM settings WHERE key='prev_day_summary_date'")
    s_row = db.one("SELECT value FROM settings WHERE key='prev_day_unfinished_summary'")
    if d_row and d_row["value"] == today and s_row and s_row["value"]:
        try:
            return json.loads(s_row["value"])
        except Exception:
            return []
    return []


def auto_rollover_prev_days(db):
    """前日以前の未完了訪問・手続きを日替わりで記録付き『途中終了』にし、窓口別サマリーを保存する（Issue #60）"""
    with db.lock:
        today = today_str()
        old_visits = db.q(
            "SELECT id, date, number, created_at FROM visits WHERE date < ? AND status NOT IN ('完了','途中終了','取り消し')",
            (today,),
        )
        if not old_visits:
            return []
        existing = get_prev_day_summary(db)
        by_counter = {(x["dept_id"], x["counter_type"]): dict(x) for x in existing}
        for k in by_counter:
            by_counter[k]["counts_by_status"] = dict(by_counter[k].get("counts_by_status") or {})
            by_counter[k]["_visitors"] = set()
        now_dt = now_jst()
        for v in old_visits:
            v_end_dt = min(now_dt, datetime.fromisoformat(f"{v['date']}T23:59:59+09:00"))
            v_end_iso = v_end_dt.isoformat(timespec="seconds")
            open_orders = db.q(
                "SELECT id, dept_id, counter_type, status, created_at FROM orders "
                "WHERE visit_id=? AND status NOT IN ('対応済み','処理キャンセル','途中終了')",
                (v["id"],),
            )
            for o in open_orders:
                key = (o["dept_id"], o["counter_type"])
                ent = by_counter.setdefault(key, {
                    "dept_id": o["dept_id"],
                    "counter_type": o["counter_type"],
                    "last_date": v["date"],
                    "visitors": 0,
                    "orders": 0,
                    "max_wait_min": 0.0,
                    "counts_by_status": {},
                    "_visitors": set(),
                })
                if v["date"] > ent.get("last_date", ""):
                    ent["last_date"] = v["date"]
                ent["_visitors"].add(v["id"])
                ent["orders"] += 1
                st_lbl = o["status"]
                ent["counts_by_status"][st_lbl] = ent["counts_by_status"].get(st_lbl, 0) + 1
                c_dt = to_jst(datetime.fromisoformat(o["created_at"]))
                w_m = max(0.0, (v_end_dt - c_dt).total_seconds() / 60.0)
                if w_m > ent["max_wait_min"]:
                    ent["max_wait_min"] = round(w_m, 1)
                _close_open_segment(db, o["id"], at=v_end_iso)
                db.run("UPDATE orders SET status='途中終了', seat_no=NULL WHERE id=?", (o["id"],))
                event(db, v["id"], o["id"], "状態変更", f"日替わり締め（{st_lbl}のまま）")
            db.run("UPDATE visits SET status='途中終了' WHERE id=?", (v["id"],))
            event(db, v["id"], None, "状態変更", "途中終了（日替わり締め）")
        out = []
        for ent in by_counter.values():
            v_set = ent.pop("_visitors", set())
            ent["visitors"] = max(ent.get("visitors", 0), len(v_set)) if not ent.get("visitors") else ent["visitors"] + len(v_set)
            out.append(ent)
        out.sort(key=lambda x: x["orders"], reverse=True)
        for k, val in (("prev_day_summary_date", today), ("prev_day_unfinished_summary", json.dumps(out, ensure_ascii=False))):
            db.run("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, val))
        return out


def full_state(db):
    auto_rollover_prev_days(db)
    date = today_str()
    visits = db.q("SELECT * FROM visits WHERE date=? ORDER BY number", (date,))
    orders = db.q("SELECT * FROM orders WHERE visit_id IN (SELECT id FROM visits WHERE date=?) ORDER BY queue_key, id", (date,))
    order_by_id = {o["id"]: o for o in orders}
    ev_kind_map = {}
    for e in db.q("SELECT order_id, kind, MAX(at) AS mat FROM events WHERE substr(at,1,10)=? AND order_id IS NOT NULL AND kind IN ('呼び出し','開始','裏作業開始','裏作業終了') GROUP BY order_id, kind", (date,)):
        ev_kind_map[(e["order_id"], e["kind"])] = e["mat"]
    seg_open_map = {}
    seg_last_map = {}
    seg_done_map = {}
    if orders:
        oids = [o["id"] for o in orders]
        ph = ",".join("?" for _ in oids)
        for s in db.q(f"SELECT * FROM work_segments WHERE order_id IN ({ph}) ORDER BY id", tuple(oids)):
            seg_last_map[s["order_id"]] = s
            if s["ended_at"] is None:
                seg_open_map[s["order_id"]] = s
            elif s["task_id"]:
                seg_done_map.setdefault(s["order_id"], set()).add(s["task_id"])
    for o in orders:
        cur_seg = seg_open_map.get(o["id"])
        last_seg = seg_last_map.get(o["id"])
        o["current_segment"] = {"id": cur_seg["id"], "task_id": cur_seg["task_id"], "task_name": cur_seg["task_name"], "started_at": cur_seg["started_at"]} if cur_seg else None
        o["last_task_id"] = last_seg["task_id"] if last_seg else ""
        o["last_task_name"] = last_seg["task_name"] if last_seg else ""
        o["planned_tasks"] = _get_order_tasks(db, o["id"]) if o["procedure_id"] != SEL_PROC else []
        o["completed_task_ids"] = sorted(seg_done_map.get(o["id"], set()))
        if o["status"] == "保留" and o.get("prereq_order_id") in order_by_id:
            o["prereq_reason"] = f"前提の「{order_by_id[o['prereq_order_id']]['procedure_name']}」が取り消されたため"
        else:
            o["prereq_reason"] = ""
        st = o["status"]
        o["is_resumed"] = (st == "呼び出し中" and (o["id"], "裏作業終了") in ev_kind_map)
        if st == "呼び出し中":
            o["status_since"] = ev_kind_map.get((o["id"], "呼び出し")) or o.get("wait_since") or o.get("created_at")
        elif st == "対応中":
            o["status_since"] = ev_kind_map.get((o["id"], "開始")) or o.get("wait_since") or o.get("created_at")
        elif st == "裏作業中":
            o["status_since"] = ev_kind_map.get((o["id"], "裏作業開始")) or o.get("wait_since") or o.get("created_at")
        else:
            o["status_since"] = o.get("wait_since") or o.get("created_at")
    for v in visits:
        v["purposes"] = json.loads(v["purposes"])
        v["orders"] = [o for o in orders if o["visit_id"] == v["id"]]
    counters = db.q("SELECT DISTINCT dept_id, counter_type FROM calendar_cells ORDER BY dept_id, counter_type")
    seats = {}
    for c in counters:
        key = f"{c['dept_id']}|{c['counter_type']}"
        seats[key] = seats_for_active(db, c["dept_id"], c["counter_type"])
    waiting_by_dept = {}
    for o in orders:
        if o["status"] == "待機中":
            waiting_by_dept.setdefault(o["dept_id"], set()).add(o["visit_id"])
    waiting_counts = {k: len(v) for k, v in waiting_by_dept.items()}
    calls = [o for o in orders if o["status"] in ("呼び出し中", "対応中")]
    calls.sort(key=lambda o: o["id"], reverse=True)
    ooh_keys = [f"{c['dept_id']}|{c['counter_type']}" for c in counters if is_counter_out_of_hours(db, c["dept_id"], c["counter_type"])]
    susp_keys = [f"{c['dept_id']}|{c['counter_type']}" for c in counters if _is_counter_suspended(db, c["dept_id"], c["counter_type"], date)]
    bh = get_business_hours(db)
    now_m = now_jst().hour * 60 + now_jst().minute
    is_bh = (bh["start_min"] <= now_m < bh["end_min"])
    cs_row = db.one("SELECT value FROM settings WHERE key='last_close_summary'")
    lc_row = db.one("SELECT value FROM settings WHERE key='last_close_date'")
    close_summary = None
    if lc_row and lc_row["value"] == date and cs_row and cs_row["value"]:
        try:
            close_summary = json.loads(cs_row["value"])
        except Exception:
            close_summary = None
    return {"date": date, "visits": visits, "seats": seats, "waiting_counts": waiting_counts,
            "calls": calls, "bands": BANDS, "out_of_hours_keys": ooh_keys, "suspended_counters": susp_keys,
            "is_business_hours_now": is_bh, "business_hours": bh, "close_summary": close_summary,
            "prev_day_summary": get_prev_day_summary(db)}


# ---------- 集計 ----------

def _durations(db, date_from, date_to):
    evs = db.q("SELECT * FROM events WHERE substr(at,1,10) BETWEEN ? AND ? ORDER BY at", (date_from, date_to))
    per_order = {}
    for e in evs:
        if e["order_id"] is None:
            continue
        per_order.setdefault(e["order_id"], []).append(e)
    out = []
    for oid, lst in per_order.items():
        start = end = None
        back = 0.0
        bstart = None
        for e in lst:
            t = datetime.fromisoformat(e["at"])
            if e["kind"] == "開始":
                start = t
            elif e["kind"] == "終了":
                end = t
            elif e["kind"] == "裏作業開始":
                bstart = t
            elif e["kind"] == "裏作業終了" and bstart:
                back += (t - bstart).total_seconds()
                bstart = None
        if start and end:
            o = db.one("SELECT * FROM orders WHERE id=?", (oid,))
            v = db.one("SELECT status FROM visits WHERE id=?", (o["visit_id"],))
            if not v or v["status"] == "取り消し":
                continue
            out.append({"order_id": oid, "dept_id": o["dept_id"], "procedure_name": o["procedure_name"],
                        "visit_id": o["visit_id"], "minutes": round(((end - start).total_seconds() - back) / 60, 1),
                        "back_minutes": round(back / 60, 1), "start": start, "end": end})
    return out


def stats(db, date_from, date_to):
    durs = _durations(db, date_from, date_to)
    def avg(xs):
        return round(sum(xs) / len(xs), 1) if xs else None
    by_dept = {}
    for d in durs:
        by_dept.setdefault(d["dept_id"], []).append(d["minutes"])
    by_proc = {}
    for d in durs:
        by_proc.setdefault(d["procedure_name"], []).append(d["minutes"])
    # つなぎ時間: 同じ訪問の中で、前の手続きの終了から次の開始まで
    gaps = []
    by_visit = {}
    for d in durs:
        by_visit.setdefault(d["visit_id"], []).append(d)
    for vid, lst in by_visit.items():
        lst.sort(key=lambda x: x["start"])
        for a, b in zip(lst, lst[1:]):
            gaps.append((b["start"] - a["end"]).total_seconds() / 60)
    visits = db.one("SELECT COUNT(*) AS c FROM visits WHERE date BETWEEN ? AND ? AND status<>'取り消し'", (date_from, date_to))
    return {
        "visits": visits["c"],
        "orders_done": len(durs),
        "avg_minutes_by_dept": {k: avg(v) for k, v in by_dept.items()},
        "avg_minutes_by_procedure": {k: avg(v) for k, v in by_proc.items()},
        "avg_gap_minutes": avg([round(g, 1) for g in gaps]),
    }


def _elapsed_min(now_dt, iso_str):
    t = datetime.fromisoformat(iso_str)
    ref = now_dt if t.tzinfo else now_dt.replace(tzinfo=None)
    return max(0.0, (ref - t).total_seconds() / 60.0)


def _bucket_key_label(dt, granularity):
    if granularity == "day":
        k = dt.strftime("%Y-%m-%d")
        return k, k
    if granularity == "week":
        mon = dt - timedelta(days=dt.weekday())
        k = mon.strftime("%Y-%m-%d")
        return k, f"{k}週"
    if granularity == "month":
        k = dt.strftime("%Y-%m")
        return k, k
    if granularity == "quarter":
        q = (dt.month - 1) // 3 + 1
        return f"{dt.year}-{q}", f"{dt.year} Q{q}"
    if granularity == "half":
        h = 1 if dt.month <= 6 else 2
        return f"{dt.year}-{h}", f"{dt.year} {'上期' if h == 1 else '下期'}"
    if granularity == "year":
        k = f"{dt.year}"
        return k, f"{dt.year}年"
    return f"{dt.hour:02d}", f"{dt.hour:02d}時台"


def _build_trend(journeys, visit_meta, granularity):
    buckets = {}
    for j in journeys:
        vm = visit_meta.get(j["visit_id"])
        if not vm:
            continue
        dt = to_jst(datetime.fromisoformat(vm["created_at"]))
        bkey, blabel = _bucket_key_label(dt, granularity)
        b = buckets.setdefault(bkey, {
            "key": bkey, "label": blabel, "visits": 0,
            "initial_wait": 0.0, "gap_wait": 0.0, "proc": 0.0, "back": 0.0, "total": 0.0,
        })
        b["visits"] += 1
        b["initial_wait"] += j["initial_wait_min"]
        b["gap_wait"] += j["gap_wait_min"]
        b["proc"] += j["proc_total_min"]
        b["back"] += j["back_total_min"]
        b["total"] += j["stay_min"]
    out = []
    for k in sorted(buckets):
        b = buckets[k]
        tot = b["total"]
        w_sum = b["initial_wait"] + b["gap_wait"]
        p_sum = b["proc"] + b["back"]
        out.append({
            "key": b["key"],
            "label": b["label"],
            "visits": b["visits"],
            "initial_wait": round(b["initial_wait"], 1),
            "gap_wait": round(b["gap_wait"], 1),
            "proc": round(b["proc"], 1),
            "back": round(b["back"], 1),
            "total": round(tot, 1),
            "wait_pct": round(w_sum / tot * 100, 1) if tot > 0 else 0.0,
            "proc_pct": round(p_sum / tot * 100, 1) if tot > 0 else 0.0,
        })
    return out


def calendar_slot_stats(db, orders, order_metrics, first_start_map, now_dt, declined_ids=None, approved_ids=None):
    """カレンダー予約枠(30分枠×席数)と実績を突き合わせ、予約枠外は時間外(特別枠)へ分離集計する"""
    declined_ids = declined_ids or set()
    approved_ids = approved_ids or set()
    cs_map = {(r["dept_id"], r["counter_type"]): r["enabled"] for r in db.q("SELECT dept_id, counter_type, enabled FROM counter_settings")}
    cal_ov = {}
    cal_wd = {}
    for c in db.q("SELECT dept_id, counter_type, weekday, band, date, available, seats FROM calendar_cells"):
        if c["date"]:
            cal_ov[(c["dept_id"], c["counter_type"], c["date"], c["band"])] = c
        else:
            cal_wd[(c["dept_id"], c["counter_type"], c["weekday"], c["band"])] = c

    bh = get_business_hours(db)
    slots = {}
    out_of_hours = {}
    for o in orders:
        oid = o["id"]
        is_declined = oid in declined_ids
        if o["status"] in ("処理キャンセル", "取り消し") and not is_declined:
            continue
        dept_id = o["dept_id"]
        ctype = o["counter_type"]
        created_raw = datetime.fromisoformat(o["created_at"])
        created_jst = to_jst(created_raw)
        mins_of_day = created_jst.hour * 60 + created_jst.minute
        in_hours = (bh["start_min"] <= mins_of_day < bh["end_min"])
        band = band_of(created_jst)
        date_str = created_jst.strftime("%Y-%m-%d")
        wd = created_jst.weekday()
        enabled = cs_map.get((dept_id, ctype), 1)
        cell = cal_ov.get((dept_id, ctype, date_str, band)) or cal_wd.get((dept_id, ctype, wd, band))
        avail = cell["available"] if cell else 0
        seats = cell["seats"] if cell else 0

        if oid in first_start_map:
            wait_m = max(0.0, (first_start_map[oid] - created_raw).total_seconds() / 60.0)
        else:
            wait_m = _elapsed_min(now_dt, o["created_at"])
        m = order_metrics.get(oid)

        if (not is_declined) and (oid not in approved_ids) and in_hours and enabled and avail == 1 and seats > 0:
            sk = (dept_id, ctype, band)
            b = slots.setdefault(sk, {
                "dept_id": dept_id, "counter_type": ctype, "band": band,
                "dates_seen": {}, "arrivals": 0, "completed": 0, "carryover": 0,
                "wait_sum": 0.0, "proc_sum": 0.0, "back_sum": 0.0,
            })
            if date_str not in b["dates_seen"]:
                b["dates_seen"][date_str] = seats
            b["arrivals"] += 1
            b["wait_sum"] += wait_m
            if m:
                b["completed"] += 1
                b["proc_sum"] += m["proc_min"]
                b["back_sum"] += m["back_min"]
                end_jst = to_jst(m["end"])
                if end_jst.strftime("%Y-%m-%d") != date_str or band_of(end_jst) != band:
                    b["carryover"] += 1
        else:
            ok = (dept_id, ctype)
            ob = out_of_hours.setdefault(ok, {
                "dept_id": dept_id, "counter_type": ctype,
                "arrivals": 0, "completed": 0, "approved": 0, "declined": 0,
                "wait_sum": 0.0, "proc_sum": 0.0, "back_sum": 0.0,
            })
            ob["arrivals"] += 1
            if oid in approved_ids:
                ob["approved"] += 1
            if is_declined:
                ob["declined"] += 1
            else:
                ob["wait_sum"] += wait_m
            if m:
                ob["completed"] += 1
                ob["proc_sum"] += m["proc_min"]
                ob["back_sum"] += m["back_min"]

    slot_list = []
    for b in slots.values():
        seats_vals = list(b["dates_seen"].values())
        cap_min = sum(s * 30 for s in seats_vals)
        seats_avg = round(sum(seats_vals) / len(seats_vals), 1) if seats_vals else 0.0
        load_min = b["proc_sum"] + b["back_sum"]
        slot_list.append({
            "dept_id": b["dept_id"],
            "counter_type": b["counter_type"],
            "band": b["band"],
            "seats_avg": seats_avg,
            "capacity_min": cap_min,
            "arrivals": b["arrivals"],
            "completed": b["completed"],
            "carryover": b["carryover"],
            "avg_wait": round(b["wait_sum"] / b["arrivals"], 1) if b["arrivals"] else 0.0,
            "proc_min": round(b["proc_sum"], 1),
            "back_min": round(b["back_sum"], 1),
            "load_rate_pct": round(load_min / cap_min * 100, 1) if cap_min > 0 else 0.0,
        })
    slot_list.sort(key=lambda x: x["load_rate_pct"], reverse=True)

    ooh_list = []
    for ob in out_of_hours.values():
        active_cnt = max(0, ob["arrivals"] - ob["declined"])
        ooh_list.append({
            "dept_id": ob["dept_id"],
            "counter_type": ob["counter_type"],
            "arrivals": ob["arrivals"],
            "approved": ob["approved"],
            "completed": ob["completed"],
            "declined": ob["declined"],
            "avg_wait": round(ob["wait_sum"] / active_cnt, 1) if active_cnt else 0.0,
            "proc_min": round(ob["proc_sum"], 1),
            "back_min": round(ob["back_sum"], 1),
        })
    ooh_list.sort(key=lambda x: x["arrivals"], reverse=True)
    return {"slots": slot_list, "out_of_hours": ooh_list}


def dashboard_stats(db, date_from, date_to, granularity="hour", dept_id=""):
    """ボトルネック可視化ダッシュボード用の集計データ（在庁時間・リアルタイム滞留・課別進捗・時間帯別）を返す"""
    auto_rollover_prev_days(db)
    now_dt = now_jst()
    today_s = today_str()
    evs = db.q("SELECT visit_id, order_id, kind, at FROM events WHERE substr(at,1,10) BETWEEN ? AND ? ORDER BY at", (date_from, date_to))
    visits_rows = db.q("SELECT id, number, date, created_at, status FROM visits WHERE date BETWEEN ? AND ? AND status<>'取り消し'", (date_from, date_to))
    orders = db.q(
        "SELECT o.id, o.visit_id, o.procedure_name, o.dept_id, o.counter_type, o.status, o.created_at "
        "FROM orders o JOIN visits v ON v.id=o.visit_id "
        "WHERE v.date BETWEEN ? AND ? AND v.status<>'取り消し'",
        (date_from, date_to),
    )
    live_orders = db.q(
        "SELECT o.id, o.visit_id, o.procedure_name, o.dept_id, o.status, o.created_at "
        "FROM orders o JOIN visits v ON v.id=o.visit_id "
        "WHERE v.date=? AND v.status<>'取り消し' AND o.status IN ('待機中', '呼び出し中', '対応中', '裏作業中')",
        (today_s,),
    )
    all_depts_list = sorted({o["dept_id"] for o in orders} | {o["dept_id"] for o in live_orders})
    if dept_id:
        orders = [o for o in orders if o["dept_id"] == dept_id]
        live_orders = [o for o in live_orders if o["dept_id"] == dept_id]
        valid_vids = {o["visit_id"] for o in orders}
        visits_rows = [v for v in visits_rows if v["id"] in valid_vids]
    visit_created = {v["id"]: v["created_at"] for v in visits_rows}
    visit_meta = {v["id"]: v for v in visits_rows}
    order_map = {o["id"]: o for o in orders}
    per_order = {}
    absent_by_proc = {}
    absent_total = 0
    declined_ids = set()
    approved_ids = set()
    for e in evs:
        oid = e["order_id"]
        if oid is None or oid not in order_map:
            continue
        per_order.setdefault(oid, []).append(e)
        if e["kind"] == "時間外見送り":
            declined_ids.add(oid)
        elif e["kind"] == "時間外特別対応":
            approved_ids.add(oid)
        if e["kind"] == "不在":
            absent_total += 1
            o = order_map[oid]
            k = (o["dept_id"], o["procedure_name"])
            absent_by_proc[k] = absent_by_proc.get(k, 0) + 1

    records = []
    order_end_map = {}
    order_metrics = {}
    for oid, o in order_map.items():
        lst = per_order.get(oid, [])
        start = end = None
        back_sec = 0.0
        bstart = None
        for e in lst:
            t = datetime.fromisoformat(e["at"])
            if e["kind"] == "開始" and start is None:
                start = t
            elif e["kind"] == "終了":
                end = t
            elif e["kind"] == "裏作業開始":
                bstart = t
            elif e["kind"] == "裏作業終了" and bstart:
                back_sec += (t - bstart).total_seconds()
                bstart = None
        if not (start and end):
            continue
        order_end_map[oid] = end
        created_dt = to_jst(datetime.fromisoformat(o["created_at"]))
        mins_of_day = created_dt.hour * 60 + created_dt.minute
        bh_dash = get_business_hours(db)
        is_ooh_rec = (oid in approved_ids) or not (bh_dash["start_min"] <= mins_of_day < bh_dash["end_min"])
        wait_min = max(0.0, (start - created_dt).total_seconds() / 60.0)
        proc_min = max(0.0, ((end - start).total_seconds() - back_sec) / 60.0)
        back_min = max(0.0, back_sec / 60.0)
        order_metrics[oid] = {"start": start, "end": end, "wait_min": wait_min, "proc_min": proc_min, "back_min": back_min}
        records.append({
            "visit_id": o["visit_id"],
            "dept_id": o["dept_id"],
            "procedure_name": o["procedure_name"],
            "wait_min": wait_min,
            "proc_min": proc_min,
            "back_min": back_min,
            "total_min": wait_min + proc_min + back_min,
            "start": start,
            "end": end,
            "band": "時間外（特別）" if is_ooh_rec else band_of_bh(created_dt, bh_dash),
        })

    # 市民の在庁滞在時間（来庁 created_at 〜 訪問内の全非キャンセル手続きの最終終了）
    visit_orders = {}
    for o in orders:
        if o["status"] not in ("処理キャンセル", "取り消し"):
            visit_orders.setdefault(o["visit_id"], []).append(o)
    stay_minutes = []
    for vid, vorders in visit_orders.items():
        if vorders and all(o["status"] in ("対応済み", "途中終了") for o in vorders) and any(o["id"] in order_end_map for o in vorders):
            v_start = datetime.fromisoformat(visit_created[vid])
            v_end = max(order_end_map[o["id"]] for o in vorders if o["id"] in order_end_map)
            stay_minutes.append(max(0.0, (v_end - v_start).total_seconds() / 60.0))

    def _avg(xs):
        return round(sum(xs) / len(xs), 1) if xs else None

    def _med(xs):
        if not xs:
            return 0.0
        s = sorted(xs)
        m = len(s) // 2
        val = s[m] if len(s) % 2 else (s[m - 1] + s[m]) / 2.0
        return round(val, 1)

    gaps = []
    by_visit = {}
    for r in records:
        by_visit.setdefault(r["visit_id"], []).append(r)
    for lst in by_visit.values():
        lst.sort(key=lambda x: x["start"])
        for a, b in zip(lst, lst[1:]):
            gaps.append(max(0.0, (b["start"] - a["end"]).total_seconds() / 60.0))

    summary = {
        "visits": len(visits_rows),
        "orders_done": len(records),
        "avg_wait_minutes": _avg([r["wait_min"] for r in records]),
        "max_wait_minutes": round(max((r["wait_min"] for r in records)), 1) if records else None,
        "avg_proc_minutes": _avg([r["proc_min"] for r in records]),
        "avg_back_minutes": _avg([r["back_min"] for r in records]),
        "avg_gap_minutes": _avg(gaps),
        "avg_stay_minutes": _avg(stay_minutes),
        "max_stay_minutes": round(max(stay_minutes), 1) if stay_minutes else None,
        "absent_count": absent_total,
    }

    proc_groups = {}
    for r in records:
        proc_groups.setdefault((r["dept_id"], r["procedure_name"]), []).append(r)
    by_procedure = []
    for (dept_id, pname), lst in proc_groups.items():
        waits = [x["wait_min"] for x in lst]
        procs = [x["proc_min"] for x in lst]
        backs = [x["back_min"] for x in lst]
        totals = [x["total_min"] for x in lst]
        by_procedure.append({
            "dept_id": dept_id,
            "procedure_name": pname,
            "count": len(lst),
            "avg_wait": round(sum(waits) / len(waits), 1),
            "max_wait": round(max(waits), 1),
            "avg_proc": round(sum(procs) / len(procs), 1),
            "median_proc": _med(procs),
            "max_proc": round(max(procs), 1),
            "avg_back": round(sum(backs) / len(backs), 1),
            "total_minutes": round(sum(totals), 1),
            "absent_count": absent_by_proc.get((dept_id, pname), 0),
        })
    by_procedure.sort(key=lambda x: x["total_minutes"], reverse=True)

    # 課別の来庁人数・終了人数（期間内）＋ リアルタイム待機／対応／待ち時間（現在進行中）
    dept_visitors_all = {}
    dept_visitors_open = {}
    for o in orders:
        if o["status"] in ("処理キャンセル", "取り消し"):
            continue
        dept_visitors_all.setdefault(o["dept_id"], set()).add(o["visit_id"])
        if o["status"] not in ("対応済み", "途中終了"):
            dept_visitors_open.setdefault(o["dept_id"], set()).add(o["visit_id"])

    live_start_map = {}
    if live_orders:
        live_ids = [o["id"] for o in live_orders]
        ph = ",".join("?" for _ in live_ids)
        for e in db.q(f"SELECT order_id, MIN(at) AS sat FROM events WHERE kind='開始' AND order_id IN ({ph}) GROUP BY order_id", tuple(live_ids)):
            live_start_map[e["order_id"]] = e["sat"]

    dept_live_wait_cnt = {}
    dept_live_active_cnt = {}
    dept_live_wait_visitors = {}
    dept_live_active_visitors = {}
    dept_live_waits = {}
    rt_proc_groups = {}
    for o in live_orders:
        d = o["dept_id"]
        if o["status"] in ("待機中", "呼び出し中"):
            dept_live_wait_cnt[d] = dept_live_wait_cnt.get(d, 0) + 1
            dept_live_wait_visitors.setdefault(d, set()).add(o["visit_id"])
            dept_live_waits.setdefault(d, []).append(_elapsed_min(now_dt, o["created_at"]))
        else:
            dept_live_active_cnt[d] = dept_live_active_cnt.get(d, 0) + 1
            dept_live_active_visitors.setdefault(d, set()).add(o["visit_id"])
        rt_proc_groups.setdefault((d, o["procedure_name"]), []).append(o)

    first_start_map = {}
    for oid, lst in per_order.items():
        for e in lst:
            if e["kind"] == "開始":
                first_start_map[oid] = datetime.fromisoformat(e["at"])
                break

    dept_all_waits = {}
    proc_all_waits = {}
    for o in orders:
        if o["status"] in ("処理キャンセル", "取り消し"):
            continue
        created_dt = to_jst(datetime.fromisoformat(o["created_at"]))
        if o["id"] in first_start_map:
            wait_m = max(0.0, (first_start_map[o["id"]] - created_dt).total_seconds() / 60.0)
        else:
            wait_m = _elapsed_min(now_dt, o["created_at"])
        dept_all_waits.setdefault(o["dept_id"], []).append(wait_m)
        proc_all_waits.setdefault((o["dept_id"], o["procedure_name"]), []).append(wait_m)

    dept_groups = {}
    for r in records:
        dept_groups.setdefault(r["dept_id"], []).append(r)
    all_depts = set(dept_groups) | set(dept_visitors_all) | set(dept_live_wait_cnt) | set(dept_live_active_cnt)
    by_dept = []
    for dept_id in all_depts:
        lst = dept_groups.get(dept_id, [])
        tw = sum(x["wait_min"] for x in lst)
        tp = sum(x["proc_min"] for x in lst)
        tb = sum(x["back_min"] for x in lst)
        v_all = dept_visitors_all.get(dept_id, set())
        v_open = dept_visitors_open.get(dept_id, set())
        lw = dept_live_waits.get(dept_id, [])
        by_dept.append({
            "dept_id": dept_id,
            "count": len(lst),
            "visitors_total": len(v_all),
            "visitors_done": len(v_all - v_open),
            "total_wait": round(tw, 1),
            "total_proc": round(tp, 1),
            "total_back": round(tb, 1),
            "total_minutes": round(tw + tp + tb, 1),
            "avg_wait": round(tw / len(lst), 1) if lst else 0.0,
            "avg_proc": round(tp / len(lst), 1) if lst else 0.0,
            "waiting_now": dept_live_wait_cnt.get(dept_id, 0),
            "active_now": dept_live_active_cnt.get(dept_id, 0),
            "waiting_visitors": len(dept_live_wait_visitors.get(dept_id, set())),
            "active_visitors": len(dept_live_active_visitors.get(dept_id, set())),
            "current_avg_wait": round(sum(lw) / len(lw), 1) if lw else None,
            "current_max_wait": round(max(lw), 1) if lw else None,
        })
    by_dept.sort(key=lambda x: (x["waiting_now"] + x["active_now"], x["total_minutes"]), reverse=True)

    realtime_procedures = []
    for (dept_id, pname), lst in rt_proc_groups.items():
        waits = [_elapsed_min(now_dt, o["created_at"]) for o in lst if o["status"] in ("待機中", "呼び出し中")]
        actives = [_elapsed_min(now_dt, live_start_map[o["id"]]) for o in lst if o["status"] in ("対応中", "裏作業中") and o["id"] in live_start_map]
        w_cnt = sum(1 for o in lst if o["status"] in ("待機中", "呼び出し中"))
        a_cnt = sum(1 for o in lst if o["status"] in ("対応中", "裏作業中"))
        realtime_procedures.append({
            "dept_id": dept_id,
            "procedure_name": pname,
            "waiting_count": w_cnt,
            "active_count": a_cnt,
            "current_avg_wait": round(sum(waits) / len(waits), 1) if waits else None,
            "current_max_wait": round(max(waits), 1) if waits else None,
            "current_max_active": round(max(actives), 1) if actives else None,
        })
    realtime_procedures.sort(key=lambda x: max(x["current_max_wait"] or 0, x["current_max_active"] or 0), reverse=True)

    bh_dash_band = get_business_hours(db)
    dyn_bands = dynamic_bands(bh_dash_band["start_min"], bh_dash_band["end_min"])
    band_groups = {b: [] for b in dyn_bands}
    band_groups["時間外（特別）"] = []
    for r in records:
        if r["band"] in band_groups:
            band_groups[r["band"]].append(r)
    band_open_counts = {b: 0 for b in dyn_bands + ["時間外（特別）"]}
    if date_from <= today_str() <= date_to:
        for o in live_orders:
            cdt = to_jst(datetime.fromisoformat(o["created_at"]))
            m_day = cdt.hour * 60 + cdt.minute
            is_ooh_open = (o["id"] in approved_ids) or not (bh_dash_band["start_min"] <= m_day < bh_dash_band["end_min"])
            bk = "時間外（特別）" if is_ooh_open else band_of_bh(cdt, bh_dash_band)
            if bk in band_open_counts:
                band_open_counts[bk] += 1
    by_band = []
    for b in dyn_bands + ["時間外（特別）"]:
        lst = band_groups[b]
        by_band.append({
            "band": b,
            "count": len(lst),
            "open_count": band_open_counts.get(b, 0),
            "avg_wait": round(sum(x["wait_min"] for x in lst) / len(lst), 1) if lst else 0.0,
            "avg_proc": round(sum(x["proc_min"] for x in lst) / len(lst), 1) if lst else 0.0,
            "total_minutes": round(sum(x["total_min"] for x in lst), 1) if lst else 0.0,
        })

    visit_journeys = []
    finished_wait_pcts = []
    finished_proc_pcts = []
    for vid, vorders in visit_orders.items():
        vm = visit_meta[vid]
        v_created = datetime.fromisoformat(vm["created_at"])
        ordered = sorted(vorders, key=lambda o: (order_metrics[o["id"]]["start"] if o["id"] in order_metrics else datetime.fromisoformat(o["created_at"])))
        steps = []
        initial_wait_min = 0.0
        gap_wait_min = 0.0
        proc_total_min = 0.0
        back_total_min = 0.0
        prev_end = None
        for idx, o in enumerate(ordered):
            oid = o["id"]
            m = order_metrics.get(oid)
            o_created = datetime.fromisoformat(o["created_at"])
            if m:
                s_dt, e_dt = m["start"], m["end"]
                p_min, b_min = m["proc_min"], m["back_min"]
            else:
                s_str = live_start_map.get(oid)
                s_dt = datetime.fromisoformat(s_str) if s_str else None
                e_dt = None
                p_min = _elapsed_min(now_dt, s_str) if s_str else 0.0
                b_min = 0.0
            if idx == 0:
                ref_s = s_dt if s_dt else (now_dt if v_created.tzinfo else now_dt.replace(tzinfo=None))
                initial_wait_min = max(0.0, (ref_s - v_created).total_seconds() / 60.0)
                gap_from_prev = 0.0
                w_step = initial_wait_min
            else:
                ref_s = s_dt if s_dt else (now_dt if o_created.tzinfo else now_dt.replace(tzinfo=None))
                gap_from_prev = max(0.0, (ref_s - prev_end).total_seconds() / 60.0) if prev_end else max(0.0, (ref_s - o_created).total_seconds() / 60.0)
                gap_wait_min += gap_from_prev
                w_step = gap_from_prev
            proc_total_min += p_min
            back_total_min += b_min
            if e_dt:
                prev_end = e_dt if (prev_end is None or e_dt > prev_end) else prev_end
            steps.append({
                "dept_id": o["dept_id"],
                "procedure_name": o["procedure_name"],
                "status": o["status"],
                "wait_min": round(w_step, 1),
                "gap_from_prev_min": round(gap_from_prev, 1),
                "proc_min": round(p_min, 1),
                "back_min": round(b_min, 1),
            })
        wait_total_min = initial_wait_min + gap_wait_min
        is_finished = all(o["status"] in ("対応済み", "途中終了") for o in ordered) and prev_end is not None
        raw_stay = max(0.0, (prev_end - v_created).total_seconds() / 60.0) if is_finished else _elapsed_min(now_dt, vm["created_at"])
        stay_min = max(raw_stay, wait_total_min + proc_total_min + back_total_min)
        wait_ratio = round(wait_total_min / stay_min * 100, 1) if stay_min > 0 else 0.0
        proc_ratio = round((proc_total_min + back_total_min) / stay_min * 100, 1) if stay_min > 0 else 0.0
        if is_finished and stay_min > 0:
            finished_wait_pcts.append(wait_ratio)
            finished_proc_pcts.append(proc_ratio)
        visit_journeys.append({
            "visit_id": vid,
            "number": vm["number"],
            "status": vm["status"],
            "initial_wait_min": round(initial_wait_min, 1),
            "gap_wait_min": round(gap_wait_min, 1),
            "wait_total_min": round(wait_total_min, 1),
            "proc_total_min": round(proc_total_min, 1),
            "back_total_min": round(back_total_min, 1),
            "stay_min": round(stay_min, 1),
            "wait_ratio_pct": wait_ratio,
            "has_absent": any(o["status"] == "不在保留" for o in ordered),
            "has_hold": any(o["status"] == "保留" for o in ordered),
            "steps": steps,
        })
    visit_journeys.sort(key=lambda x: x["stay_min"], reverse=True)
    summary["stay_wait_pct"] = _avg(finished_wait_pcts)
    summary["stay_proc_pct"] = _avg(finished_proc_pcts)
    trend = _build_trend(visit_journeys, visit_meta, granularity)
    cal_slots = calendar_slot_stats(db, orders, order_metrics, first_start_map, now_dt, declined_ids, approved_ids)

    task_groups = {}
    done_order_ids = [o["id"] for o in orders if o["id"] in order_metrics and o.get("procedure_id") != SEL_PROC and o.get("procedure_name") != "選定"]
    orders_with_segs = set()
    if done_order_ids:
        ph_t = ",".join("?" for _ in done_order_ids)
        for s in db.q(f"SELECT * FROM work_segments WHERE order_id IN ({ph_t}) AND ended_at IS NOT NULL", tuple(done_order_ids)):
            orders_with_segs.add(s["order_id"])
            dur_m = max(0.0, (datetime.fromisoformat(s["ended_at"]) - datetime.fromisoformat(s["started_at"])).total_seconds() / 60.0)
            key = (s["task_id"] or "", s["task_name"] or "未設定")
            task_groups.setdefault(key, []).append(dur_m)
    for oid in done_order_ids:
        if oid not in orders_with_segs:
            task_groups.setdefault(("", "未設定"), []).append(order_metrics[oid]["proc_min"])
    by_task = []
    for (tid, tname), mins in task_groups.items():
        by_task.append({
            "task_id": tid,
            "task_name": tname,
            "count": len(mins),
            "total_minutes": round(sum(mins), 1),
            "avg_minutes": round(sum(mins) / len(mins), 1) if mins else 0.0,
            "max_minutes": round(max(mins), 1) if mins else 0.0,
        })
    by_task.sort(key=lambda x: x["total_minutes"], reverse=True)

    return {
        "depts": all_depts_list,
        "summary": summary,
        "by_procedure": by_procedure,
        "by_task": by_task,
        "prev_day_summary": get_prev_day_summary(db),
        "by_dept": by_dept,
        "realtime_procedures": realtime_procedures,
        "visit_journeys": visit_journeys[:50],
        "trend": trend,
        "granularity": granularity,
        "business_hours": get_business_hours(db),
        "calendar_slots": cal_slots,
        "by_band": by_band,
    }
