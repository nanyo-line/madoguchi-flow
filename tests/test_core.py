# 中核（状態と流れの判断）の自動テスト: python3 tests/test_core.py
import os
import sys
import tempfile
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
from db import DB
import core

# 通常フローテストが実行時刻（早朝・夜間）に左右されないよう営業時間内(10:00)を既定にする
core.now_jst = lambda: datetime(2026, 12, 8, 10, 0, tzinfo=core.JST)


def fresh_db():
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    os.unlink(path)
    db = DB(path)
    db.init_schema()
    # 最小の土台データ（init_db の見本と同じ考え方）
    for d in ["住民課", "税務課", "福祉課", "保険年金課"]:
        db.run("INSERT INTO departments(id, name) VALUES(?,?)", (d, d))
    db.run("INSERT INTO procedures VALUES('SEL','選定','','住民課','総合窓口',1)")
    db.run("INSERT INTO procedures VALUES('住民-001','転入届を出す','住民','住民課','手続き用窓口',1)")
    db.run("INSERT INTO procedures VALUES('国保-001','国保に入る','国保','保険年金課','手続き用窓口',1)")
    db.run("INSERT INTO procedures VALUES('税-001','口座振替の申請','税','税務課','手続き用窓口',1)")
    db.run("INSERT INTO prerequisites(procedure_id, prereq_procedure_id, type, version) VALUES('国保-001','住民-001','必須',1)")
    counters = {"住民課": ["総合窓口", "手続き用窓口"], "税務課": ["手続き用窓口"],
                "福祉課": ["手続き用窓口"], "保険年金課": ["手続き用窓口"]}
    for dept, cts in counters.items():
        for ct in cts:
            for wd in range(7):
                for band in core.BANDS:
                    db.run("INSERT INTO calendar_cells VALUES(?,?,?,?,'',1,1)", (dept, ct, wd, band))
    return db


def order_of(db, visit_id, proc):
    return db.one("SELECT * FROM orders WHERE visit_id=? AND procedure_id=?", (visit_id, proc))


def test_flow_and_prereq():
    db = fresh_db()
    v = core.create_visit(db, ["引っ越し（転入・転出・転居）"])
    sel = order_of(db, v["visit_id"], "SEL")
    assert sel["status"] == "呼び出し中", sel  # 総合窓口が空いていれば自動で呼ばれる
    core.start_order(db, sel["id"])
    created = core.issue_orders(db, v["visit_id"], ["住民-001", "国保-001"])
    assert order_of(db, v["visit_id"], "SEL")["status"] == "対応済み"
    kokuho = order_of(db, v["visit_id"], "国保-001")
    assert kokuho["prereq_type"] == "必須" and kokuho["status"] == "待機中"
    ten = order_of(db, v["visit_id"], "住民-001")
    assert ten["status"] == "呼び出し中"  # 住民課の席へ自動で呼ばれる
    # 前提が終わるまで国保は呼ばれない
    assert order_of(db, v["visit_id"], "国保-001")["status"] == "待機中"
    core.start_order(db, ten["id"])
    r = core.end_order(db, ten["id"])
    assert r["visit_completed"] is False
    kokuho = order_of(db, v["visit_id"], "国保-001")
    assert kokuho["status"] == "呼び出し中", kokuho  # 前提が終わったら自動で呼ばれる
    core.start_order(db, kokuho["id"])
    r = core.end_order(db, kokuho["id"])
    assert r["visit_completed"] is True
    visit = db.one("SELECT * FROM visits WHERE id=?", (v["visit_id"],))
    assert visit["status"] == "完了"
    print("ok: 流れと前提（必須）")


def test_no_double_call():
    db = fresh_db()
    v1 = core.create_visit(db, ["税金のこと"])
    v2 = core.create_visit(db, ["税金のこと"])
    for v in (v1, v2):
        sel = order_of(db, v["visit_id"], "SEL")
        if sel["status"] == "呼び出し中":
            core.start_order(db, sel["id"])
            core.issue_orders(db, v["visit_id"], ["税-001"])
    called = db.q("SELECT * FROM orders WHERE procedure_id='税-001' AND status='呼び出し中'")
    assert len(called) == 1, called  # 席は1つなので、二重呼び出しは起きない
    print("ok: 二重呼び出し防止")


