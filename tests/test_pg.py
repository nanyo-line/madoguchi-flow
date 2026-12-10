# PostgreSQL版のデータ層で、中核テストと同じシナリオを通す
# 実行: MADOGUCHI_TEST_PG_DSN="host=... port=... dbname=... user=..." python3 tests/test_pg.py
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import make_db
import core
import test_core

DSN = os.environ.get("MADOGUCHI_TEST_PG_DSN")
if not DSN:
    print("MADOGUCHI_TEST_PG_DSN が無いため、PostgreSQLテストを飛ばします")
    sys.exit(0)

_db = make_db({"database": {"kind": "postgres", "dsn": DSN}}, os.path.dirname(os.path.abspath(__file__)))


def pg_fresh():
    _db.run("TRUNCATE visits, orders, events, procedures, life_events, conditions, prerequisites,"
            " departments, calendar_cells, seat_states, settings RESTART IDENTITY CASCADE")
    for d in ["住民課", "税務課", "福祉課", "保険年金課"]:
        _db.run("INSERT INTO departments(id, name) VALUES(?,?)", (d, d))
    _db.run("INSERT INTO procedures VALUES('SEL','選定','','住民課','総合窓口',1)")
    _db.run("INSERT INTO procedures VALUES('住民-001','転入届を出す','住民','住民課','手続き用窓口',1)")
    _db.run("INSERT INTO procedures VALUES('国保-001','国保に入る','国保','保険年金課','手続き用窓口',1)")
    _db.run("INSERT INTO procedures VALUES('税-001','口座振替の申請','税','税務課','手続き用窓口',1)")
    _db.run("INSERT INTO prerequisites VALUES('国保-001','住民-001','必須',1)")
    counters = {"住民課": ["総合窓口", "手続き用窓口"], "税務課": ["手続き用窓口"],
                "福祉課": ["手続き用窓口"], "保険年金課": ["手続き用窓口"]}
    rows = []
    for dept, cts in counters.items():
        for ct in cts:
            for wd in range(7):
                for band in core.BANDS:
                    rows.append((dept, ct, wd, band))
    _db.run_many("INSERT INTO calendar_cells VALUES(?,?,?,?,'',1,1)", rows)
    return _db


test_core.fresh_db = pg_fresh

if __name__ == "__main__":
    test_core.test_flow_and_prereq()
    test_core.test_no_double_call()
    test_core.test_cancel_cascade_and_hold()
    test_core.test_absent_recall_and_close()
    test_core.test_backoffice_frees_seat()
    print("PostgreSQL版: すべてのテストが通りました")
