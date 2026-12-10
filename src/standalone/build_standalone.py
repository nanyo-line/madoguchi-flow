# 単独版（1ファイルHTML）を組み立てる: python3 src/standalone/build_standalone.py
# 出力: madoguchi_demo.html（ブラウザだけで動き、タブ同士で状態を共有する）
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.dirname(HERE)
APP = os.path.dirname(SRC)
sys.path.insert(0, SRC)
from init_db import DEPT_BY_CATEGORY, COUNTERS, PREREQ_SEED, counter_type_for


def main():
    with open(os.path.join(SRC, "config.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    with open(os.path.join(SRC, cfg.get("master_path", "../../life-event-navigator/src/master.json")), encoding="utf-8") as f:
        master = json.load(f)
    cats = {c["category_id"]: c["code"] for c in master["categories"]}
    procedures = []
    for p in master["procedures"]:
        if p.get("deleted"):
            continue
        dept = DEPT_BY_CATEGORY.get(cats.get(p["category_id"], "他"), "福祉課")
        procedures.append({"id": p["proc_no"], "name": p["short_name"], "category": cats.get(p["category_id"], ""),
                           "dept_id": dept, "counter_type": counter_type_for(dept, p["short_name"]), "version": 1})
    procedures.append({"id": "SEL", "name": "選定", "category": "", "dept_id": "住民課", "counter_type": "総合窓口", "version": 1})
    data = {
        "procedures": procedures,
        "life_events": [{"id": e["event_id"], "name": e["name"]} for e in master["events"] if not e.get("deleted")],
        "conditions": [{"id": c["condition_id"], "event_id": c["event_id"], "procedure_id": c["proc_no"],
                        "question": c.get("question"), "is_base": 1 if c.get("is_base") else 0}
                       for c in master["conditions"] if not c.get("deleted")],
        "prerequisites": [{"procedure_id": a, "prereq_procedure_id": b, "type": t, "version": 1} for a, b, t in PREREQ_SEED],
        "departments": [{"id": d, "name": d} for d in ["住民課", "税務課", "福祉課", "保険年金課"]],
        "counters": COUNTERS,
    }
    with open(os.path.join(SRC, "static", "index.html"), encoding="utf-8") as f:
        html = f.read()
    with open(os.path.join(SRC, "static", "style.css"), encoding="utf-8") as f:
        css = f.read()
    with open(os.path.join(SRC, "static", "app.js"), encoding="utf-8") as f:
        appjs = f.read()
    with open(os.path.join(HERE, "core.js"), encoding="utf-8") as f:
        corejs = f.read()
    # 画面の api() を単独版の localApi へ差し替える（app.js の定義より後に置くことで上書きする）
    shim = """
// ---- 単独版: サーバーの代わりにブラウザの中で処理する ----
api = localApi;
window.__csvHref = function(f, t){ const blob = new Blob(["\\ufeff" + eventsCsv(f, t)], {type: "text/csv"}); return URL.createObjectURL(blob); };
"""
    appjs = appjs.replace('$("#st-csv").href = `/api/stats/export.csv?from=${f}&to=${to}`;',
                          '$("#st-csv").href = window.__csvHref(f, to);')
    html = html.replace('<link rel="stylesheet" href="/style.css">', f"<style>\n{css}\n</style>")
    html = html.replace('<script src="/app.js"></script>',
                        f"<script>const FD_DATA = {json.dumps(data, ensure_ascii=False)};</script>\n"
                        f"<script>\n{corejs}\n</script>\n<script>\n{appjs}\n</script>\n<script>{shim}</script>")
    out = os.path.join(APP, "madoguchi_demo.html")
    with open(out, "w", encoding="utf-8") as f:
        f.write(html)
    print(f"単独版を作りました: {out} ({len(html)} bytes)")


if __name__ == "__main__":
    main()