def test_cancel_cascade_and_hold():
    db = fresh_db()
    v = core.create_visit(db, ["引っ越し（転入・転出・転居）"])
    sel = order_of(db, v["visit_id"], "SEL")
    core.start_order(db, sel["id"])
    core.issue_orders(db, v["visit_id"], ["住民-001", "国保-001"])
    ten = order_of(db, v["visit_id"], "住民-001")
    core.cancel_order(db, ten["id"])
    kokuho = order_of(db, v["visit_id"], "国保-001")
    assert kokuho["status"] == "保留", kokuho  # 必須の後続は保留（要確認）
    core.resolve_hold(db, kokuho["id"], "続ける")
    assert order_of(db, v["visit_id"], "国保-001")["status"] in ("待機中", "呼び出し中")
    print("ok: 前提キャンセルの波及と保留の解消")


def test_absent_recall_and_close():
    db = fresh_db()
    v = core.create_visit(db, ["税金のこと"])
    sel = order_of(db, v["visit_id"], "SEL")
    core.start_order(db, sel["id"])
    core.issue_orders(db, v["visit_id"], ["税-001"])
    o = order_of(db, v["visit_id"], "税-001")
    assert o["status"] == "呼び出し中"
    core.mark_absent(db, o["id"])
    assert order_of(db, v["visit_id"], "税-001")["status"] == "不在保留"
    core.recall_order(db, o["id"])
    assert order_of(db, v["visit_id"], "税-001")["status"] == "呼び出し中"  # 席が空いていればすぐ呼ばれる
    n = core.close_day(db)
    assert n == 1
    assert db.one("SELECT status FROM visits WHERE id=?", (v["visit_id"],))["status"] == "途中終了"
    print("ok: 不在保留・再呼び出し・閉庁締め")


def test_backoffice_frees_seat():
    db = fresh_db()
    v = core.create_visit(db, ["税金のこと"])
    sel = order_of(db, v["visit_id"], "SEL")
    core.start_order(db, sel["id"])
    core.issue_orders(db, v["visit_id"], ["税-001"])
    o = order_of(db, v["visit_id"], "税-001")
    core.start_order(db, o["id"])
    core.backoffice_start(db, o["id"])
    assert order_of(db, v["visit_id"], "税-001")["status"] == "裏作業中"
    core.backoffice_end(db, o["id"])
    assert order_of(db, v["visit_id"], "税-001")["status"] == "呼び出し中"
    print("ok: 裏作業で席が空き、戻すと再び呼ばれる")


def test_continue_after_hours_with_waiting():
    db = fresh_db()
    # 全曜日・全時間帯を休み（available=0）に設定しても、待機者がいれば処理を続ける
    db.run("UPDATE calendar_cells SET available=0, seats=0")
    v1 = core.create_visit(db, ["税金のこと"])
    v2 = core.create_visit(db, ["税金のこと"])
    sel1 = order_of(db, v1["visit_id"], "SEL")
    assert sel1["status"] == "呼び出し中"
    core.start_order(db, sel1["id"])
    core.issue_orders(db, v1["visit_id"], ["税-001"])
    # 閉庁時刻（00:00）を過ぎていても、未完了の訪問があれば自動締めされない
    core.maybe_auto_close(db, "00:00")
    assert db.one("SELECT status FROM visits WHERE id=?", (v1["visit_id"],))["status"] == "進行中"
    assert db.one("SELECT status FROM visits WHERE id=?", (v2["visit_id"],))["status"] == "受付済み"
    # 1人目が総合窓口を終えた後、2人目が自動で呼ばれる
    sel2 = order_of(db, v2["visit_id"], "SEL")
    assert sel2["status"] == "呼び出し中"
    print("ok: 時間外・休み枠でも待機者がいれば処理を続ける")


def test_cancel_visit_clears_calling_orders():
    db = fresh_db()
    today = core.today_str()
    # ケース1: 手続きを1つも行わずに訪問取消した場合は「取り消し」となり集計対象外
    v1 = core.create_visit(db, ["転入（市外から引っ越し）"])
    sel1 = order_of(db, v1["visit_id"], "SEL")
    core.start_order(db, sel1["id"])
    core.issue_orders(db, v1["visit_id"], ["住民-001", "国保-001"])
    o1 = order_of(db, v1["visit_id"], "住民-001")
    assert o1["status"] == "呼び出し中"
    core.cancel_visit(db, v1["visit_id"])
    assert db.one("SELECT status FROM visits WHERE id=?", (v1["visit_id"],))["status"] == "取り消し"
    for r in db.q("SELECT status, seat_no FROM orders WHERE visit_id=? AND procedure_id<>'SEL'", (v1["visit_id"],)):
        assert r["status"] == "処理キャンセル"
        assert r["seat_no"] is None
    st1 = core.stats(db, today, today)
    assert st1["visits"] == 0
    assert st1["orders_done"] == 0

    # ケース2: 一部の手続きを完了後に残りを一括取消した場合は「完了」となり、完了済み手続きは集計対象になる
    v2 = core.create_visit(db, ["転入（市外から引っ越し）"])
    sel2 = order_of(db, v2["visit_id"], "SEL")
    core.start_order(db, sel2["id"])
    core.issue_orders(db, v2["visit_id"], ["住民-001", "国保-001"])
    p1 = order_of(db, v2["visit_id"], "住民-001")
    core.start_order(db, p1["id"])
    core.end_order(db, p1["id"])
    core.cancel_visit(db, v2["visit_id"])
    assert db.one("SELECT status FROM visits WHERE id=?", (v2["visit_id"],))["status"] == "完了"
    assert order_of(db, v2["visit_id"], "住民-001")["status"] == "対応済み"
    assert order_of(db, v2["visit_id"], "国保-001")["status"] == "処理キャンセル"
    st2 = core.stats(db, today, today)
    assert st2["visits"] == 1
    assert "転入届を出す" in st2["avg_minutes_by_procedure"]
    assert "国保に入る" not in st2["avg_minutes_by_procedure"]
    print("ok: 総合窓口での訪問取消・途中完了時の集計対象制御が正しく動く")


def test_same_visitor_bundled_at_counter():
    db = fresh_db()
    db.run("INSERT INTO procedures VALUES('住民-006','印鑑登録をする','住民','住民課','手続き用窓口',1)")
    v = core.create_visit(db, ["転入（市外から引っ越し）"])
    sel = order_of(db, v["visit_id"], "SEL")
    core.start_order(db, sel["id"])
    core.issue_orders(db, v["visit_id"], ["住民-001", "住民-006"])
    st = core.full_state(db)
    # 同一訪問が同課に2件待機していても、待ち人数は1件（1人）として数える
    assert st["waiting_counts"].get("住民課", 0) == 1
    o1 = order_of(db, v["visit_id"], "住民-001")
    assert o1["status"] == "呼び出し中"
    seat_no = o1["seat_no"]
    core.start_order(db, o1["id"])
    core.end_order(db, o1["id"])
    # 同じ窓口の次手続きが同じ席番号へ引き継がれて呼ばれる
    o2 = order_of(db, v["visit_id"], "住民-006")
    assert o2["status"] == "呼び出し中"
    assert o2["seat_no"] == seat_no
    print("ok: 同じ窓口で同じ番号は1案件として扱われ、同一席で次手続きへ進む")


def test_direct_routing_purposes():
    db = fresh_db()
    db.run("INSERT INTO reception_purposes VALUES('転入（市外から引っ越し）',1,'general','','')")
    db.run("INSERT INTO reception_purposes VALUES('税金のこと',2,'direct','税務課','手続き用窓口')")
    # 1. 直行ルートのみ選択: 総合窓口(SEL)を通らず税務課へ直行・呼び出し・完了
    v1 = core.create_visit(db, ["税金のこと"])
    assert v1["route"] == "direct"
    assert "税務課" in v1["guidance"]
    assert order_of(db, v1["visit_id"], "SEL") is None
    o_tax = order_of(db, v1["visit_id"], "DIRECT")
    assert o_tax["dept_id"] == "税務課"
    assert o_tax["status"] == "呼び出し中"
    core.start_order(db, o_tax["id"])
    res = core.end_order(db, o_tax["id"])
    assert res["visit_completed"] is True
    assert db.one("SELECT status FROM visits WHERE id=?", (v1["visit_id"],))["status"] == "完了"
    # 2. 複数直行ルートの同時選択: 1. 2. の順位付き・改行ありで案内される
    db.run("INSERT INTO reception_purposes VALUES('保険のこと',3,'direct','保険年金課','手続き用窓口')")
    v_multi = core.create_visit(db, ["税金のこと", "保険のこと"])
    assert v_multi["route"] == "direct"
    assert "1. " in v_multi["guidance"] and "2. " in v_multi["guidance"] and "\n" in v_multi["guidance"]
    # 3. 総合窓口ルートと同時選択: 総合窓口が優先される
    v2 = core.create_visit(db, ["転入（市外から引っ越し）", "税金のこと"])
    assert v2["route"] == "general"
    assert order_of(db, v2["visit_id"], "SEL") is not None
    print("ok: 受付用件ごとの直行ルートと総合窓口優先ルールが正しく動く")


def test_close_day_resets_number():
    db = fresh_db()
    v1 = core.create_visit(db, ["転入（市外から引っ越し）"])
    v2 = core.create_visit(db, ["転入（市外から引っ越し）"])
    assert v1["number"] == 1 and v2["number"] == 2
    n = core.close_day(db)
    assert n == 2
    assert db.one("SELECT status FROM visits WHERE id=?", (v1["visit_id"],))["status"] == "途中終了"
    assert db.one("SELECT status FROM visits WHERE id=?", (v2["visit_id"],))["status"] == "途中終了"
    v3 = core.create_visit(db, ["転入（市外から引っ越し）"])
    assert v3["number"] == 1
    print("ok: 閉庁締めで未完了処理が強制終了し、受付番号が1番にリセットされる")


def test_direct_routing_prioritizes_available_counter():
    db = fresh_db()
    db.run("INSERT INTO reception_purposes VALUES('税金のこと',1,'direct','税務課','手続き用窓口')")
    db.run("INSERT INTO reception_purposes VALUES('保険のこと',2,'direct','保険年金課','手続き用窓口')")
    # 税務課を1人対応中（空きなし）にする
    v_busy = core.create_visit(db, ["税金のこと"])
    o_tax = order_of(db, v_busy["visit_id"], "DIRECT")
    core.start_order(db, o_tax["id"])
    # 税金・保険の両方を選んだとき、空いている保険年金課が1番目になる
    v_next = core.create_visit(db, ["税金のこと", "保険のこと"])
    lines = v_next["guidance"].splitlines()
    assert lines[1].startswith("1. 保険年金課")
    assert lines[2].startswith("2. 税務課")
    print("ok: 複数直行窓口では空きがある窓口が1番目に優先案内される")


if __name__ == "__main__":
    test_flow_and_prereq()
    test_no_double_call()
    test_cancel_cascade_and_hold()
    test_absent_recall_and_close()
    test_backoffice_frees_seat()
    test_continue_after_hours_with_waiting()
    test_cancel_visit_clears_calling_orders()
    test_same_visitor_bundled_at_counter()
    test_direct_routing_purposes()
    test_close_day_resets_number()
    test_direct_routing_prioritizes_available_counter()
    # 時間外(06:30)は各課窓口が自動呼び出しされず待機中に留まり、特別対応で呼び出されることを検証
    orig_now = core.now_jst
    try:
        core.now_jst = lambda: datetime(2026, 12, 8, 6, 30, tzinfo=core.JST)
        db_ooh = fresh_db()
        vo = core.create_visit(db_ooh, ["税金のこと"])
        selo = order_of(db_ooh, vo["visit_id"], "SEL")
        core.start_order(db_ooh, selo["id"])
        core.issue_orders(db_ooh, vo["visit_id"], ["税-001"])
        taxo = order_of(db_ooh, vo["visit_id"], "税-001")
        assert taxo["status"] == "待機中"
        core.special_out_of_hours(db_ooh, taxo["id"], True)
        assert order_of(db_ooh, vo["visit_id"], "税-001")["status"] == "呼び出し中"
        print("ok: 時間外は自動呼び出しせず待機中に留まり、特別対応で呼び出される")
    finally:
        core.now_jst = orig_now
    print("すべてのテストが通りました")
