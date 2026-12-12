// 窓口フロー デモ画面（UI定義書の画面構成・文言に沿う）
const $ = (s, el=document) => el.querySelector(s);
const main = $("#main");
let state = null, masters = null;
let role = JSON.parse(localStorage.getItem("fd_role") || "null");
{ // 端末ごとに役割つきのURLで開けるようにする（例: ?role=window&dept=税務課）
  const q = new URLSearchParams(location.search);
  if(q.get("role")){ role = {kind: q.get("role"), dept: q.get("dept") || undefined}; localStorage.setItem("fd_role", JSON.stringify(role)); }
}
const DEV_AUTO_ADMIN = false; // 安全のため正本では合言葉ログイン必須
function loadPreTasks(){
  try { return JSON.parse(localStorage.getItem("madoguchi_preTasks") || "{}") || {}; }
  catch { return {}; }
}
function savePreTasks(){
  try { localStorage.setItem("madoguchi_preTasks", JSON.stringify(ui.preTasks)); } catch {}
}
let ui = { proxy:false, selVisit:null, selChecked:new Set(), selTab:null, selVisitId:null, selCat:"すべて", selQuery:"", winCounter:null, adminTab:"cal", calSub:"weekly", calDept:"市民課", calCounter:"手続き用窓口", calView:"month", calDate:new Date().toLocaleDateString("sv-SE"), calViewDept:"すべて", ovBand:"9:00", ovAvail:"1", ovSeats:1, counterDept:null, pmQuery:"", pmDept:"すべて", secDept:"市民課", prDept:"すべて", prCat:"すべて", prMode:"list", prEdit:null, token:"", csvResult:null, preTask:{}, preTasks:loadPreTasks() };
const deptName = id => masters?.departments?.find(d => d.id === id)?.name || id;
const cmpCounter = (a, b) => {
  const order = ["総合", "証明", "手続"];
  const ia = order.findIndex(k => a.includes(k));
  const ib = order.findIndex(k => b.includes(k));
  const ra = ia === -1 ? 99 : ia;
  const rb = ib === -1 ? 99 : ib;
  return ra !== rb ? ra - rb : a.localeCompare(b, "ja");
};
const sortCounters = list => [...list].sort(cmpCounter);
const sortCounterRows = rows => [...rows].sort((a, b) => cmpCounter(a.counter_type, b.counter_type));
const secByCat = (cat, deptId) => (deptId && masters?.sections?.find(s => s.category === cat && s.dept_id === deptId)) || masters?.sections?.find(s => s.category === cat);
const catLabel = cat => { const c = cat || "その他"; const s = secByCat(c); return s ? `${c}（${s.name}）` : c; };
const procMismatchReason = p => {
  if(p.id === "SEL") return "";
  const s = secByCat(p.category);
  if(!s) return "係が未登録です";
  if(s.dept_id !== p.dept_id) return `係の所属課（${deptName(s.dept_id)}）と不一致`;
  return "";
};

const STATUS_WORD = { "不在保留":"呼び出し不在", "処理キャンセル":"取り消し", "保留":"前提の確認待ち", "裏作業中":"バックオフィス中" };
const STATUS_MARK = { "待機中":"○", "呼び出し中":"▶", "対応中":"●", "裏作業中":"■", "対応済み":"✓", "保留":"▲", "不在保留":"△", "処理キャンセル":"×", "途中終了":"―", "完了":"✓", "受付済み":"", "進行中":"○" };
const word = s => STATUS_WORD[s] || s;
const badge = s => `<span class="badge st-${s}">${STATUS_MARK[s]||""} ${word(s)}</span>`;
const counterBadge = ct => `<span class="counter-tag${ct && ct !== "手続き用窓口" ? " is-special" : ""}">${esc(ct)}</span>`;
const seatCardClass = (s, busy) => s.suspended ? "seat-suspended" : busy?.status === "呼び出し中" ? "seat-calling" : busy?.status === "対応中" ? "seat-active" : busy?.status === "裏作業中" ? "seat-backoffice" : "";
const counterTabClass = (dept, ct, orders) => {
  const seats = state.seats[`${dept}|${ct}`] || [];
  if(!seats.length) return "";
  const classes = seats.map(s => {
    const busy = orders.find(o=>o.dept_id===dept && o.counter_type===ct && o.seat_no===s.seat_no && ["呼び出し中","対応中","裏作業中"].includes(o.status));
    return seatCardClass(s, busy);
  });
  if(classes.includes("seat-calling")) return "seat-calling";
  if(classes.includes("seat-active")) return "seat-active";
  if(classes.includes("seat-backoffice")) return "seat-backoffice";
  if(seats.every(s=>s.suspended)) return "seat-suspended";
  return "";
};
function renderStatusTable(list, myDept, title, allowAllFix=false){
  return `<h3>${esc(title)}</h3><table><tr><th>番号</th><th>手続き</th><th>課・窓口</th><th>状態</th><th>経過</th><th>操作</th></tr>` +
    (list.length ? list.map(o=>`<tr><td>${o.number}</td><td>${esc(o.procedure_name)}</td><td>${esc(deptName(o.dept_id))}／${counterBadge(o.counter_type)}</td><td>${badge(o.status)}${o.prereq_reason?`<div class="text-danger" style="margin-top:2px">${esc(o.prereq_reason)}</div>`:""}</td><td>${waitBadge(o) || '<span class="muted">―</span>'}</td>
    <td>${(allowAllFix || o.dept_id===myDept)?`<button class="btn-text nowrap" data-fix="${o.id}" data-cur="${esc(o.status)}" data-num="${o.number}" data-proc="${esc(o.procedure_name)}">状態を手動で直す</button>`:""}</td></tr>`).join("") : `<tr><td colspan="6" class="muted">該当する手続きはありません</td></tr>`) + `</table>`;
}
function bindManualFix(container){
  container.querySelectorAll("[data-fix]").forEach(b=>b.onclick=()=>{
    const oid = +b.dataset.fix, cur = b.dataset.cur || "", num = b.dataset.num || "", proc = b.dataset.proc || "";
    const old = $("#manual-fix-overlay"); if(old) old.remove();
    const ov = document.createElement("div");
    ov.id = "manual-fix-overlay";
    ov.className = "sheet-overlay";
    ov.innerHTML = `<div class="card" style="max-width:460px;margin:60px auto;background:#fff;padding:20px">
      <h3 style="margin-top:0">状態を手動で直す</h3>
      <p><strong>${esc(num)} 番</strong>「${esc(proc)}」</p>
      <p>現在の状態: ${badge(cur)}</p>
      <p class="muted">変更後の状態を選んでください:</p>
      <div class="grid" style="grid-template-columns:1fr 1fr;gap:8px;margin:12px 0">
        ${[["待機中","待機中"],["対応済み","対応済み"],["取り消し","処理キャンセル"],["呼び出し不在","不在保留"]].map(([lbl,val])=>`<button type="button" class="btn-sub" data-pickfix="${val}">${lbl}</button>`).join("")}
      </div>
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn-text" id="fix-cancel">キャンセル</button></div>
    </div>`;
    document.body.appendChild(ov);
    $("#fix-cancel", ov).onclick = ()=>ov.remove();
    ov.onclick = e => { if(e.target === ov) ov.remove(); };
    ov.querySelectorAll("[data-pickfix]").forEach(btn=>btn.onclick=async()=>{
      const st = btn.dataset.pickfix;
      ov.remove();
      await act("/api/order/fix",{order_id:oid, status:st},"直しました");
    });
  });
}
function formatPurposeLabel(label){
  const m = String(label || "").match(/^(.+?)(（[^）]*）)$/);
  return m ? `${esc(m[1])}<span class="purpose-sub">${esc(m[2])}</span>` : esc(label);
}
function buildTaskCandidates(o){
  const v = state?.visits?.find(x => x.id === o.visit_id);
  const purposes = v?.purposes || [];
  const allTasks = (masters?.work_tasks || []).filter(t => t.enabled !== 0);
  const targetEvs = targetEventsOf(purposes);
  const purposeProcIds = new Set((masters?.conditions || []).filter(c => targetEvs.has(c.event_id)).map(c => c.procedure_id));
  const isPurposeTask = t => {
    if(t.procedure_id && purposeProcIds.has(t.procedure_id)) return true;
    if(purposes.includes("証明書がほしい") && (t.category==="発行" || t.category==="交付" || t.name.includes("証明") || t.counter_type==="証明書の案内窓口")) return true;
    if((purposes.includes("保険のこと") || purposes.includes("保険・年金のこと")) && (t.procedure_id?.startsWith("国保") || t.dept_id==="保険年金課")) return true;
    if(purposes.includes("税金のこと") && (t.procedure_id?.startsWith("税") || t.dept_id==="税務課")) return true;
    return false;
  };
  const lastId = o.last_task_id || "";
  const lastTask = lastId ? allTasks.find(t => t.id === lastId) : null;
  const visitMatched = (o.procedure_id && o.procedure_id !== "DIRECT")
    ? allTasks.filter(t => t.id !== lastId && t.procedure_id === o.procedure_id)
    : [];
  const purposeMatched = allTasks.filter(t => t.id !== lastId && !visitMatched.includes(t) && t.dept_id === o.dept_id && isPurposeTask(t));
  const deptRest = allTasks.filter(t => t.id !== lastId && !visitMatched.includes(t) && !purposeMatched.includes(t) && t.dept_id === o.dept_id);
  const catOrder = ["発行", "交付", "申請受付", "手続き", "相談"];
  const sortTasks = arr => arr.sort((a,b) => {
    const ia = catOrder.indexOf(a.category), ib = catOrder.indexOf(b.category);
    return (ia===-1?99:ia) - (ib===-1?99:ib) || a.id.localeCompare(b.id);
  });
  sortTasks(purposeMatched); sortTasks(deptRest);
  const hasNarrow = (visitMatched.length + purposeMatched.length) > 0;
  return {v, purposes, allTasks, lastTask, visitMatched, purposeMatched, deptRest, hasNarrow};
}
function buildInlineTaskSelector(o){
  const {purposes, allTasks, lastTask, visitMatched, purposeMatched, deptRest, hasNarrow} = buildTaskCandidates(o);
  const defaultId = lastTask?.id || visitMatched[0]?.id || purposeMatched[0]?.id || "";
  if(!(o.id in ui.preTasks)){
    const planned = (o.planned_tasks || []).map(x => x.task_id).filter(Boolean);
    ui.preTasks[o.id] = planned.length ? planned : [];
  }
  const pickedIds = ui.preTasks[o.id] || [];
  const taskById = id => allTasks.find(t => t.id === id);
  const chipsHtml = pickedIds.length
    ? pickedIds.map(id => {
        const t = taskById(id);
        return `<span class="sel-chip" style="font-size:15px;padding:4px 12px">${esc(t?.name || id)} <button type="button" data-del-pretask="${o.id}|${esc(id)}" style="background:none;border:none;color:#0017c1;font-weight:bold;min-height:auto;padding:0 2px;cursor:pointer">×</button></span>`;
      }).join("")
    : `<span class="muted">（未登録：下から業務を選んで「＋ リストに追加」を押すと開始ボタンが有効になります）</span>`;
  const opt = t => `<option value="${esc(t.id)}">${esc(t.name)}（${esc(t.category)}）</option>`;
  let opts = `<option value="" selected>-- 業務を選択してください --</option>`;
  if(lastTask) opts += `<optgroup label="前回の業務">${opt(lastTask)}</optgroup>`;
  if(visitMatched.length) opts += `<optgroup label="この訪問の手続き">${visitMatched.map(opt).join("")}</optgroup>`;
  if(purposeMatched.length) opts += `<optgroup label="受付用件（${esc(purposes.join("・")||"対象")}）に合う業務">${purposeMatched.map(opt).join("")}</optgroup>`;
  if(!hasNarrow && deptRest.length) opts += `<optgroup label="${esc(deptName(o.dept_id))}の業務">${deptRest.map(opt).join("")}</optgroup>`;
  return `<div style="margin:8px 0;padding:8px 12px;border:1px solid #2f6feb;border-radius:8px;background:#f8fbff">
    <div style="font-size:14px;font-weight:bold;color:#0017c1;margin-bottom:4px">行う業務リスト（${pickedIds.length}件選択中）:</div>
    <div class="row" style="margin-bottom:6px">${chipsHtml}</div>
    <div class="row" style="align-items:center">
      <select data-pretask="${o.id}" style="min-height:38px;max-width:340px;font-size:15px">${opts}</select>
      <button type="button" class="btn-sub" data-add-pretask="${o.id}" style="min-height:38px;padding:4px 12px">＋ リストに追加</button>
      <button type="button" class="btn-sub" data-pick-other="${o.id}" style="min-height:38px;padding:4px 12px">全体から探して追加</button>
    </div>
  </div>`;
}
function openTaskPicker(o, mode="start"){
  const old = $("#task-picker-overlay"); if(old) old.remove();
  const {v, purposes, lastTask, visitMatched, purposeMatched, deptRest, hasNarrow} = buildTaskCandidates(o);
  let showAll = !hasNarrow || mode === "preselect" || mode === "add_active";
  const ov = document.createElement("div");
  ov.id = "task-picker-overlay";
  ov.className = "sheet-overlay";
  const renderList = q => {
    const kw = q.trim().toLowerCase();
    const match = t => !kw || `${t.name} ${t.category} ${t.id}`.toLowerCase().includes(kw);
    const btn = (t, tag="") => `<button type="button" class="btn-sub" style="text-align:left;justify-content:flex-start" data-picktask="${esc(t.id)}"><span><strong>${esc(t.name)}</strong> <span class="muted">（${esc(t.category)}）</span>${tag?` <span class="badge">${esc(tag)}</span>`:""}</span></button>`;
    let body = "";
    if(lastTask && match(lastTask)) body += `<div style="margin:8px 0"><div class="muted"><strong>前回の業務</strong></div><div class="grid" style="margin-top:4px">${btn(lastTask, "前回")}</div></div>`;
    const vm = visitMatched.filter(match);
    if(vm.length) body += `<div style="margin:8px 0"><div class="muted"><strong>この訪問の手続きに紐づく業務</strong></div><div class="grid" style="margin-top:4px">${vm.map(t=>btn(t,"対象")).join("")}</div></div>`;
    const pm = purposeMatched.filter(match);
    if(pm.length) body += `<div style="margin:8px 0"><div class="muted"><strong>受付用件（${esc(purposes.join("・")||"指定なし")}）に合う${esc(deptName(o.dept_id))}の業務（${pm.length}件）</strong></div><div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:6px;margin-top:4px">${pm.map(t=>btn(t,"用件")).join("")}</div></div>`;
    const showRest = showAll || kw.length > 0;
    if(showRest){
      const dr = deptRest.filter(match);
      if(dr.length) body += `<div style="margin:8px 0"><div class="muted"><strong>${esc(deptName(o.dept_id))}のその他の業務（${dr.length}件）</strong></div><div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:6px;margin-top:4px">${dr.map(t=>btn(t)).join("")}</div></div>`;
    }
    if(hasNarrow && !kw && deptRest.length > 0){
      body += `<div style="margin-top:12px"><button type="button" class="btn-sub" id="task-toggle-all">${showAll?"用件に合う候補だけに戻す":`該当がなければこの課の全体（残り ${deptRest.length}件）を表示`}</button></div>`;
    }
    if(!body) body = `<p class="muted">条件に合う業務がありません（「未設定」で開始できます）</p>`;
    return body;
  };
  ov.innerHTML = `<div class="card" style="max-width:720px;margin:30px auto;background:#fff;padding:20px;max-height:85vh;overflow:auto">
    <h3 style="margin-top:0">${mode==="switch"?"業務を切り替える":(mode==="preselect"||mode==="add_active")?"全体から業務を選んで追加":"行う業務を選ぶ（任意）"}</h3>
    <p><strong>${o.number || v?.number || ""} 番</strong>「${esc(o.procedure_name)}」${purposes.length?` <span class="muted">（受付用件: ${esc(purposes.join("・"))}）</span>`:""}${o.current_segment?` <span class="badge">現在: ${esc(o.current_segment.task_name)}</span>`:""}</p>
    <div class="row" style="margin:8px 0;justify-content:space-between">
      <input type="search" id="task-search" placeholder="業務名・区分で絞り込む（全体から検索）..." style="flex:1;min-width:200px">
      <button type="button" class="btn-main" data-picktask="">${mode==="switch"?"未設定にする":"未設定で始める"}</button>
      <button type="button" class="btn-text" id="task-cancel">キャンセル</button>
    </div>
    <div id="task-picker-list">${renderList("")}</div>
  </div>`;
  document.body.appendChild(ov);
  const bindPicks = () => {
    ov.querySelectorAll("[data-picktask]").forEach(b=>b.onclick=async()=>{
      const tid = b.dataset.picktask;
      ov.remove();
      if(mode === "switch") await act("/api/order/task", {order_id: o.id, task_id: tid}, "業務を切り替えました");
      else if(mode === "preselect"){
        if(tid){
          const cur = ui.preTasks[o.id] || [];
          if(!cur.includes(tid)){ ui.preTasks[o.id] = [...cur, tid]; savePreTasks(); }
        }
        renderWindow();
      }
      else if(mode === "add_active"){
        if(tid) await act("/api/order/task/add", {order_id: o.id, task_id: tid}, "業務リストに追加しました");
      }
      else await act("/api/order/start", {order_id: o.id, task_id: tid});
    });
    const tog = $("#task-toggle-all", ov);
    if(tog) tog.onclick = () => {
      showAll = !showAll;
      $("#task-picker-list", ov).innerHTML = renderList($("#task-search", ov).value);
      bindPicks();
    };
  };
  bindPicks();
  $("#task-cancel", ov).onclick = () => ov.remove();
  ov.onclick = e => { if(e.target === ov) ov.remove(); };
  $("#task-search", ov).oninput = e => {
    $("#task-picker-list", ov).innerHTML = renderList(e.target.value);
    bindPicks();
  };
}
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
function elapsedMin(iso){ if(!iso) return null; const t = new Date(iso).getTime(); if(Number.isNaN(t)) return null; return Math.max(0, Math.round((Date.now()-t)/60000)); }
function statusElapsedMin(o){ if(!o) return null; const iso = (o.status==="待機中" || o.status==="不在保留") ? (o.wait_since || o.created_at) : (o.status_since || o.wait_since || o.created_at); return elapsedMin(iso); }
function waitBadge(o){
  if(!o || ["対応済み","途中終了","処理キャンセル"].includes(o.status)) return "";
  const m = statusElapsedMin(o);
  if(m === null) return "";
  const lbl = o.status==="呼び出し中" ? "呼出" : o.status==="対応中" ? "対応" : o.status==="裏作業中" ? "バックオフィス" : "待ち";
  const cls = m >= 60 ? "wait-badge wait-danger" : (m >= 30 ? "wait-badge wait-warn" : "wait-badge");
  const prefix = m >= 60 ? "長時間 " : (m >= 30 ? "注意 " : "");
  const mStr = m === 0 ? "1分未満" : `${m}分`;
  return `<span class="${cls}">${prefix}${lbl} ${mStr}</span>`;
}
function closeBannerHtml(cs){
  if(!cs) return "";
  const nums = (cs.interrupted_numbers || []).map(n => `${n}番`).join("・");
  const intText = cs.interrupted_count > 0 ? `途中終了 ${cs.interrupted_count}件（${esc(nums)}）` : "途中終了 0件";
  return `<div class="notice notice-info"><strong>本日は閉庁締め済みです</strong>（${esc(cs.at || "")} 実行／完了 ${cs.done_count || 0}件・${intText}）</div>`;
}
function prevDayBannerHtml(list, dept, counter){
  const items = (list || []).filter(x => (!dept || x.dept_id === dept) && (!counter || x.counter_type === counter));
  if(!items.length) return "";
  return items.map(x => {
    const parts = Object.entries(x.counts_by_status || {}).map(([st, cnt]) => `${word(st)}のまま ${cnt}件`).join(" ／ ");
    const maxW = x.max_wait_min > 0 ? `・最長 ${Math.round(x.max_wait_min)}分待ち` : "";
    return `<div class="notice notice-error"><strong>前日（${esc(x.last_date)}）の未完了のお知らせ（${esc(deptName(x.dept_id))}・${esc(x.counter_type)}）:</strong> 手続きを終えずに終わった方が <strong>${x.visitors}人（${x.orders}件）</strong> います（${esc(parts)}${maxW}）。</div>`;
  }).join("");
}
function waitCardClass(list){
  const maxM = Math.max(0, ...(list||[]).map(o=>statusElapsedMin(o)||0));
  return maxM >= 60 ? "card-wait-danger" : (maxM >= 30 ? "card-wait-warn" : "");
}
function waitMin(o){ const m = elapsedMin(o?.wait_since || o?.created_at); return m===null ? "" : `待ち ${m} 分`; }
function toast(msg){ const t=$("#toast"); t.textContent=msg; t.hidden=false; setTimeout(()=>t.hidden=true, 3500); }

async function api(path, body){
  const opt = body ? {method:"POST", headers:{"Content-Type":"application/json","X-Admin-Token":ui.token}, body: JSON.stringify(body)} : {};
  const r = await fetch(path, opt);
  const d = await r.json().catch(()=>({}));
  if(r.status === 403 && ui.token){
    ui.token = "";
    sessionStorage.removeItem("fd_admin");
    if(role && role.kind === "admin") renderAdmin();
  }
  if(!r.ok) throw new Error(d.error || "処理できませんでした");
  return d;
}
async function act(path, body, okMsg){
  try { const d = await api(path, body); if(okMsg) toast(okMsg); await refresh(); return d; }
  catch(e){ toast(e.message); }
}
async function refresh(){
  try {
    state = await api("/api/state");
    if(!masters) masters = await api("/api/masters");
    if(document.activeElement && (document.activeElement.id === "sel-search" || document.activeElement.dataset?.pretask)) return;
    render();
  } catch(e){ main.innerHTML = `<div class="notice notice-error">つながりません。復旧するまで番号札で対応してください</div>`; }
}

function setRole(r){ role = r; if(!r || r.kind==="admin"){ ui.token=""; sessionStorage.removeItem("fd_admin"); } localStorage.setItem("fd_role", JSON.stringify(r)); render(); }
$("#role-change").onclick = () => setRole(null);

function render(){
  const label = $("#role-label");
  const rcBtn = $("#role-change");
  if(!role){ label.textContent=""; if(rcBtn){ rcBtn.hidden = true; rcBtn.classList.remove("role-change-subtle"); } return renderRoleSelect(); }
  if(rcBtn){ rcBtn.hidden = false; rcBtn.classList.toggle("role-change-subtle", role.kind === "display"); }
  const names = {reception:"受付タブレット", selection:"総合窓口（選定）", display:"市民用ディスプレイ", dashboard:"ダッシュボード", admin:"管理画面", window:`窓口（${deptName(role.dept)}）`};
  label.textContent = names[role.kind] || "";
  if(!state) return;
  ({reception: renderReception, selection: renderSelection, display: renderDisplay, dashboard: renderDashboardPage, admin: renderAdmin, window: renderWindow}[role.kind] || renderRoleSelect)();
}

function renderRoleSelect(){
  const orderCounts = {};
  for(const v of (state?.visits || [])){
    if(v.status === "取り消し") continue;
    for(const o of (v.orders || [])){
      if(!["対応済み","処理キャンセル","途中終了"].includes(o.status)){
        orderCounts[o.dept_id] = (orderCounts[o.dept_id] || 0) + 1;
      }
    }
  }
  main.innerHTML = `<h2>端末の役割を選んでください</h2>
  <div class="grid">
    <button class="purpose-btn" data-r="reception">受付タブレット</button>
    <button class="purpose-btn" data-r="display">市民用ディスプレイ</button>
    <button class="purpose-btn" data-r="dashboard">ダッシュボード</button>
    <button class="purpose-btn" data-r="admin">管理画面</button>
  </div>
  <h3>各課の窓口</h3>
  <div class="grid">${(masters?.departments||[]).map(d=>{
    const cnt = orderCounts[d.id] || 0;
    return `<button class="purpose-btn ${cnt?"has-orders":""}" data-dept="${esc(d.id)}">${esc(d.name)}の窓口${cnt?`<span class="order-count-badge">${cnt}件</span>`:""}</button>`;
  }).join("")}</div>`;
  main.querySelectorAll("[data-r]").forEach(b=>b.onclick=()=>setRole({kind:b.dataset.r}));
  main.querySelectorAll("[data-dept]").forEach(b=>b.onclick=()=>setRole({kind:"window", dept:b.dataset.dept}));
}

const PURPOSES = ["転入（市外から引っ越し）","転出（市外へ引っ越し）","転居（市内での引っ越し）","赤ちゃんが生まれた","結婚","離婚","おくやみ","証明書がほしい","保険のこと","税金のこと","その他・分からない"];
let chosen = new Set(), issuedInfo = null;
function renderReception(){
  const isOoh = state && state.is_business_hours_now === false;
  const bh = state?.business_hours || {start: "08:30", end: "17:15"};
  const oohBanner = isOoh ? `<div class="notice notice-error"><strong>現在は時間外です（営業時間 ${esc(bh.start)}〜${esc(bh.end)}）。</strong>受付後、職員が確認のうえ時間外特別対応としてご案内します。</div>` : "";
  if(issuedInfo){
    main.innerHTML = `<h2>受付が終わりました</h2><div class="big-number">${issuedInfo.number} 番</div>
    ${isOoh ? `<div class="notice notice-error" style="max-width:820px;margin:10px auto">現在は時間外のため、窓口職員が確認のうえご案内します。しばらくお待ちください。</div>` : ""}
    <div class="big-guidance">${esc(issuedInfo.guidance || "市民課（総合窓口）へお越しください").replace(/へお越しください/g, '<span class="nowrap">へお越しください</span>').replace(/\n/g, "<br>")}</div>`;
    return;
  }
  const purposeList = (masters?.reception_purposes?.length ? masters.reception_purposes.map(p=>p.label) : PURPOSES);
  main.innerHTML = `<h2>どのようなご用件ですか</h2>
  <p>当てはまるものをすべて選んでください</p>
  ${oohBanner}
  ${ui.proxy ? `<div class="notice notice-info">職員の代行入力中です</div>` : ""}
  <div class="grid purpose-grid">${purposeList.map(p=>`<button class="purpose-btn ${chosen.has(p)?"selected":""}" data-p="${esc(p)}">${formatPurposeLabel(p)}</button>`).join("")}</div>
  <div class="row" style="margin-top:16px">
    <button class="btn-main" id="issue" style="font-size:20px;padding:12px 32px" ${chosen.size===0?"disabled":""}>受付番号を出す</button>
    <span class="muted" style="font-weight:bold">（${chosen.size}件選択中）</span>
    <button class="btn-text" id="proxy">${ui.proxy ? "代行入力をやめる" : "職員用（代行入力）"}</button>
  </div>`;
  main.querySelectorAll("[data-p]").forEach(b=>b.onclick=()=>{ chosen.has(b.dataset.p)?chosen.delete(b.dataset.p):chosen.add(b.dataset.p); renderReception(); });
  $("#proxy").onclick = ()=>{ ui.proxy=!ui.proxy; renderReception(); };
  $("#issue").onclick = async (ev)=>{
    if(chosen.size===0){ toast("ご用件を1つ以上選んでください"); return; }
    ev.target.disabled = true; ev.target.textContent = "番号を出しています";
    try {
      const d = await api("/api/visit", {purposes:[...chosen], proxy:ui.proxy});
      issuedInfo = d; chosen = new Set(); ui.proxy = false; renderReception();
      setTimeout(()=>{ issuedInfo=null; refresh(); }, 6000);
    } catch(e){ toast(e.message); renderReception(); }
  };
}

const PURPOSE_EVENT_MAP = {
  "転入（市外から引っ越し）": ["EV01"],
  "転出（市外へ引っ越し）": ["EV03"],
  "転居（市内での引っ越し）": ["EV02"],
  "引っ越し（転入・転出・転居）": ["EV01","EV02","EV03"],
  "赤ちゃんが生まれた": ["EV06"],
  "結婚": ["EV04"],
  "離婚": ["EV05"],
  "おくやみ": ["EV07","EV08"]
};
function targetEventsOf(purposes){
  const s = new Set();
  for(const p of (purposes||[])){ for(const id of (PURPOSE_EVENT_MAP[p]||[])) s.add(id); }
  return s;
}
function isTargetProc(p, evId, targetEvs, purposes){
  if(targetEvs.has(evId)) return true;
  if(purposes.includes("証明書がほしい") && (p.name.includes("証明") || p.counter_type==="証明書の案内窓口")) return true;
  if((purposes.includes("保険のこと") || purposes.includes("保険・年金のこと")) && p.category==="国保") return true;
  if(purposes.includes("税金のこと") && p.category==="税") return true;
  return false;
}
function selOrderOf(v){ return v.orders.find(o=>o.procedure_id==="SEL"); }
function renderSelection(targetEl=main, showHeading=true){
  const visits = state.visits.filter(v=>{ const s=selOrderOf(v); return s && ["待機中","呼び出し中","対応中"].includes(s.status) && v.status!=="取り消し"; });
  const active = visits.find(v=>["呼び出し中","対応中"].includes(selOrderOf(v).status));
  const waiting = visits.filter(v=>selOrderOf(v).status==="待機中");
  let html = showHeading ? `<div class="row" style="justify-content:space-between;align-items:center"><h2>総合窓口（選定）</h2>${role?.backDept?`<button class="btn-sub" id="back-to-window">${esc(deptName(role.backDept))}の窓口へ戻る</button>`:""}</div>` : "";
  if(showHeading) html += closeBannerHtml(state?.close_summary) + prevDayBannerHtml(state?.prev_day_summary, role?.dept || "市民課", "総合窓口");
  const holds = state.visits.filter(v=>v.status!=="取り消し").flatMap(v=>v.orders.map(o=>({...o, number:v.number}))).filter(o=>o.status==="保留");
  if(holds.length) html += `<div class="notice notice-error">前提の確認待ちが ${holds.length}件あります: ` + holds.map(o=>`${o.number} 番「${esc(o.procedure_name)}」${o.prereq_reason?`（${esc(o.prereq_reason)}）`:""} <button class="btn-sub" data-hold-go="${o.id}">続ける</button> <button class="btn-sub" data-hold-cancel="${o.id}">取り消す</button>`).join(" ／ ") + `</div>`;
  let curEv = null, evIds = [], baseMap = new Set(), targetEvs = new Set(), preMap = {};
  const procById = id => masters.procedures.find(p=>p.id===id);
  const buildProcList = () => {
    if(!curEv) return "";
    const q = ui.selQuery.trim().toLowerCase();
    const groups = {};
    for(const id of evIds){
      const p = procById(id); if(!p) continue;
      const cat = p.category || "その他";
      if(ui.selCat !== "すべて" && cat !== ui.selCat) continue;
      if(q && !(`${p.name} ${deptName(p.dept_id)} ${cat}`.toLowerCase().includes(q))) continue;
      (groups[cat] = groups[cat] || []).push(p);
    }
    const entries = Object.entries(groups);
    if(!entries.length) return `<p class="muted">条件に合う手続きがありません</p>`;
    return entries.map(([cat, procs])=>{
      const sorted = procs.slice().sort((a,b)=> (isTargetProc(b, curEv.id, targetEvs, active.purposes)?1:0) - (isTargetProc(a, curEv.id, targetEvs, active.purposes)?1:0));
      return `<div class="cat-group"><div class="cat-title">${esc(catLabel(cat))}（${sorted.length}件）</div><div class="proc-grid">${
      sorted.map(p=>{
        const isBase = baseMap.has(`${curEv.id}|${p.id}`);
        const tgt = isTargetProc(p, curEv.id, targetEvs, active.purposes);
        const presHtml = (preMap[p.id]||[]).map(pr=>{
          const cls = pr.type === "必須" ? "prereq-chip prereq-must" : "prereq-chip prereq-opt";
          return `<div class="${cls}">${pr.type==="必須"?"必須前提":"先に推奨"}: ${esc(procById(pr.prereq_procedure_id)?.name||pr.prereq_procedure_id)}${pr.note?"（"+esc(pr.note)+"）":""}</div>`;
        }).join("");
        const isSusp = (state?.suspended_counters || []).includes(`${p.dept_id}|${p.counter_type}`);
        return `<label class="proc-item ${tgt?"target-proc":""}" style="font-weight:normal;border:1px solid #e5e5e5"><input type="checkbox" data-proc="${p.id}" ${ui.selChecked.has(p.id)?"checked":""} style="min-height:auto"> <strong>${esc(p.name)}</strong>${isBase?`<span class="base-badge">基本</span>`:""}${isSusp?` <span class="text-danger">⚠ 全席休止中</span>`:""}<div class="muted">${esc(deptName(p.dept_id))}／${counterBadge(p.counter_type)}</div>${presHtml}</label>`;
      }).join("")
    }</div></div>`;
    }).join("");
  };
  const buildSummary = () => {
    const items = [...ui.selChecked].map(id=>procById(id)).filter(Boolean);
    return items.length ? `<div class="selected-summary"><strong>選択中（${items.length}件）:</strong> ${items.map(p=>`<button type="button" class="sel-chip" data-uncheck="${p.id}">${esc(p.name)}（${esc(deptName(p.dept_id))}） ×</button>`).join("")}</div>` : "";
  };
  if(active){
    const v = active, s = selOrderOf(v);
    targetEvs = targetEventsOf(v.purposes);
    const byEvent = {};
    for(const c of masters.conditions){
      (byEvent[c.event_id] = byEvent[c.event_id] || new Set()).add(c.procedure_id);
      if(c.is_base) baseMap.add(`${c.event_id}|${c.procedure_id}`);
    }
    const availEvents = masters.life_events.filter(ev => (byEvent[ev.id]?.size || 0) > 0);
    if(ui.selVisitId !== v.id){
      ui.selVisitId = v.id;
      ui.selChecked = new Set();
      ui.selCat = "すべて";
      ui.selQuery = "";
      ui.selTab = (availEvents.find(ev=>targetEvs.has(ev.id)) || availEvents[0])?.id || null;
    } else if(!availEvents.some(ev=>ev.id===ui.selTab)){
      ui.selTab = availEvents[0]?.id || null;
    }
    html += `<div class="card ${waitCardClass([s])}"><strong>${v.number} 番</strong> ${badge(s.status)} ${waitBadge(s)} <span class="muted">目的: ${v.purposes.map(esc).join("、")}${v.proxy?"（代行入力）":""}</span>
    <div class="row" style="margin-top:8px">
    ${s.status==="呼び出し中" ? `<button class="btn-main" data-start="${s.id}">開始</button>` : ""}
    ${s.status==="対応中" ? `<span>選定中です。ライフイベントタブ・分野・検索から手続きを選んでください</span>` : ""}
    <button class="btn-sub" data-cancelvisit="${v.id}">訪問を取り消す</button></div></div>`;
    if(s.status==="対応中"){
      for(const pr of masters.prerequisites){ (preMap[pr.procedure_id]=preMap[pr.procedure_id]||[]).push(pr); }
      html += `<h3>手続きを選ぶ</h3><div class="tabs">` + availEvents.map(ev=>{
        const isT = targetEvs.has(ev.id), isA = ev.id === ui.selTab;
        return `<button class="tab-btn ${isA?"active":""} ${isT?"target":""}" data-seltab="${ev.id}">${esc(ev.name)}${isT?" ★対象":""}</button>`;
      }).join("") + `</div>`;
      curEv = availEvents.find(ev=>ev.id===ui.selTab);
      if(curEv){
        evIds = [...(byEvent[curEv.id]||[])];
        const cats = [...new Set(evIds.map(id=>procById(id)?.category || "その他")), "すべて"];
        if(!cats.includes(ui.selCat)) ui.selCat = "すべて";
        html += `<div class="card"><div class="filter-bar">
          <input type="search" id="sel-search" placeholder="手続き名・課名・分野で絞り込む..." value="${esc(ui.selQuery)}">
          <div class="cat-pills">${cats.map(c=>`<button type="button" class="pill-btn ${ui.selCat===c?"active":""}" data-cat="${esc(c)}">${esc(c==="すべて"?c:catLabel(c))}</button>`).join("")}</div>
        </div><div id="proc-list-wrap">${buildProcList()}</div></div>`;
      }
      html += `<div class="sticky-issue-bar"><div id="sel-summary-wrap">${buildSummary()}</div>
      <div class="row"><button class="btn-main" id="issue-orders" ${ui.selChecked.size===0?"disabled":""}>各課へ依頼を出す（${ui.selChecked.size}件選択中）</button><button class="btn-sub" id="print-sheet">チェックシートを表示・印刷</button></div></div>`;
    }
  } else {
    ui.selVisitId = null;
    html += `<div class="notice notice-info">いま選定中の人はいません</div>`;
  }
  const waitingHtml = `<h3>待っている人</h3>` + (waiting.length ? waiting.map(v=>{ const so = selOrderOf(v); return `<div class="card ${waitCardClass([so])}"><strong>${v.number} 番</strong> ${badge("待機中")} ${waitBadge(so)} <span class="muted">${v.purposes.map(esc).join("、")}</span> <button class="btn-sub" data-cancelvisit="${v.id}">訪問を取り消す</button></div>`; }).join("") : (holds.length > 0 ? `<p class="muted">通常の待機者はいません（上の「前提の確認待ち」をご確認ください）</p>` : `<p>いま待っている人はいません</p>`));
  const inProgress = state.visits.filter(v => v.status === "進行中" && selOrderOf(v)?.status === "対応済み");
  const inProgressHtml = `<h3>各課へ依頼済みの訪問（進行中・操作）</h3>` + (inProgress.length ? inProgress.map(v => {
    const remCnt = v.orders.filter(o => !["対応済み","処理キャンセル"].includes(o.status)).length;
    return `<div class="card" style="padding:10px 14px"><div class="row" style="justify-content:space-between">
      <span><strong>${v.number} 番</strong> <span class="muted">${v.purposes.map(esc).join("、")}</span> <span class="badge">未完了 ${remCnt}件</span></span>
      <span class="row"><button class="btn-sub" data-printvisit="${v.id}" style="min-height:36px;padding:4px 12px">チェックシート印刷</button><button class="btn-sub" data-cancelvisit="${v.id}" style="min-height:36px;padding:4px 12px">以降の手続きをすべて取消</button></span>
    </div></div>`;
  }).join("") : `<p>進行中の訪問はありません</p>`);
  const allOpenOrders = state.visits.filter(v=>v.status!=="取り消し").flatMap(v=>v.orders.map(o=>({...o, number:v.number}))).filter(o=>!["対応済み","処理キャンセル"].includes(o.status));
  const statusTableHtml = renderStatusTable(allOpenOrders, role?.dept || "市民課", "状態一覧（全課）", true);
  if(active && selOrderOf(active)?.status === "対応中"){
    html += `<details class="card" style="margin-top:14px"><summary style="cursor:pointer;font-weight:bold">待機者・依頼済み・全課状態一覧を表示（待機 ${waiting.length}人 / 進行中 ${inProgress.length}件${holds.length ? ` / 確認待ち ${holds.length}件` : ""}）</summary>${waitingHtml}${inProgressHtml}${statusTableHtml}</details>`;
  } else {
    html += waitingHtml + inProgressHtml + statusTableHtml;
  }
  targetEl.innerHTML = html;
  const syncSelectionUI = () => {
    const sw = $("#sel-summary-wrap", targetEl); if(sw) sw.innerHTML = buildSummary();
    const ioBtn = $("#issue-orders", targetEl);
    if(ioBtn){ ioBtn.textContent = `各課へ依頼を出す（${ui.selChecked.size}件選択中）`; ioBtn.disabled = (ui.selChecked.size === 0); }
    targetEl.querySelectorAll("[data-uncheck]").forEach(b=>b.onclick=()=>{
      ui.selChecked.delete(b.dataset.uncheck);
      const cb = targetEl.querySelector(`[data-proc="${CSS.escape(b.dataset.uncheck)}"]`);
      if(cb) cb.checked = false;
      syncSelectionUI();
    });
  };
  const bindProcBoxes = () => {
    targetEl.querySelectorAll("[data-proc]").forEach(c=>c.onchange=()=>{
      c.checked?ui.selChecked.add(c.dataset.proc):ui.selChecked.delete(c.dataset.proc);
      syncSelectionUI();
    });
  };
  bindProcBoxes();
  syncSelectionUI();
  const backWin = $("#back-to-window", targetEl);
  if(backWin) backWin.onclick = ()=>setRole({kind:"window", dept: role.backDept});
  bindManualFix(targetEl);
  targetEl.querySelectorAll("[data-hold-go]").forEach(b=>b.onclick=()=>act("/api/order/hold",{order_id:+b.dataset.holdGo, decision:"続ける"}));
  targetEl.querySelectorAll("[data-hold-cancel]").forEach(b=>b.onclick=()=>{ if(confirm("本当に取り消しますか")) act("/api/order/hold",{order_id:+b.dataset.holdCancel, decision:"取り消す"},"取り消しました"); });
  targetEl.querySelectorAll("[data-start]").forEach(b=>b.onclick=()=>act("/api/order/start",{order_id:+b.dataset.start}));
  targetEl.querySelectorAll("[data-cancelvisit]").forEach(b=>b.onclick=()=>{ if(confirm("未完了の以降の手続きをすべて取り消しますか？（すでに終わった手続きは有効として残ります）")) act("/api/visit/cancel",{visit_id:+b.dataset.cancelvisit},"取り消しました"); });
  targetEl.querySelectorAll("[data-seltab]").forEach(b=>b.onclick=()=>{ ui.selTab=b.dataset.seltab; ui.selCat="すべて"; ui.selQuery=""; renderSelection(targetEl, showHeading); });
  targetEl.querySelectorAll("[data-cat]").forEach(b=>b.onclick=()=>{ ui.selCat=b.dataset.cat; renderSelection(targetEl, showHeading); });
  const searchEl = $("#sel-search", targetEl);
  if(searchEl) searchEl.oninput = e => {
    ui.selQuery = e.target.value;
    const wrap = $("#proc-list-wrap", targetEl);
    if(wrap){ wrap.innerHTML = buildProcList(); bindProcBoxes(); }
  };
  const io = $("#issue-orders", targetEl);
  if(io) io.onclick = async ()=>{ if(ui.selChecked.size===0){ toast("手続きを1つ以上選んでください"); return; }
    await act("/api/selection/issue",{visit_id: active.id, procedure_ids:[...ui.selChecked]},"依頼を出しました"); ui.selChecked = new Set(); };
  const ps = $("#print-sheet", targetEl);
  if(ps) ps.onclick = ()=>{ if(ui.selChecked.size===0){ toast("印刷する手続きを1つ以上選んでください"); return; }
    openCheckSheet(active.number, active.purposes, [...ui.selChecked]); };
  targetEl.querySelectorAll("[data-printvisit]").forEach(b=>b.onclick=()=>{
    const v = state.visits.find(x=>x.id===+b.dataset.printvisit);
    if(!v) return;
    const pids = v.orders.filter(o=>o.procedure_id!=="SEL" && o.procedure_id!=="DIRECT" && o.status!=="処理キャンセル").map(o=>o.procedure_id);
    if(!pids.length){ toast("印刷できる手続きがありません"); return; }
    openCheckSheet(v.number, v.purposes, pids);
  });
}

function openCheckSheet(visitNumber, purposes, procIds){
  const existing = $("#sheet-overlay");
  if(existing) existing.remove();
  const procs = procIds.map(id=>masters.procedures.find(p=>p.id===id)).filter(Boolean);
  const grouped = {};
  for(const p of procs){
    const k = `${deptName(p.dept_id)}（${p.counter_type}）`;
    (grouped[k] = grouped[k] || []).push(p);
  }
  const now = new Date();
  const dtStr = `${now.getFullYear()}年${now.getMonth()+1}月${now.getDate()}日 ${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}`;
  const preNotes = p => (masters.prerequisites||[]).filter(pr=>pr.procedure_id===p.id && pr.type!=="なし").map(pr=>{
    const pre = masters.procedures.find(x=>x.id===pr.prereq_procedure_id);
    return `${pr.type}: ${pre?pre.name:pr.prereq_procedure_id}${pr.note?"（"+pr.note+"）":""}`;
  }).join("／") || "―";
  const rowsHtml = Object.entries(grouped).map(([k, list])=>`
    <tr class="dept-head"><td colspan="5">${esc(k)}</td></tr>
    ${list.map(p=>`<tr>
      <td class="chk"><span class="box"></span></td>
      <td><strong>${esc(p.name)}</strong></td>
      <td>${esc(preNotes(p))}</td>
      <td>${esc(deptName(p.dept_id))}／${esc(p.counter_type)}</td>
      <td class="chk"><span class="box"></span></td>
    </tr>`).join("")}`).join("");
  const overlay = document.createElement("div");
  overlay.className = "sheet-overlay";
  overlay.id = "sheet-overlay";
  overlay.innerHTML = `
    <div class="sheet-toolbar no-print">
      <button class="btn-main" id="do-sheet-print">印刷する</button>
      <button class="btn-sub" id="close-sheet">閉じる</button>
    </div>
    <div id="sheet" class="sheet">
      <h1>手続きチェックシート（受付番号: ${esc(visitNumber)} 番）</h1>
      <div class="sheet-meta">ご用件: ${esc((purposes||[]).join("・") || "―")} ／ 印刷日時: ${esc(dtStr)}</div>
      <table>
        <thead><tr><th class="chk">確認</th><th>手続き</th><th>前提・補足</th><th>担当課・窓口</th><th class="chk">受付済み</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="sheet-foot">各窓口では受付番号（${esc(visitNumber)} 番）でお呼びします。分からないことは総合窓口または各課窓口でお尋ねください。</div>
    </div>`;
  document.body.appendChild(overlay);
  $("#do-sheet-print", overlay).onclick = ()=>window.print();
  $("#close-sheet", overlay).onclick = ()=>overlay.remove();
}

function renderWindow(){
  const dept = role.dept;
  const allCounters = sortCounters(Object.keys(state.seats).filter(k=>k.startsWith(dept+"|")).map(k=>k.split("|")[1]));
  const counters = allCounters.filter(c=>{
    const cs = masters?.counter_settings?.find(x=>x.dept_id===dept && x.counter_type===c);
    return cs ? !!cs.enabled : true;
  });
  if(counters.length === 0){
    main.innerHTML = `<h2>${esc(deptName(dept))}</h2><div class="notice notice-error">この課で現在受付中の窓口はありません（管理画面「窓口の受付設定」で確認してください）。</div>`;
    return;
  }
  if(!ui.winCounter || !counters.includes(ui.winCounter)) ui.winCounter = counters[0];
  const orders = state.visits.filter(v=>v.status!=="取り消し").flatMap(v=>v.orders.map(o=>({...o, number:v.number, purposes:v.purposes})));
  const mine = orders.filter(o=>o.dept_id===dept && o.counter_type===ui.winCounter);
  const isOohTop = (state && state.is_business_hours_now === false) || (state.out_of_hours_keys || []).includes(`${dept}|${ui.winCounter}`);
  const bhTop = state?.business_hours || {start: "08:30", end: "17:15"};
  const oohTopBanner = isOohTop ? `<div class="notice notice-error"><strong>現在は時間外（または受付停止中）です（営業時間 ${esc(bhTop.start)}〜${esc(bhTop.end)}）。</strong>新規の自動呼び出しは行われません（時間外特別対応で対応できます）。</div>` : "";
  let html = `<h2>${esc(deptName(dept))}（${esc(ui.winCounter)}）</h2>
  <div class="row">${counters.map(c=>`<button class="btn-${c===ui.winCounter?"main":"sub"} ${counterTabClass(dept, c, orders)}" data-counter="${esc(c)}">${esc(c)}</button>`).join("")}</div>
  <p class="legend">状態の印: <span class="nowrap">○ 待機中</span> <span class="nowrap">▶ 呼び出し中</span> <span class="nowrap">● 対応中</span> <span class="nowrap">■ バックオフィス中</span> <span class="nowrap">▲ 前提の確認待ち</span> <span class="nowrap">△ 呼び出し不在</span> <span class="nowrap">✓ 対応済み</span> <span class="nowrap">× 取り消し</span></p>${closeBannerHtml(state?.close_summary)}${prevDayBannerHtml(state?.prev_day_summary, dept, ui.winCounter)}${oohTopBanner}`;
  const allDeptSeats = (state.seats[`${dept}|${ui.winCounter}`] || []).map(s => ({ct: ui.winCounter, ...s}));
  if(allDeptSeats.length === 1){
    const s = allDeptSeats[0];
    const busy = orders.find(o=>o.dept_id===dept && o.counter_type===s.ct && o.seat_no===s.seat_no && ["呼び出し中","対応中","裏作業中"].includes(o.status));
    const stHtml = s.suspended ? `<span class="badge st-保留">休止中</span>` : busy ? `${badge(busy.status)} <strong>${busy.number} 番</strong> ${waitBadge(busy)}` : `<span class="badge st-対応済み">空き</span>`;
    html += `<div class="card ${seatCardClass(s, busy)}" style="padding:8px 14px;margin:8px 0"><div class="row" style="justify-content:space-between">
      <span>${counterBadge(s.ct)}（${s.seat_no} 番窓口・1席） ${stHtml}</span>
      <span>${s.suspended ? `<button class="btn-sub" data-resume="${s.seat_no}" data-ct="${esc(s.ct)}" style="min-height:36px;padding:4px 12px">席を再開する</button>` : `<button class="btn-sub" data-suspend="${s.seat_no}" data-ct="${esc(s.ct)}" style="min-height:36px;padding:4px 12px">席を休止する</button>`}</span>
    </div></div>`;
  } else {
    html += `<h3>席の状態（${esc(ui.winCounter)}・${allDeptSeats.length}席）</h3><div class="row">` + (allDeptSeats.length ? allDeptSeats.map(s=>{
      const busy = orders.find(o=>o.dept_id===dept && o.counter_type===s.ct && o.seat_no===s.seat_no && ["呼び出し中","対応中","裏作業中"].includes(o.status));
      const stHtml = s.suspended
        ? `<span class="badge st-保留">休止中</span>`
        : busy
          ? `${badge(busy.status)} <strong>${busy.number} 番</strong>（${esc(busy.procedure_name)}） ${waitBadge(busy)}`
          : `<span class="badge st-対応済み">空き</span>`;
      return `<div class="card ${seatCardClass(s, busy)}" style="min-width:220px;${!busy&&!s.suspended&&s.ct===ui.winCounter?"border-color:#2f6feb":""}">
        <div>${counterBadge(s.ct)}（${s.seat_no} 番窓口）</div>
        <div style="margin:6px 0">${stHtml}</div>
        <div class="row">${s.suspended
          ? `<button class="btn-sub" data-resume="${s.seat_no}" data-ct="${esc(s.ct)}">席を再開する</button>`
          : `<button class="btn-sub" data-suspend="${s.seat_no}" data-ct="${esc(s.ct)}">席を休止する</button>`}</div>
      </div>`;
    }).join("") : `<p class="muted">現在この時間帯に開いている席はありません</p>`) + `</div>`;
  }
  if(ui.winCounter === "総合窓口"){
    html += `<div id="win-sel-wrap"></div>`;
    main.innerHTML = html;
    main.querySelectorAll("[data-counter]").forEach(b=>b.onclick=()=>{ ui.winCounter=b.dataset.counter; renderWindow(); });
    main.querySelectorAll("[data-suspend]").forEach(b=>b.onclick=()=>act("/api/seat",{dept_id:dept, counter_type:b.dataset.ct||ui.winCounter, seat_no:+b.dataset.suspend, suspend:true}));
    main.querySelectorAll("[data-resume]").forEach(b=>b.onclick=()=>act("/api/seat",{dept_id:dept, counter_type:b.dataset.ct||ui.winCounter, seat_no:+b.dataset.resume, suspend:false}));
    renderSelection($("#win-sel-wrap"), false);
    return;
  }
  const holds = orders.filter(o=>o.dept_id===dept && o.status==="保留");
  if(holds.length) html += `<div class="notice notice-error">前提の確認待ちがあります: ` + holds.map(o=>`${o.number} 番「${esc(o.procedure_name)}」${o.prereq_reason?`（${esc(o.prereq_reason)}）`:""} <button class="btn-sub" data-hold-go="${o.id}">続ける</button> <button class="btn-sub" data-hold-cancel="${o.id}">取り消す</button>`).join(" ／ ") + `</div>`;
  const groupByVisit = (list) => {
    const map = new Map();
    for(const o of list){
      if(!map.has(o.visit_id)) map.set(o.visit_id, {visit_id:o.visit_id, number:o.number, orders:[]});
      map.get(o.visit_id).orders.push(o);
    }
    return [...map.values()];
  };
  const liveGroups = groupByVisit(mine.filter(o=>["呼び出し中","対応中","裏作業中"].includes(o.status)));
  const liveVisitIds = new Set(liveGroups.map(g=>g.visit_id));
  html += `<h3>呼ばれた人・対応中の人</h3>` + (liveGroups.length ? liveGroups.map(g=>{
    const follow = mine.filter(o=>o.visit_id===g.visit_id && ["待機中","不在保留"].includes(o.status));
    return `<div class="card ${waitCardClass(g.orders)}"><strong>${g.number} 番</strong>${g.orders.map(o=>`
      <div style="margin-top:6px">${badge(o.status)} ${esc(o.procedure_name)} ${o.seat_no?counterBadge(o.seat_no+" 番窓口"):""} ${waitBadge(o)}
      ${o.status==="対応中"?(()=>{ const tn = o.current_segment?.task_name || "未設定"; const tidNow = o.current_segment?.task_id || ""; const sm = o.current_segment?.started_at ? elapsedMin(o.current_segment.started_at) : null; const smStr = sm===null ? "" : (sm===0 ? "1分未満" : `${sm}分`); const pt = o.procedure_id==="DIRECT" ? (o.planned_tasks || []) : []; const doneSet = new Set(o.completed_task_ids || []); const wtMap = new Map((masters.work_tasks || []).map(t=>[t.id, t])); return `<div class="active-task-box ${tn==="未設定"?"is-unset":""}"><span class="task-label">現在の業務:</span><span>${esc(tn)}</span>${smStr?`<span class="task-elapsed">（${smStr}）</span>`:""}</div>${pt.length?`<div class="row" style="margin:4px 0 6px;align-items:center"><span class="muted">登録業務:</span>${pt.map(x=>{ const isCur = x.task_id===tidNow; const isDone = doneSet.has(x.task_id); if(isCur) return `<span class="badge st-対応中">● 実施中: ${esc(x.task_name)}</span>`; if(isDone) return `<span class="badge st-対応済み">✓ 済: ${esc(x.task_name)}</span>`; const wt = wtMap.get(x.task_id); if(!wt || wt.enabled===0) return `<span class="row" style="gap:2px"><span class="badge st-保留">（無効）${esc(x.task_name)}</span><button type="button" class="btn-text" data-rem-active="${o.id}|${esc(x.task_id)}" style="min-height:34px;padding:0 4px" title="リストから外す">×</button></span>`; return `<span class="row" style="gap:2px"><button type="button" class="btn-main" data-quick-task="${o.id}|${esc(x.task_id)}" style="min-height:34px;padding:2px 10px;font-size:14px">→ 切替: ${esc(x.task_name)}</button><button type="button" class="btn-text" data-rem-active="${o.id}|${esc(x.task_id)}" style="min-height:34px;padding:0 4px" title="リストから外す">×</button></span>`; }).join("")}<button type="button" class="btn-sub" data-add-active="${o.id}" style="min-height:34px;padding:2px 10px;font-size:13px">＋ 業務を追加</button></div>`:""}`; })():""}
      ${o.status==="呼び出し中" && o.procedure_id==="DIRECT"?buildInlineTaskSelector(o):""}
      <div class="row" style="margin-top:6px">
      ${o.status==="呼び出し中"?(o.procedure_id==="DIRECT" ? (()=>{ const cnt = (ui.preTasks[o.id]||[]).length; return cnt > 0 ? `<button class="btn-main" data-start="${o.id}">${o.is_resumed?"再度開始":"開始"}（${cnt}件の業務）</button>` : `<button class="btn-main" disabled>${o.is_resumed?"再度開始":"開始"}（業務をリストに追加してください）</button><button class="btn-sub" data-start-unset="${o.id}">業務未設定で開始</button>`; })() : `<button class="btn-main" data-start-single="${o.id}">${o.is_resumed?"再度開始":"開始"}</button>`)+`<button class="btn-warn" data-absent="${o.id}">不在にする</button><button class="btn-danger-sub" data-cancel="${o.id}">この手続きを取り消す</button>`:""}
      ${o.status==="対応中"?(()=>{ const tidNow = o.current_segment?.task_id || ""; const doneSet = new Set(o.completed_task_ids || []); const rem = o.procedure_id==="DIRECT" ? (o.planned_tasks || []).filter(x => x.task_id !== tidNow && !doneSet.has(x.task_id)) : []; return (rem.length === 0 ? `<button class="btn-end" data-end="${o.id}">終了</button>` : `<button class="btn-end" disabled title="未実施の登録業務があります">終了（残り ${rem.length}件の業務あり）</button>`) + (o.procedure_id==="DIRECT"?`<button class="btn-sub" data-switch-task="${o.id}">業務を切り替える</button>`:"") + `<button class="btn-backoffice" data-back="${o.id}">バックオフィスへ</button>`; })():""}
      ${o.status==="裏作業中"?`<button class="btn-ok" data-back-end="${o.id}">窓口へ戻る</button>`:""}
      </div></div>`).join("")}
      ${follow.length?`<div class="muted" style="font-size:13px;margin-top:8px">同じ窓口の次の手続き（${follow.length}件）: ${follow.map(f=>`${esc(f.procedure_name)}`).join("、")}</div>`:""}
    </div>`;
  }).join("") : `<p>いま対応中の人はいません</p>`);
  const waitingGroups = groupByVisit(mine.filter(o=>["待機中","不在保留"].includes(o.status) && !liveVisitIds.has(o.visit_id)));
  const isOoh = (state.out_of_hours_keys || []).includes(`${dept}|${ui.winCounter}`);
  const hasWaitingNormal = waitingGroups.some(g=>g.orders.some(o=>o.status==="待機中"));
  html += `<h3>待機者</h3>` + (isOoh && hasWaitingNormal ? `<div class="notice notice-error"><strong>現在は営業時間外（または受付停止中）です。</strong>「待機中」の手続きで「時間外特別対応をする／しない」を選択してください（不在保留は「もう一度呼ぶ」から再開できます）。</div>` : "") + (waitingGroups.length ? waitingGroups.map(g=>{
    const rep = g.orders[0];
    const hasAbsent = g.orders.some(o=>o.status==="不在保留");
    const otherActive = orders.find(o=>o.visit_id===g.visit_id && (o.dept_id!==dept || o.counter_type!==ui.winCounter) && ["呼び出し中","対応中"].includes(o.status));
    return `<div class="card ${waitCardClass(g.orders)}"><strong>${g.number} 番</strong> ${badge(hasAbsent?"不在保留":"待機中")} ${waitBadge(rep)} <span class="muted">（手続き ${g.orders.length}件）</span>
    ${otherActive?`<span class="text-danger" style="margin-left:8px;font-size:15px">他の課で対応中です（${esc(deptName(otherActive.dept_id))}）</span>`:""}
    ${g.orders.map(o=>`<div class="row" style="margin-top:6px;align-items:center"><span>・${esc(o.procedure_name)} ${badge(o.status)} ${waitBadge(o)}</span>
      ${isOoh && o.status==="待機中"?`<button class="btn-main" data-ooh-yes="${o.id}">時間外特別対応をする</button><button class="btn-danger-sub" data-ooh-no="${o.id}">しない（見送り）</button>`:""}
      ${o.status==="不在保留"?`<button class="btn-warn" data-recall="${o.id}">もう一度呼ぶ</button>`:""}
      <button class="btn-danger-sub" data-cancel="${o.id}">この手続きを取り消す</button></div>`).join("")}
    </div>`;
  }).join("") : `<p>いま待っている人はいません</p>`);
  const mineVisitIds = new Set(mine.filter(o=>!["対応済み","処理キャンセル"].includes(o.status)).map(o=>o.visit_id));
  const nextIds = new Set();
  for(const v of state.visits){
    if(!mineVisitIds.has(v.id)) continue;
    const nxt = v.orders.find(o=>!["対応済み","処理キャンセル"].includes(o.status) && (o.dept_id!==dept || o.counter_type!==ui.winCounter));
    if(nxt) nextIds.add(nxt.id);
  }
  const scopedOrders = orders.filter(o=>!["対応済み","処理キャンセル"].includes(o.status) && ((o.dept_id===dept && o.counter_type===ui.winCounter) || nextIds.has(o.id)));
  html += renderStatusTable(scopedOrders, dept, "状態一覧（この窓口・次に行く予定の窓口）");
  main.innerHTML = html;
  const on = (sel, fn) => main.querySelectorAll(sel).forEach(b=>b.onclick=()=>fn(b));
  on("[data-counter]", b=>{ ui.winCounter=b.dataset.counter; renderWindow(); });
  on("[data-add-pretask]", b=>{ const oid = +b.dataset.addPretask; const selEl = main.querySelector(`[data-pretask="${oid}"]`); const tid = selEl ? selEl.value : ""; if(!tid){ toast("追加する業務を選択してください"); return; } const cur = ui.preTasks[oid] || []; if(!cur.includes(tid)){ ui.preTasks[oid] = [...cur, tid]; savePreTasks(); } renderWindow(); });
  on("[data-del-pretask]", b=>{ const [oidStr, tid] = b.dataset.delPretask.split("|"); const oid = +oidStr; ui.preTasks[oid] = (ui.preTasks[oid] || []).filter(x=>x!==tid); savePreTasks(); renderWindow(); });
  on("[data-pick-other]", b=>{ const o = mine.find(x=>x.id===+b.dataset.pickOther); if(o) openTaskPicker(o, "preselect"); });
  on("[data-quick-task]", b=>{ const [oidStr, tid] = b.dataset.quickTask.split("|"); act("/api/order/task", {order_id:+oidStr, task_id:tid}, "業務を切り替えました"); });
  on("[data-rem-active]", b=>{ const [oidStr, tid] = b.dataset.remActive.split("|"); act("/api/order/task/remove", {order_id:+oidStr, task_id:tid}, "業務をリストから外しました"); });
  on("[data-add-active]", b=>{ const o = mine.find(x=>x.id===+b.dataset.addActive); if(o) openTaskPicker(o, "add_active"); });
  on("[data-start]", async b=>{ const oid = +b.dataset.start; const tids = ui.preTasks[oid] || []; delete ui.preTasks[oid]; savePreTasks(); await act("/api/order/start",{order_id:oid, task_ids:tids}); });
  on("[data-start-single]", async b=>{ const oid = +b.dataset.startSingle; const o = mine.find(x=>x.id===oid); const linked = (masters?.work_tasks || []).find(t => t.enabled !== 0 && t.procedure_id === o?.procedure_id); const tid = o?.last_task_id || linked?.id || ""; await act("/api/order/start",{order_id:oid, task_id:tid}); });
  on("[data-start-unset]", async b=>{ const oid = +b.dataset.startUnset; delete ui.preTasks[oid]; savePreTasks(); await act("/api/order/start",{order_id:oid, task_ids:[]}); });
  on("[data-switch-task]", b=>{ const o = mine.find(x=>x.id===+b.dataset.switchTask); if(o) openTaskPicker(o, "switch"); });
  on("[data-end]", async b=>{ const d = await act("/api/order/end",{order_id:+b.dataset.end}); if(d && d.visit_completed) toast("この方の手続きは、すべて終わりました"); });
  on("[data-back]", b=>act("/api/order/backoffice/start",{order_id:+b.dataset.back}));
  on("[data-back-end]", b=>act("/api/order/backoffice/end",{order_id:+b.dataset.backEnd}));
  on("[data-absent]", b=>act("/api/order/absent",{order_id:+b.dataset.absent}));
  on("[data-recall]", b=>act("/api/order/recall",{order_id:+b.dataset.recall}));
  on("[data-cancel]", b=>{ if(confirm("この手続きを取り消して次へ進みますか？")) act("/api/order/cancel",{order_id:+b.dataset.cancel},"この手続きを取り消しました"); });
  on("[data-ooh-yes]", b=>act("/api/order/out-of-hours",{order_id:+b.dataset.oohYes, approve:true},"時間外特別対応として呼び出しました"));
  on("[data-ooh-no]", b=>{ if(confirm("時間外のため見送り（取り消し）にしますか？")) act("/api/order/out-of-hours",{order_id:+b.dataset.oohNo, approve:false},"時間外のため見送りにしました"); });
  on("[data-hold-go]", b=>act("/api/order/hold",{order_id:+b.dataset.holdGo, decision:"続ける"}));
  on("[data-hold-cancel]", b=>{ if(confirm("本当に取り消しますか")) act("/api/order/hold",{order_id:+b.dataset.holdCancel, decision:"取り消す"},"取り消しました"); });
  on("[data-suspend]", b=>act("/api/seat",{dept_id:dept, counter_type:b.dataset.ct||ui.winCounter, seat_no:+b.dataset.suspend, suspend:true}));
  on("[data-resume]", b=>act("/api/seat",{dept_id:dept, counter_type:b.dataset.ct||ui.winCounter, seat_no:+b.dataset.resume, suspend:false}));
  bindManualFix(main);
}

function renderDisplay(){
  const calls = state.visits.flatMap(v=>v.orders.map(o=>({...o, number:v.number}))).filter(o=>o.status==="呼び出し中").sort((a,b)=>b.id-a.id);
  const big = calls.slice(0,6), rest = calls.slice(6);
  const isOoh = state && state.is_business_hours_now === false;
  const bh = state?.business_hours || {start: "08:30", end: "17:15"};
  const oohBanner = isOoh ? `<div class="notice notice-error" style="font-size:22px;text-align:center;padding:14px;margin-bottom:14px"><strong>現在は受付時間外です（営業時間 ${esc(bh.start)}〜${esc(bh.end)}）</strong><br><span style="font-size:17px">時間外特別対応でお呼び出し中の場合のみ表示されます。</span></div>` : "";
  main.innerHTML = `${oohBanner}<h2>お呼び出ししています</h2>
  ${calls.length? `<div class="display-calls">${big.map(o=>`<div class="display-call"><div class="num">${o.number}</div><div class="win-dept">${esc(deptName(o.dept_id))}${o.counter_type==="手続き用窓口"?"":` <span class="counter-tag is-special" style="font-size:20px;vertical-align:middle">${esc(o.counter_type)}</span>`}</div><div class="win-seat">${o.seat_no} 番窓口</div></div>`).join("")}</div>
  ${rest.length? `<p style="font-size:24px">ほか: ${rest.map(o=>`${o.number} 番（${esc(deptName(o.dept_id))}）`).join("、")}</p>`:""}`
  : `<p style="font-size:32px">お待ちください</p>`}
  <h3>各課のおおよその待ち人数</h3>
  <p style="font-size:24px">${Object.entries(state.waiting_counts).map(([d,c])=>`${esc(deptName(d))}: ${c} 人`).join("　") || "待ち人数はいません"}</p>`;
}

function renderAdmin(){
  if(!ui.token){
    if(DEV_AUTO_ADMIN){
      main.innerHTML = `<p class="muted">管理画面を開いています...</p>`;
      api("/api/admin/login",{pass:"madoguchi"}).then(d=>{ ui.token=d.token; renderAdmin(); }).catch(()=>{});
      return;
    }
    main.innerHTML = `<h2>管理画面</h2><form id="admin-login-form"><label>合言葉（パスワード）<input type="password" id="pw" autocomplete="current-password"></label>
    <div class="row" style="margin-top:8px"><button type="submit" class="btn-main" id="login">入る</button></div></form><div id="login-err"></div>`;
    $("#pw").focus();
    $("#admin-login-form").onsubmit = async (ev)=>{ ev.preventDefault(); try { const d = await api("/api/admin/login",{pass:$("#pw").value}); ui.token=d.token; renderAdmin(); }
      catch(e){ $("#login-err").innerHTML = `<div class="notice notice-error">＊合言葉が違います</div>`; } };
    return;
  }
  if(["master","dashboard","stats"].includes(ui.adminTab)) ui.adminTab="depts";
  let html = `<h2>管理画面</h2><div class="row">
    ${[["cal","窓口カレンダー表"],["counters","窓口の受付設定"],["purposes","受付タブレット設定"],["procs","手続きメンテナンス"],["tasks","業務マスタ"],["depts","課のメンテ"],["sections","係のメンテ"],["prereqs","前提データ"],["csv","設定CSV入出力"]].map(([k,n])=>`<button class="btn-${ui.adminTab===k?"main":"sub"}" data-tab="${k}">${n}</button>`).join("")}
    </div><div id="admin-body" style="margin-top:16px"></div>
    <div class="admin-danger-zone"><div class="row" style="justify-content:space-between">
      <span class="muted">運用操作・テストデータ初期化（誤操作にご注意ください）</span>
      <span class="row"><button class="btn-danger" id="close-day">閉庁締めを実行する</button> <button class="btn-danger" id="reset-initial">初期値に戻す</button></span>
    </div><div id="close-day-result" style="margin-top:8px">${closeBannerHtml(state?.close_summary)}</div></div>`;
  main.innerHTML = html;
  main.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>{ ui.adminTab=b.dataset.tab; renderAdmin(); });
  $("#close-day").onclick = ()=>{ if(confirm("本日の未完了の処理をすべて強制終了し、受付番号を1番にリセットしますか？")) act("/api/admin/close-day",{},"閉庁締めを実行し、受付番号をリセットしました"); };
  $("#reset-initial").onclick = async ()=>{
    if(!confirm("現在の設定と受付・呼び出しテストデータをすべて消去し、initial_seed.json の初期値に戻しますか？")) return;
    masters = null;
    await act("/api/admin/reset-initial",{},"initial_seed.json の初期値に戻しました");
  };
  const body = $("#admin-body");
  if(ui.adminTab==="cal"){
    if(!masters.departments.some(d=>d.id===ui.calDept)) ui.calDept = masters.departments[0]?.id || "";
    const rows = masters.calendar.filter(c=>c.dept_id===ui.calDept && c.counter_type===ui.calCounter);
    const viewDept = ui.calViewDept;
    const allOvRows = masters.calendar_overrides || [];
    const viewOvRows = viewDept==="すべて" ? allOvRows : allOvRows.filter(c=>c.dept_id===viewDept);
    const cell = (wd, band) => rows.find(c=>c.weekday===wd && c.band===band);
    const counters = sortCounters([...new Set([
      ...(masters.counter_settings||[]).filter(c=>c.dept_id===ui.calDept).map(c=>c.counter_type),
      ...masters.calendar.filter(c=>c.dept_id===ui.calDept).map(c=>c.counter_type)
    ])]);
    const fmtDate = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
    const parseDate = s => new Date(s + "T00:00:00");
    const isCounterEnabled = (deptId, counterType) => {
      const cs = (masters.counter_settings||[]).find(x=>x.dept_id===deptId && x.counter_type===counterType);
      return cs ? !!cs.enabled : true;
    };
    const effectiveSlotFor = (deptId, counterType, dateStr, band) => {
      if(!isCounterEnabled(deptId, counterType)) return { available: 0, seats: 0, overridden: false, disabled: true };
      const ov = allOvRows.find(o=>o.dept_id===deptId && o.counter_type===counterType && o.date===dateStr && o.band===band);
      if(ov) return { available: ov.available, seats: ov.seats, overridden: true, disabled: false };
      const wd = (parseDate(dateStr).getDay() + 6) % 7;
      const c = masters.calendar.find(x=>x.dept_id===deptId && x.counter_type===counterType && x.weekday===wd && x.band===band);
      return { available: c?c.available:0, seats: c?c.seats:0, overridden: false, disabled: false };
    };
    const effectiveSlot = (dateStr, band) => {
      const targets = [...new Set(
        masters.calendar
          .filter(c => viewDept === "すべて" || c.dept_id === viewDept)
          .map(c => `${c.dept_id}|${c.counter_type}`)
      )].map(k => k.split("|"));
      const activeTargets = targets.filter(([d, ct]) => isCounterEnabled(d, ct));
      let seats = 0, avail = 0, overridden = false;
      for(const [d, ct] of activeTargets){
        const s = effectiveSlotFor(d, ct, dateStr, band);
        if(s.available && s.seats > 0){ avail = 1; seats += s.seats; }
        if(s.overridden) overridden = true;
      }
      return { available: avail, seats, overridden, allDisabled: targets.length > 0 && activeTargets.length === 0 };
    };
    const buildCalView = () => {
      const base = parseDate(ui.calDate || core_today());
      const curStr = fmtDate(base);
      const navLabel = ui.calView==="month" ? `${base.getFullYear()}年${base.getMonth()+1}月` : ui.calView==="week" ? `${curStr} の週` : `${curStr}（${"日月火水木金土"[base.getDay()]}）`;
      let calBody = "";
      if(ui.calView === "month"){
        const y = base.getFullYear(), m = base.getMonth();
        const first = new Date(y, m, 1), last = new Date(y, m+1, 0);
        const startPad = (first.getDay() + 6) % 7;
        const start = new Date(y, m, 1 - startPad);
        const weeks = [];
        let cur = new Date(start);
        while(cur <= last || weeks.length === 0 || cur.getDay() !== 1){
          const wk = [];
          for(let i=0;i<7;i++){ wk.push(fmtDate(cur)); cur.setDate(cur.getDate()+1); }
          weeks.push(wk);
          if(cur > last && cur.getDay() === 1) break;
        }
        calBody = `<table class="cal-month"><tr><th>月</th><th>火</th><th>水</th><th>木</th><th>金</th><th>土</th><th>日</th></tr>` +
          weeks.map(wk=>`<tr>`+wk.map(ds=>{
            const dt = parseDate(ds), inMonth = dt.getMonth()===m;
            const slots = state.bands.map(b=>effectiveSlot(ds, b));
            const availCnt = slots.filter(s=>s.available && s.seats>0).length;
            const totalSeats = slots.reduce((sum, s)=>sum+(s.available?s.seats:0), 0);
            const allDis = slots.length > 0 && slots.every(s=>s.allDisabled);
            const ovCnt = allDis ? 0 : viewOvRows.filter(o=>o.date===ds && isCounterEnabled(o.dept_id, o.counter_type)).length;
            const cls = [allDis?"cal-disabled":(ovCnt?"has-ov":""), ds===curStr?"is-sel":""].filter(Boolean).join(" ");
            return `<td class="${cls}" data-pickdate="${ds}" style="${inMonth?"":"opacity:.45"}">
              <div><span class="cal-day-num">${dt.getDate()}</span>${ovCnt?`<span class="cal-ov-tag">変更${ovCnt}</span>`:""}</div>
              <div class="muted" style="font-size:12px">${allDis?"受付停止中":(availCnt?`可 ${availCnt}枠（計${totalSeats}席）`:"終日休み/0枠")}</div>
            </td>`;
          }).join("")+`</tr>`).join("") + `</table>`;
      } else if(ui.calView === "week"){
        const startPad = (base.getDay() + 6) % 7;
        const mon = new Date(base); mon.setDate(base.getDate() - startPad);
        const days = Array.from({length:7}, (_,i)=>{ const d=new Date(mon); d.setDate(mon.getDate()+i); return fmtDate(d); });
        calBody = `<table class="cal"><tr><th>日付</th>${state.bands.map(b=>`<th>${b}</th>`).join("")}</tr>` +
          days.map(ds=>{
            const dt = parseDate(ds);
            return `<tr><th>${ds.slice(5)}（${"日月火水木金土"[dt.getDay()]}）</th>` + state.bands.map(band=>{
              const s = effectiveSlot(ds, band);
              const cls = [s.allDisabled?"zero":(!s.available?"off":(s.seats===0?"zero":"")), s.overridden?"has-ov":""].filter(Boolean).join(" ");
              return `<td class="${cls}" data-pickslot="${ds}|${band}">${s.allDisabled?"停止":`${s.overridden?"★":""}${!s.available?"休":(s.seats===0?"0席":`可(${s.seats})`)}`}</td>`;
            }).join("") + `</tr>`;
          }).join("") + `</table>`;
      } else {
        calBody = `<table><tr><th>時間帯</th><th>状態</th><th>区分</th><th></th></tr>` +
          state.bands.map(band=>{
            const s = effectiveSlot(curStr, band);
            return `<tr class="${s.overridden?"row-warn":""}" style="${s.allDisabled?"background:#d9d9d9;color:#444":""}">
              <td><strong>${band}</strong></td>
              <td>${s.allDisabled?"受付停止中（0席）":(!s.available?"休み":(s.seats===0?"0席（受付停止）":`対応可（${s.seats}席）`))}</td>
              <td>${s.overridden?`<span class="cal-ov-tag">その日だけの変更</span>`:"<span class='muted'>既定（曜日）</span>"}</td>
              <td class="nowrap">
                <button class="btn-sub" data-pickslot="${curStr}|${band}" style="min-height:34px;padding:2px 10px">編集欄へ</button>
                ${(s.overridden && viewDept!=="すべて")?`<button class="btn-danger" data-delov="${esc(viewDept)}|${esc(ui.calCounter)}|${curStr}|${band}" style="min-height:34px;padding:2px 10px">既定に戻す</button>`:""}
              </td>
            </tr>`;
          }).join("") + `</table>`;
      }
      return `<div class="row" style="justify-content:space-between;margin:10px 0">
        <div class="row">
          ${[["month","月"],["week","週"],["day","日"]].map(([v,l])=>`<button class="btn-${ui.calView===v?"main":"sub"}" data-calview="${v}" style="min-height:36px;padding:4px 14px">${l}</button>`).join("")}
          <label style="margin:0 0 0 8px">課で絞る <select id="cal-view-dept"><option value="すべて">すべての課</option>${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===viewDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
        </div>
        <div class="row">
          <button class="btn-sub" id="cal-prev" style="min-height:36px;padding:4px 10px">◀ 前</button>
          <strong style="min-width:140px;text-align:center">${esc(navLabel)}</strong>
          <button class="btn-sub" id="cal-today" style="min-height:36px;padding:4px 10px">今日</button>
          <button class="btn-sub" id="cal-next" style="min-height:36px;padding:4px 10px">次 ▶</button>
        </div>
      </div>${calBody}`;
    };
    const weeklyDisabled = !isCounterEnabled(ui.calDept, ui.calCounter);
    const weeklyHtml = `<div class="row"><select id="cal-dept">${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ui.calDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select>
    <select id="cal-counter">${counters.map(c=>`<option ${c===ui.calCounter?"selected":""}>${esc(c)}</option>`).join("")}</select></div>
    ${weeklyDisabled ? `<div class="notice notice-error">この窓口は「窓口の受付設定」で「受け付けない」に設定されているため、すべての枠がグレー表示（予約対象外）になります。</div>` : ""}
    <div class="card" style="margin:10px 0"><div class="row">
      <strong>一括設定:</strong>
      <select id="cal-bulk-target"><option value="weekdays">平日（月〜金）</option><option value="weekend">土日</option><option value="all">全曜日（月〜日）</option></select>
      <select id="cal-bulk-avail"><option value="1">対応可</option><option value="0">休み</option></select>
      <label style="margin:0">席数 <input type="number" id="cal-bulk-seats" value="1" min="0" style="width:80px"></label>
      <button class="btn-main" id="cal-bulk-save">この課・窓口に一括設定する</button>
    </div></div>
    <p class="muted">セルを選ぶと、下で対応可否と席の数を変えられます。黒は「休み」、灰色は「0席／受付停止」です</p>
    <table class="cal"><tr><th>曜日</th>${state.bands.map(b=>`<th>${b}</th>`).join("")}</tr>
    ${["月","火","水","木","金","土","日"].map((w,wd)=>`<tr><th>${w}</th>${state.bands.map(band=>{ const c=cell(wd,band); const on=c&&c.available; const cls=weeklyDisabled?"zero":(!on?"off":(c.seats===0?"zero":"")); return `<td class="${cls}" data-cell="${wd}|${band}" tabindex="0">${weeklyDisabled?"停止":(!on?"休":(c.seats===0?"0席":`可 ${c.seats}`))}</td>`; }).join("")}</tr>`).join("")}</table>
    <div id="cell-editor"></div>`;
    const viewHtml = `<p class="muted">青枠は「その日だけの変更」が入っている日・枠です。日付や枠をクリックすると確認・変更できます。</p>${buildCalView()}`;
    const overrideHtml = `<h3>その日だけの変更</h3>
    <div class="card"><div class="row">
      <label style="margin:0">課 <select id="cal-dept">${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ui.calDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
      <label style="margin:0">窓口 <select id="cal-counter">${counters.map(c=>`<option ${c===ui.calCounter?"selected":""}>${esc(c)}</option>`).join("")}</select></label>
      <label style="margin:0">日付 <input type="date" id="ov-date" value="${esc(ui.calDate)}"></label>
      <label style="margin:0">時間帯 <select id="ov-band">${state.bands.map(b=>`<option ${b===ui.ovBand?"selected":""}>${b}</option>`).join("")}</select></label>
      <label style="margin:0">可否 <select id="ov-avail"><option value="1" ${ui.ovAvail==="1"?"selected":""}>対応可</option><option value="0" ${ui.ovAvail==="0"?"selected":""}>休み</option></select></label>
      <label style="margin:0">席数 <input type="number" id="ov-seats" value="${ui.ovSeats}" min="0" style="width:80px"></label>
      <button class="btn-main" id="ov-save">保存する</button>
    </div></div>
    <h3>登録済みの「その日だけの変更」一覧（${viewOvRows.length}件）</h3>
    <div class="row" style="margin-bottom:8px"><label style="margin:0">課で絞る <select id="cal-view-dept"><option value="すべて">すべての課</option>${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===viewDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label></div>
    ${viewOvRows.length ? `<table><tr><th>日付</th><th>課・窓口</th><th>時間帯</th><th>変更内容</th><th></th></tr>
    ${viewOvRows.map(o=>`<tr><td>${esc(o.date)}</td><td>${esc(deptName(o.dept_id))}（${esc(o.counter_type)}）</td><td>${esc(o.band)}</td><td>${o.available?`対応可（${o.seats}席）`:"休み"}</td>
      <td class="nowrap"><button class="btn-sub" data-pickdate="${esc(o.date)}" style="min-height:34px;padding:2px 10px">その日を見る</button> <button class="btn-danger-sub" data-delov="${esc(o.dept_id)}|${esc(o.counter_type)}|${esc(o.date)}|${esc(o.band)}" style="min-height:34px;padding:2px 10px">削除</button></td></tr>`).join("")}</table>` : `<p class="muted">「その日だけの変更」はまだありません</p>`}`;
    const bh = masters.business_hours || {start: "08:30", end: "17:15"};
    const boMode = masters.backoffice_mode || "free";
    body.innerHTML = `<div class="card" style="margin-bottom:10px;padding:10px 14px"><div class="row">
      <strong>営業時間パラメータ設定</strong>
      <label style="margin:0">開始 <input type="time" id="bh-start" value="${esc(bh.start)}"></label>
      <label style="margin:0">終了 <input type="time" id="bh-end" value="${esc(bh.end)}"></label>
      <button class="btn-main" id="bh-save">営業時間を保存</button>
    </div><div class="row" style="margin-top:8px">
      <strong>バックオフィス（席を離れる）時の席の扱い</strong>
      <select id="bo-mode">
        <option value="free" ${boMode==="free"?"selected":""}>席を空けて離れる（次の人を呼べる／市民は待合席へ）</option>
        <option value="keep" ${boMode==="keep"?"selected":""}>席をそのままにして離れる（市民は席で待つ／次の人を呼ばない）</option>
      </select>
      <button class="btn-sub" id="bo-save">バックオフィス設定を保存</button>
    </div></div>
    <div class="tabs" style="margin-top:0">
      ${[["weekly","曜日ごとの既定設定"],["view","予約可能枠カレンダー（月／週／日）"],["override",`その日だけの変更（${allOvRows.length}件）`]].map(([k,l])=>`<button class="tab-btn ${ui.calSub===k?"active":""}" data-calsub="${k}">${esc(l)}</button>`).join("")}
    </div>` + (ui.calSub==="weekly" ? weeklyHtml : ui.calSub==="view" ? viewHtml : overrideHtml);
    $("#bh-save").onclick = async () => {
      masters = null;
      await act("/api/admin/business-hours", {start: $("#bh-start").value, end: $("#bh-end").value}, "営業時間を保存しました");
    };
    $("#bo-save").onclick = async () => {
      masters = null;
      await act("/api/admin/backoffice-mode", {mode: $("#bo-mode").value}, "バックオフィス時の席設定を保存しました");
    };
    body.querySelectorAll("[data-calsub]").forEach(b=>b.onclick=()=>{ ui.calSub=b.dataset.calsub; renderAdmin(); });
    if($("#cal-dept")) $("#cal-dept").onchange = e=>{ ui.calDept=e.target.value; ui.calCounter="手続き用窓口"; masters=null; refresh(); };
    if($("#cal-counter")) $("#cal-counter").onchange = e=>{ ui.calCounter=e.target.value; renderAdmin(); };
    if($("#cal-view-dept")) $("#cal-view-dept").onchange = e=>{ ui.calViewDept=e.target.value; renderAdmin(); };
    body.querySelectorAll("[data-calview]").forEach(b=>b.onclick=()=>{ ui.calView=b.dataset.calview; renderAdmin(); });
    const shiftDate = delta => {
      const d = parseDate(ui.calDate || core_today());
      if(ui.calView==="month") d.setMonth(d.getMonth()+delta);
      else if(ui.calView==="week") d.setDate(d.getDate()+7*delta);
      else d.setDate(d.getDate()+delta);
      ui.calDate = fmtDate(d); renderAdmin();
    };
    if($("#cal-prev")) $("#cal-prev").onclick = () => shiftDate(-1);
    if($("#cal-next")) $("#cal-next").onclick = () => shiftDate(1);
    if($("#cal-today")) $("#cal-today").onclick = () => { ui.calDate = core_today(); renderAdmin(); };
    body.querySelectorAll("[data-pickdate]").forEach(el=>el.onclick=()=>{ ui.calDate=el.dataset.pickdate; ui.calSub="view"; ui.calView="day"; renderAdmin(); });
    body.querySelectorAll("[data-pickslot]").forEach(el=>el.onclick=()=>{
      const [ds, band] = el.dataset.pickslot.split("|");
      const s = effectiveSlot(ds, band);
      ui.calDate = ds; ui.ovBand = band; ui.ovAvail = s.available ? "1" : "0"; ui.ovSeats = s.seats;
      if(viewDept !== "すべて") ui.calDept = viewDept;
      ui.calSub = "override"; renderAdmin();
    });
    body.querySelectorAll("[data-delov]").forEach(b=>b.onclick=async ()=>{
      const [dept_id, counter_type, ds, band] = b.dataset.delov.split("|");
      if(!confirm(`${deptName(dept_id)} ${ds} ${band} の変更を削除して既定に戻しますか`)) return;
      masters = null;
      await act("/api/admin/calendar-date/delete",{dept_id, counter_type, date:ds, band},"既定に戻しました");
    });
    body.querySelectorAll("[data-cell]").forEach(td=>{
      const open = ()=>{ const [wd, band] = td.dataset.cell.split("|"); const c = cell(+wd, band);
        $("#cell-editor").innerHTML = `<div class="card"><strong>${"月火水木金土日"[+wd]}曜 ${band}</strong>
        <label>対応可否 <select id="ce-avail"><option value="1" ${c&&c.available?"selected":""}>対応可</option><option value="0" ${c&&!c.available?"selected":""}>休み</option></select></label>
        <label>席の数 <input type="number" id="ce-seats" value="${c?c.seats:1}" min="0"></label>
        <div class="row"><button class="btn-main" id="ce-save">保存する</button></div></div>`;
        $("#ce-save").onclick = async ()=>{ await act("/api/admin/calendar",{dept_id:ui.calDept, counter_type:ui.calCounter, weekday:+wd, band, available: $("#ce-avail").value==="1", seats:+$("#ce-seats").value},"保存しました"); masters=null; await refresh(); };
      };
      td.onclick = open; td.onkeydown = e=>{ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); open(); } };
    });
    if($("#cal-bulk-save")) $("#cal-bulk-save").onclick = async ()=>{
      const target = $("#cal-bulk-target").value, available = $("#cal-bulk-avail").value==="1", seats = +$("#cal-bulk-seats").value;
      if(!confirm(`${deptName(ui.calDept)}（${ui.calCounter}）の枠を一括設定しますか`)) return;
      masters = null;
      await act("/api/admin/calendar/bulk",{dept_id:ui.calDept, counter_type:ui.calCounter, target, available, seats},"一括設定しました");
    };
    if($("#ov-save")) $("#ov-save").onclick = async ()=>{ const d=$("#ov-date").value; if(!d){ toast("日付を選んでください"); return; }
      ui.calDate = d; ui.ovBand = $("#ov-band").value; ui.ovAvail = $("#ov-avail").value; ui.ovSeats = +$("#ov-seats").value; masters = null;
      await act("/api/admin/calendar-date",{dept_id:ui.calDept, counter_type:ui.calCounter, date:d, band:ui.ovBand, available: ui.ovAvail==="1", seats:ui.ovSeats},"保存しました"); };
  } else if(ui.adminTab==="counters"){
    if(!ui.counterDept || !masters.departments.some(d=>d.id===ui.counterDept)){
      ui.counterDept = masters.departments[0]?.id || "";
    }
    const csList = sortCounterRows((masters.counter_settings || []).filter(c => !ui.counterDept || c.dept_id === ui.counterDept));
    const defaultSeatsOf = (deptId, ct) => {
      const cells = (masters.calendar || []).filter(x => x.dept_id === deptId && x.counter_type === ct && x.available);
      if(cells.length) return Math.max(...cells.map(x => x.seats || 0));
      const all = (masters.calendar || []).filter(x => x.dept_id === deptId && x.counter_type === ct);
      return all.length ? Math.max(...all.map(x => x.seats || 0)) : 1;
    };
    body.innerHTML = `<h3>新しい窓口を課に追加</h3>
    <div class="card"><div class="row">
      <select id="nc-dept">${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ui.counterDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select>
      <input type="text" id="nc-type" placeholder="新しい窓口名（例: 相談窓口）" style="min-width:260px">
      <label style="margin:0">席数 <input type="number" id="nc-seats" value="1" min="0" style="width:72px"></label>
      <button class="btn-main" id="nc-add">窓口を追加する</button>
    </div><div id="nc-msg" class="muted" style="margin-top:6px">※ すでに登録されている窓口とは別の名前を付けてください</div></div>
    <h3>${esc(deptName(ui.counterDept))} の窓口ごとの予約・受付設定（${csList.length}件）</h3>
    <p class="muted">「受け付けない」にした窓口は、予約・自動呼び出しの対象外になります。窓口名・席数を変更して「修正」を押すとカレンダー既定値にも反映されます。</p>
    <table><tr><th>課名</th><th>窓口名</th><th>席数</th><th>受付状態</th><th>操作</th></tr>
    ${csList.map((c, idx)=>`<tr class="${c.enabled?"":"row-warn"}">
      <td>${esc(deptName(c.dept_id))}</td>
      <td><input type="text" id="ct-name-${idx}" value="${esc(c.counter_type)}" style="min-width:180px"></td>
      <td><input type="number" id="ct-seats-${idx}" value="${defaultSeatsOf(c.dept_id, c.counter_type)}" min="0" style="width:72px"></td>
      <td>${c.enabled ? `<span class="badge st-対応済み">受け付ける</span>` : `<span class="badge st-保留">受け付けない（停止中）</span>`}</td>
      <td class="nowrap">
        <button class="btn-${c.enabled?"sub":"main"}" data-ctoggle data-cdept="${esc(c.dept_id)}" data-ctype="${esc(c.counter_type)}" data-cen="${c.enabled?0:1}" style="min-height:36px;padding:4px 12px">${c.enabled?"受け付けないにする":"受け付けるにする"}</button>
        <button class="btn-sub" data-crename data-idx="${idx}" data-cdept="${esc(c.dept_id)}" data-ctype="${esc(c.counter_type)}" style="min-height:36px;padding:4px 12px">修正</button>
        ${c.counter_type==="総合窓口"?`<span class="muted" style="margin-left:6px">削除不可</span>`:`<button class="btn-danger-sub" data-cdel data-cdept="${esc(c.dept_id)}" data-ctype="${esc(c.counter_type)}" style="min-height:36px;padding:4px 12px">削除</button>`}
      </td>
    </tr>`).join("")}</table>`;
    $("#nc-dept").onchange = e => { ui.counterDept = e.target.value; renderAdmin(); };
    $("#nc-add").onclick = async ()=>{
      const deptId = $("#nc-dept").value;
      const ctype = $("#nc-type").value.trim();
      if(!ctype){
        $("#nc-msg").innerHTML = `<span class="text-danger">新しい窓口名を入力してください（既存の窓口とは別の名前を付けてください）</span>`;
        $("#nc-type").focus();
        toast("新しい窓口名を入力してください");
        return;
      }
      if((masters.counter_settings || []).some(c => c.dept_id === deptId && c.counter_type === ctype)){
        $("#nc-msg").innerHTML = `<span class="text-danger">この課には同じ窓口名がすでに登録されています。別の名前を付けてください</span>`;
        $("#nc-type").focus();
        toast("同じ窓口名がすでに登録されています。別の名前を付けてください");
        return;
      }
      const seats = Math.max(0, +($("#nc-seats")?.value ?? 1));
      ui.counterDept = deptId;
      masters = null;
      await act("/api/admin/counter",{dept_id:deptId, counter_type:ctype, enabled:true, seats},"窓口を追加しました");
    };
    body.querySelectorAll("[data-ctoggle]").forEach(b=>b.onclick=async ()=>{
      masters=null;
      await act("/api/admin/counter",{dept_id:b.dataset.cdept, counter_type:b.dataset.ctype, enabled:b.dataset.cen==="1"},"受付設定を更新しました");
    });
    body.querySelectorAll("[data-crename]").forEach(b=>b.onclick=async ()=>{
      const newName = ($(`#ct-name-${b.dataset.idx}`)?.value || "").trim();
      const seats = Math.max(0, +($(`#ct-seats-${b.dataset.idx}`)?.value ?? 1));
      if(!newName){ toast("窓口の種類を入力してください"); return; }
      masters=null;
      await act("/api/admin/counter/rename",{dept_id:b.dataset.cdept, old_counter_type:b.dataset.ctype, new_counter_type:newName, seats},"窓口設定を修正しました");
    });
    body.querySelectorAll("[data-cdel]").forEach(b=>b.onclick=async ()=>{
      if(!confirm(`「${deptName(b.dataset.cdept)}：${b.dataset.ctype}」を削除しますか？`)) return;
      masters=null;
      await act("/api/admin/counter/delete",{dept_id:b.dataset.cdept, counter_type:b.dataset.ctype},"窓口を削除しました");
    });
  } else if(ui.adminTab==="purposes"){
    const rps = masters.reception_purposes || [];
    const enabledCountersFor = (deptId) => {
      const list = sortCounters((masters.counter_settings || []).filter(c => c.dept_id === deptId && c.enabled).map(c => c.counter_type));
      return list.length ? list : ["手続き用窓口"];
    };
    const initDept = masters.departments[0]?.id || "";
    const initCts = enabledCountersFor(initDept);
    const nextOrder = rps.length ? Math.max(...rps.map(r=>r.sort_order||0)) + 1 : 1;
    body.innerHTML = `<h3>新しい受付タブレット用件を追加</h3>
    <div class="card"><div class="row">
      <input type="text" id="npu-label" placeholder="用件名（例: マイナンバー）" style="min-width:220px">
      <label style="margin:0">順 <input type="number" id="npu-order" value="${nextOrder}" min="1" style="width:68px"></label>
      <select id="npu-route">
        <option value="general">総合窓口（選定あり）</option>
        <option value="direct">担当課へ直行（総合窓口なし）</option>
      </select>
      <select id="npu-dept" disabled>${masters.departments.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join("")}</select>
      <select id="npu-ct" disabled>${initCts.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select>
      <button class="btn-main" id="npu-add">追加する</button>
    </div></div>
    <h3>受付タブレット用件ごとのデフォルト窓口設定（${rps.length}件）</h3>
    <p class="muted">「担当課へ直行」にした用件のみが選ばれた場合、総合窓口を通らず直接その課の窓口へ案内します。総合窓口ルートの用件が1つでも同時に選ばれた場合は総合窓口へ案内します。</p>
    <table><tr><th>表示順</th><th>用件名</th><th>案内ルート</th><th>課名</th><th>窓口名</th><th>操作</th></tr>
    ${rps.map((rp, idx)=>{
      const isDir = rp.route_type === "direct";
      const dId = rp.dept_id || masters.departments[0]?.id || "";
      const cts = enabledCountersFor(dId);
      const curCt = cts.includes(rp.counter_type) ? rp.counter_type : cts[0];
      return `<tr>
        <td><input type="number" data-rporder="${idx}" value="${rp.sort_order||0}" min="1" style="width:68px"></td>
        <td><input type="text" data-rplabel="${idx}" value="${esc(rp.label)}" style="min-width:210px"></td>
        <td><select data-rproute="${idx}">
          <option value="general" ${!isDir?"selected":""}>総合窓口（選定あり）</option>
          <option value="direct" ${isDir?"selected":""}>担当課へ直行（総合窓口なし）</option>
        </select></td>
        <td><select data-rpdept="${idx}" ${!isDir?"disabled":""}>${!isDir?`<option value="" selected>―</option>`:""}${masters.departments.map(d=>`<option value="${esc(d.id)}" ${isDir && d.id===dId?"selected":""}>${esc(d.name)}</option>`).join("")}</select></td>
        <td><select data-rpct="${idx}" ${!isDir?"disabled":""}>${!isDir?`<option value="" selected>―</option>`:""}${cts.map(c=>`<option value="${esc(c)}" ${isDir && c===curCt?"selected":""}>${esc(c)}</option>`).join("")}</select></td>
        <td class="nowrap">
          <button class="btn-sub" data-rpsave="${idx}" data-rpold="${esc(rp.label)}" style="min-height:36px;padding:4px 12px">修正</button>
          <button class="btn-danger-sub" data-rpdel="${esc(rp.label)}" style="min-height:36px;padding:4px 12px">削除</button>
        </td>
      </tr>`;
    }).join("")}</table>`;
    $("#npu-route").onchange = () => {
      const isDir = $("#npu-route").value === "direct";
      $("#npu-dept").disabled = !isDir;
      $("#npu-ct").disabled = !isDir;
    };
    $("#npu-dept").onchange = () => {
      const cts = enabledCountersFor($("#npu-dept").value);
      $("#npu-ct").innerHTML = cts.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join("");
    };
    $("#npu-add").onclick = async () => {
      const label = $("#npu-label").value.trim();
      if(!label){ toast("用件名を入力してください"); $("#npu-label").focus(); return; }
      masters = null;
      await act("/api/admin/purpose/add",{
        label,
        sort_order: +$("#npu-order").value || nextOrder,
        route_type: $("#npu-route").value,
        dept_id: $("#npu-dept").value,
        counter_type: $("#npu-ct").value
      },"用件を追加しました");
    };
    body.querySelectorAll("[data-rproute]").forEach(sel=>sel.onchange=()=>{
      const idx = sel.dataset.rproute;
      const isDir = sel.value === "direct";
      body.querySelector(`[data-rpdept="${idx}"]`).disabled = !isDir;
      body.querySelector(`[data-rpct="${idx}"]`).disabled = !isDir;
    });
    body.querySelectorAll("[data-rpdept]").forEach(sel=>sel.onchange=()=>{
      const idx = sel.dataset.rpdept;
      const cts = enabledCountersFor(sel.value);
      body.querySelector(`[data-rpct="${idx}"]`).innerHTML = cts.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join("");
    });
    body.querySelectorAll("[data-rpsave]").forEach(b=>b.onclick=async ()=>{
      const idx = b.dataset.rpsave;
      const newLabel = body.querySelector(`[data-rplabel="${idx}"]`).value.trim();
      if(!newLabel){ toast("用件名を入力してください"); return; }
      masters = null;
      await act("/api/admin/purpose",{
        old_label: b.dataset.rpold,
        label: newLabel,
        sort_order: +body.querySelector(`[data-rporder="${idx}"]`).value || 0,
        route_type: body.querySelector(`[data-rproute="${idx}"]`).value,
        dept_id: body.querySelector(`[data-rpdept="${idx}"]`).value,
        counter_type: body.querySelector(`[data-rpct="${idx}"]`).value
      },"受付設定を修正しました");
    });
    body.querySelectorAll("[data-rpdel]").forEach(b=>b.onclick=async ()=>{
      if(!confirm(`用件「${b.dataset.rpdel}」を削除しますか？`)) return;
      masters = null;
      await act("/api/admin/purpose/delete",{label: b.dataset.rpdel},"用件を削除しました");
    });
  } else if(ui.adminTab==="procs"){
    const buildCounterOptions = (deptId, selectedCt) => {
      const list = sortCounters([...new Set([
        ...(masters.counter_settings || []).filter(c => c.dept_id === deptId).map(c => c.counter_type),
        "手続き用窓口", "証明書の案内窓口",
        ...(selectedCt ? [selectedCt] : [])
      ])]);
      return list.map(c => `<option value="${esc(c)}" ${c===selectedCt?"selected":""}>${esc(c)}</option>`).join("");
    };
    const buildCatOptions = (deptId, selectedCat) => {
      const secs = (masters.sections || []).filter(s => s.dept_id === deptId);
      let opts = secs.map(s => `<option value="${esc(s.category)}" ${s.category===selectedCat?"selected":""}>${esc(s.category)}（${esc(s.name)}）</option>`).join("");
      if(selectedCat && !secs.some(s => s.category === selectedCat)){
        opts = `<option value="${esc(selectedCat)}" selected>（未一致: ${esc(selectedCat)}）</option>` + opts;
      }
      if(!opts) opts = `<option value="">（この課に係がありません）</option>`;
      return opts;
    };
    const buildProcTable = () => {
      const q = ui.pmQuery.trim().toLowerCase();
      const list = masters.procedures.filter(p => {
        const reason = procMismatchReason(p);
        if(ui.pmDept === "__mismatch__" && !reason) return false;
        if(ui.pmDept !== "すべて" && ui.pmDept !== "__mismatch__" && p.dept_id !== ui.pmDept) return false;
        const sec = secByCat(p.category)?.name || "";
        if(q && !(`${p.id} ${p.name} ${p.category||""} ${sec} ${deptName(p.dept_id)}`.toLowerCase().includes(q))) return false;
        return true;
      });
      return `<p class="muted">${list.length} 件表示（全 ${masters.procedures.length} 件）</p>
      <table><tr><th>手続きID</th><th>手続き名</th><th>課名</th><th>分野コード（係名）</th><th>窓口名</th><th></th></tr>
      ${list.map(p=>{
        const reason = procMismatchReason(p);
        return `<tr class="${reason?"row-warn":""}"><td class="muted">${esc(p.id)}</td>
        <td><textarea data-pname="${esc(p.id)}" rows="2" style="min-width:280px;width:100%;font:inherit;border:1px solid #767676;border-radius:6px;padding:4px 6px">${esc(p.name)}</textarea></td>
        <td><select data-pd="${esc(p.id)}">${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===p.dept_id?"selected":""}>${esc(d.name)}</option>`).join("")}</select></td>
        <td><select data-pcat="${esc(p.id)}">${buildCatOptions(p.dept_id, p.category||"")}</select>${reason?`<div class="text-danger">${esc(reason)}</div>`:""}</td>
        <td><select data-pc="${esc(p.id)}">${buildCounterOptions(p.dept_id, p.counter_type)}</select></td>
        <td class="nowrap"><button class="btn-sub" data-psave="${esc(p.id)}">保存する</button><span class="text-danger" data-dirty-tag style="display:none;margin-left:4px">未保存</span></td></tr>`;
      }).join("")}</table>`;
    };
    const mismatchCount = masters.procedures.filter(p=>procMismatchReason(p)).length;
    const initDept = masters.departments[0]?.id || "";
    body.innerHTML = `<h3>新しい手続きを追加</h3>
    <div class="card"><div class="row">
      <input type="text" id="np-name" placeholder="手続き名（必須）" style="min-width:220px">
      <select id="np-dept">${masters.departments.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join("")}</select>
      <select id="np-cat">${buildCatOptions(initDept, "")}</select>
      <select id="np-counter">${buildCounterOptions(initDept, "手続き用窓口")}</select>
      <button class="btn-main" id="np-add">追加する</button>
    </div></div>
    <h3>手続き一覧の修正（担当課・分野（係名）・窓口・名前）</h3>
    ${mismatchCount > 0 ? `<div class="notice notice-error row" style="justify-content:space-between"><span>課と係にマッピングできない／担当課が一致しない手続きが <strong>${mismatchCount} 件</strong> あります（赤系表示）</span><button class="btn-sub" id="pm-sync-sec">課と係のデータに一括で合わせる</button></div>` : `<div class="notice notice-ok">すべての手続きが課・係のデータと一致しています</div>`}
    <div class="row" style="margin-bottom:8px">
      <input type="search" id="pm-search" placeholder="手続き名・ID・分野で絞り込む..." value="${esc(ui.pmQuery)}" style="min-width:260px">
      <select id="pm-dept"><option value="すべて">すべての課</option><option value="__mismatch__" ${ui.pmDept==="__mismatch__"?"selected":""}>不整合のみ（赤表示）</option>${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ui.pmDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select>
    </div>
    <div id="proc-maint-wrap">${buildProcTable()}</div>`;
    const bindProcSave = () => {
      const markDirty = el => {
        const tr = el.closest("tr");
        if(tr){ tr.classList.add("row-dirty"); const tg = tr.querySelector("[data-dirty-tag]"); if(tg) tg.style.display = "inline"; }
      };
      body.querySelectorAll("[data-pname]").forEach(el=>el.oninput=()=>markDirty(el));
      body.querySelectorAll("[data-pcat], [data-pc]").forEach(el=>el.onchange=()=>markDirty(el));
      body.querySelectorAll("[data-pd]").forEach(sel=>sel.onchange=()=>{
        markDirty(sel);
        const tr = sel.closest("tr");
        tr.querySelector("[data-pcat]").innerHTML = buildCatOptions(sel.value, "");
        const pcSel = tr.querySelector("[data-pc]");
        if(pcSel) pcSel.innerHTML = buildCounterOptions(sel.value, pcSel.value);
      });
      body.querySelectorAll("[data-psave]").forEach(b=>b.onclick=async ()=>{ const id=b.dataset.psave; const s=CSS.escape(id);
        masters=null;
        await act("/api/admin/procedure",{procedure_id:id, name:body.querySelector(`[data-pname="${s}"]`).value, category:body.querySelector(`[data-pcat="${s}"]`).value, dept_id:body.querySelector(`[data-pd="${s}"]`).value, counter_type:body.querySelector(`[data-pc="${s}"]`).value},"保存しました"); });
    };
    bindProcSave();
    const syncBtn = $("#pm-sync-sec");
    if(syncBtn) syncBtn.onclick = async ()=>{ masters=null; await act("/api/admin/procedures/sync-sections",{},"課と係のデータに一致させました"); };
    $("#np-dept").onchange = ()=>{
      const d = $("#np-dept").value;
      $("#np-cat").innerHTML = buildCatOptions(d, "");
      $("#np-counter").innerHTML = buildCounterOptions(d, $("#np-counter").value);
    };
    $("#np-add").onclick = async ()=>{
      masters=null;
      await act("/api/admin/procedure/add",{name:$("#np-name").value, category:$("#np-cat").value, dept_id:$("#np-dept").value, counter_type:$("#np-counter").value},"追加しました");
    };
    $("#pm-dept").onchange = e => { ui.pmDept = e.target.value; $("#proc-maint-wrap").innerHTML = buildProcTable(); bindProcSave(); };
    $("#pm-search").oninput = e => { ui.pmQuery = e.target.value; $("#proc-maint-wrap").innerHTML = buildProcTable(); bindProcSave(); };
  } else if(ui.adminTab==="depts"){
    body.innerHTML = `<h3>新しい課を追加</h3>
    <div class="card"><div class="row">
      <input type="text" id="nd-name" placeholder="課の名前（例: 市民課）" style="min-width:220px">
      <button class="btn-main" id="nd-add">課を追加する</button>
    </div></div>
    <h3>登録されている課</h3>
    <p class="muted">※過去の集計・手続き紐づけを保護するため、課の削除は設けず名称変更のみ対応しています。</p>
    <table><tr><th>課ID（内部コード・変更不可）</th><th>課名</th><th></th></tr>
    ${masters.departments.map(d=>`<tr><td>${esc(d.id)}</td><td><input type="text" data-dname="${esc(d.id)}" value="${esc(d.name)}"></td><td><button class="btn-sub" data-dsave="${esc(d.id)}">保存する</button></td></tr>`).join("")}</table>`;
    $("#nd-add").onclick = async ()=>{ masters=null; await act("/api/admin/department/add",{name:$("#nd-name").value},"課を追加しました"); };
    body.querySelectorAll("[data-dsave]").forEach(b=>b.onclick=async ()=>{ const id=b.dataset.dsave;
      const newName = b.closest("tr").querySelector("input[data-dname]").value;
      masters=null; await act("/api/admin/department",{id, name:newName},"課の名前を保存しました"); });
  } else if(ui.adminTab==="sections"){
    if(!masters.departments.some(d=>d.id===ui.secDept)) ui.secDept = masters.departments[0]?.id || "";
    const secs = (masters.sections||[]).filter(s=>s.dept_id===ui.secDept);
    body.innerHTML = `<h3>所属係（課に紐づく係の修正・追加・削除）</h3>
    <div class="row" style="margin-bottom:8px">
      <label style="margin:0">課を選ぶ <select id="sec-dept-select">${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ui.secDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
    </div>
    ${secs.length ? `<table><tr><th>分野コード</th><th>係名</th><th>課名</th><th></th></tr>
    ${secs.map(s=>`<tr><td><input type="text" data-scat value="${esc(s.category)}" style="width:120px"></td>
      <td><input type="text" data-sname value="${esc(s.name)}"></td>
      <td><select data-sdept>${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===s.dept_id?"selected":""}>${esc(d.name)}</option>`).join("")}</select></td>
      <td><button class="btn-sub" data-ssave="${s.id}">保存する</button> <button class="btn-danger-sub" data-sdel="${s.id}">削除</button></td></tr>`).join("")}</table>` : `<p class="muted">この課にはまだ係が登録されていません</p>`}
    <div class="row" style="margin-top:8px">
      <input type="text" id="ns-cat" placeholder="分野コード（空欄可）" style="width:220px">
      <input type="text" id="ns-name" placeholder="係名（例: 福祉総務係）" style="width:220px">
      <button class="btn-main" id="ns-add">${esc(deptName(ui.secDept))}に係を追加する</button>
    </div><div id="ns-err"></div>`;
    $("#sec-dept-select").onchange = e => { ui.secDept = e.target.value; renderAdmin(); };
    body.querySelectorAll("[data-ssave]").forEach(b=>b.onclick=async ()=>{ const id=+b.dataset.ssave;
      const tr=b.closest("tr");
      const category=tr.querySelector("input[data-scat]").value;
      const dept_id=tr.querySelector("select[data-sdept]").value;
      const name=tr.querySelector("input[data-sname]").value;
      masters=null; await act("/api/admin/section",{id, category, dept_id, name},"所属係を保存しました"); });
    body.querySelectorAll("[data-sdel]").forEach(b=>b.onclick=async ()=>{ const id=+b.dataset.sdel;
      if(!confirm("この所属係を削除しますか")) return;
      masters=null; await act("/api/admin/section/delete",{id},"所属係を削除しました"); });
    $("#ns-add").onclick = async ()=>{
      $("#ns-err").innerHTML = "";
      try {
        await api("/api/admin/section",{category:$("#ns-cat").value, dept_id:ui.secDept, name:$("#ns-name").value});
        toast("所属係を追加しました"); masters=null; await refresh();
      } catch(e){ $("#ns-err").innerHTML = `<div class="notice notice-error">${esc(e.message)}</div>`; toast(e.message); }
    };
  } else if(ui.adminTab==="prereqs"){
    const procById = id => masters.procedures.find(p=>p.id===id);
    const effDeptOf = p => (secByCat(p?.category)?.dept_id || p?.dept_id || "");
    const secNameOf = p => (secByCat(p?.category)?.name || p?.category || "未設定");
    const procMeta = p => p ? `${deptName(effDeptOf(p))} / ${secNameOf(p)}` : "";
    const secsForDept = ui.prDept === "すべて" ? (masters.sections||[]) : (masters.sections||[]).filter(s=>s.dept_id===ui.prDept);
    if(ui.prCat !== "すべて" && !secsForDept.some(s=>s.category===ui.prCat)) ui.prCat = "すべて";
    const matchProc = p => {
      if(!p) return false;
      if(ui.prDept !== "すべて" && effDeptOf(p) !== ui.prDept) return false;
      if(ui.prCat !== "すべて" && (p.category||"") !== ui.prCat) return false;
      return true;
    };
    const filteredProcs = masters.procedures.filter(p=>p.id!=="SEL" && matchProc(p));
    const allProcs = masters.procedures.filter(p=>p.id!=="SEL");
    const filteredPrereqs = masters.prerequisites.filter(pr=>{
      if(ui.prDept === "すべて" && ui.prCat === "すべて") return true;
      return matchProc(procById(pr.procedure_id)) || matchProc(procById(pr.prereq_procedure_id));
    });
    const procOptText = p => `${p.name}（${procMeta(p)}）`;
    const ed = ui.prEdit;
    const catOptsForDept = (deptId, curCat) => {
      const secs = (masters.sections||[]).filter(s=>s.dept_id===deptId);
      let opts = secs.map(s=>`<option value="${esc(s.category)}" ${s.category===curCat?"selected":""}>${esc(s.name)}（${esc(s.category)}）</option>`).join("");
      if(curCat && !secs.some(s=>s.category===curCat)) opts = `<option value="${esc(curCat)}" selected>（未一致: ${esc(curCat)}）</option>` + opts;
      if(!opts) opts = `<option value="">（この課に係がありません）</option>`;
      return opts;
    };
    const editorHtml = ed ? `<div id="prereq-editor" class="card" style="border:2px solid #0017c1;background:#eef6ff;margin:12px 0">
      <h3 style="margin-top:0">前提データの修正（手続きと担当課・担当係を直接修正できます）</h3>
      <div class="card" style="background:#fff;margin:8px 0">
        <div style="font-weight:bold;margin-bottom:6px">① 先に行う前提手続き</div>
        <div class="row">
          <label style="margin:0">手続き <select id="pe-pre">${allProcs.map(p=>`<option value="${esc(p.id)}" ${p.id===ed.preid?"selected":""}>${esc(procOptText(p))}</option>`).join("")}</select></label>
          <label style="margin:0">担当課 <select id="pe-pre-dept">${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ed.preDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
          <label style="margin:0">担当係 <select id="pe-pre-cat">${catOptsForDept(ed.preDept, ed.preCat)}</select></label>
        </div>
      </div>
      <div class="card" style="background:#fff;margin:8px 0">
        <div style="font-weight:bold;margin-bottom:6px">② その後の手続き</div>
        <div class="row">
          <label style="margin:0">手続き <select id="pe-proc">${allProcs.map(p=>`<option value="${esc(p.id)}" ${p.id===ed.pid?"selected":""}>${esc(procOptText(p))}</option>`).join("")}</select></label>
          <label style="margin:0">担当課 <select id="pe-proc-dept">${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ed.procDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
          <label style="margin:0">担当係 <select id="pe-proc-cat">${catOptsForDept(ed.procDept, ed.procCat)}</select></label>
        </div>
      </div>
      <div class="row" style="margin:8px 0">
        <label style="margin:0">種別 <select id="pe-type"><option ${ed.type==="必須"?"selected":""}>必須</option><option ${ed.type==="先が望ましい"?"selected":""}>先が望ましい</option></select></label>
        <label style="margin:0">文面（案内メモ） <input type="text" id="pe-note" value="${esc(ed.note||"")}" style="min-width:280px"></label>
      </div>
      <div class="row">
        <button class="btn-main" id="pe-save">変更を保存する</button>
        <button class="btn-sub" id="pe-cancel">やめる</button>
      </div>
    </div>` : "";
    const listFilterBarHtml = `<div class="row" style="margin:10px 0">
      <label style="margin:0">課名で絞る <select id="pr-f-dept"><option value="すべて">すべての課</option>${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ui.prDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
    </div>`;
    const addFilterBarHtml = `<div class="row" style="margin:10px 0">
      <label style="margin:0">課名で絞る <select id="pr-f-dept"><option value="すべて">すべての課</option>${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===ui.prDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
      <label style="margin:0">係名で絞る <select id="pr-f-cat"><option value="すべて">すべての係</option>${secsForDept.map(s=>`<option value="${esc(s.category)}" ${s.category===ui.prCat?"selected":""}>${esc(s.name)}（${esc(s.category)}）</option>`).join("")}</select></label>
    </div>`;
    const addHtml = `<h3>新しい前提データを追加</h3>
    ${addFilterBarHtml}
    <div class="card">
      <div class="row" style="margin-bottom:8px">
        <label style="margin:0">手続き <select id="pr-proc" class="prereq-sel" style="max-width:420px">${filteredProcs.map(p=>`<option value="${esc(p.id)}">${esc(procOptText(p))}</option>`).join("")}</select></label>
      </div>
      <div class="row" style="margin-bottom:8px">
        <label style="margin:0">前提となる手続き <select id="pr-pre" class="prereq-sel" style="max-width:420px">${allProcs.map(p=>`<option value="${esc(p.id)}">${esc(procOptText(p))}</option>`).join("")}</select></label>
      </div>
      <div class="row" style="margin-bottom:8px">
        <label style="margin:0">種別 <select id="pr-type"><option>必須</option><option>先が望ましい</option></select></label>
        <label style="margin:0">文面（案内メモ） <input type="text" id="pr-note" placeholder="案内メモ（任意）" style="min-width:240px"></label>
      </div>
      <button class="btn-main" id="pr-save">追加する</button>
    </div>`;
    const listHtml = `<h3>登録されている前提データの修正・削除（${filteredPrereqs.length}件）</h3>
    ${listFilterBarHtml}
    ${editorHtml}
    ${filteredPrereqs.length ? `<table class="prereq-table"><tr><th>① 先に行う前提手続き</th><th>② その後の手続き</th><th>種別</th><th>文面</th><th></th></tr>
    ${filteredPrereqs.map(pr=>{
      const p1 = procById(pr.procedure_id), p2 = procById(pr.prereq_procedure_id);
      return `<tr>
        <td><strong>${esc(p2?.name||pr.prereq_procedure_id)}</strong> <span class="muted">（${esc(procMeta(p2))}）</span></td>
        <td><strong>${esc(p1?.name||pr.procedure_id)}</strong> <span class="muted">（${esc(procMeta(p1))}）</span></td>
        <td class="nowrap">${esc(pr.type)}</td>
        <td><span class="muted">${esc(pr.note||"―")}</span></td>
        <td class="nowrap"><button class="btn-sub" data-predit data-pid="${esc(pr.procedure_id)}" data-preid="${esc(pr.prereq_procedure_id)}" style="min-height:36px;padding:4px 10px">修正</button> <button class="btn-danger-sub" data-prdel data-pid="${esc(pr.procedure_id)}" data-preid="${esc(pr.prereq_procedure_id)}" style="min-height:36px;padding:4px 10px">削除</button></td>
      </tr>`;
    }).join("")}</table>` : `<p class="muted">条件に合う前提データはありません</p>`}`;
    body.innerHTML = `<div class="row" style="margin-bottom:12px">
      <button class="btn-${ui.prMode==="list"?"main":"sub"}" data-prmode="list">登録済みの修正・削除（${masters.prerequisites.length}件）</button>
      <button class="btn-${ui.prMode==="add"?"main":"sub"}" data-prmode="add">新しい前提データを追加</button>
    </div>` + (ui.prMode === "add" ? addHtml : listHtml);
    body.querySelectorAll("[data-prmode]").forEach(b=>b.onclick=()=>{ ui.prMode=b.dataset.prmode; ui.prEdit=null; ui.prCat="すべて"; renderAdmin(); });
    $("#pr-f-dept").onchange = e => { ui.prDept = e.target.value; ui.prCat = "すべて"; renderAdmin(); };
    if($("#pr-f-cat")) $("#pr-f-cat").onchange = e => { ui.prCat = e.target.value; renderAdmin(); };
    if($("#pr-save")) $("#pr-save").onclick = async ()=>{
      if(!$("#pr-proc").value || !$("#pr-pre").value){ toast("手続きを選んでください"); return; }
      masters=null;
      await act("/api/admin/prereq",{procedure_id:$("#pr-proc").value, prereq_procedure_id:$("#pr-pre").value, type:$("#pr-type").value, note:$("#pr-note").value},"前提データを追加しました");
    };
    body.querySelectorAll("[data-predit]").forEach(b=>b.onclick=()=>{
      const pr = masters.prerequisites.find(x=>x.procedure_id===b.dataset.pid && x.prereq_procedure_id===b.dataset.preid);
      if(!pr) return;
      const p1 = procById(pr.procedure_id), p2 = procById(pr.prereq_procedure_id);
      ui.prEdit = {
        orig_pid:pr.procedure_id, orig_preid:pr.prereq_procedure_id,
        pid:pr.procedure_id, preid:pr.prereq_procedure_id, type:pr.type, note:pr.note||"",
        preDept: p2?.dept_id || effDeptOf(p2), preCat: p2?.category || "",
        procDept: p1?.dept_id || effDeptOf(p1), procCat: p1?.category || ""
      };
      renderAdmin();
      $("#prereq-editor")?.scrollIntoView({behavior:"smooth", block:"center"});
    });
    if(ed){
      $("#pe-pre").onchange = e => {
        ed.preid = e.target.value;
        const p = procById(ed.preid);
        if(p){ ed.preDept = p.dept_id; ed.preCat = p.category || ""; $("#pe-pre-dept").value = ed.preDept; $("#pe-pre-cat").innerHTML = catOptsForDept(ed.preDept, ed.preCat); }
      };
      $("#pe-pre-dept").onchange = e => { ed.preDept = e.target.value; $("#pe-pre-cat").innerHTML = catOptsForDept(ed.preDept, ""); ed.preCat = $("#pe-pre-cat").value; };
      $("#pe-pre-cat").onchange = e => { ed.preCat = e.target.value; };
      $("#pe-proc").onchange = e => {
        ed.pid = e.target.value;
        const p = procById(ed.pid);
        if(p){ ed.procDept = p.dept_id; ed.procCat = p.category || ""; $("#pe-proc-dept").value = ed.procDept; $("#pe-proc-cat").innerHTML = catOptsForDept(ed.procDept, ed.procCat); }
      };
      $("#pe-proc-dept").onchange = e => { ed.procDept = e.target.value; $("#pe-proc-cat").innerHTML = catOptsForDept(ed.procDept, ""); ed.procCat = $("#pe-proc-cat").value; };
      $("#pe-proc-cat").onchange = e => { ed.procCat = e.target.value; };
      $("#pe-cancel").onclick = () => { ui.prEdit = null; renderAdmin(); };
      $("#pe-save").onclick = async () => {
        const procedure_id = $("#pe-proc").value, prereq_procedure_id = $("#pe-pre").value;
        const preDept = $("#pe-pre-dept").value, preCat = $("#pe-pre-cat").value;
        const procDept = $("#pe-proc-dept").value, procCat = $("#pe-proc-cat").value;
        const type = $("#pe-type").value, note = $("#pe-note").value;
        try {
          const pPre = procById(prereq_procedure_id);
          if(pPre && (preDept !== pPre.dept_id || preCat !== (pPre.category||""))){
            await api("/api/admin/procedure", {procedure_id:pPre.id, name:pPre.name, category:preCat, dept_id:preDept, counter_type:pPre.counter_type});
          }
          const pProc = procById(procedure_id);
          if(pProc && (procDept !== pProc.dept_id || procCat !== (pProc.category||""))){
            await api("/api/admin/procedure", {procedure_id:pProc.id, name:pProc.name, category:procCat, dept_id:procDept, counter_type:pProc.counter_type});
          }
          ui.prEdit = null; masters = null;
          await act("/api/admin/prereq",{orig_procedure_id:ed.orig_pid, orig_prereq_procedure_id:ed.orig_preid, procedure_id, prereq_procedure_id, type, note},"前提データと担当課・係を保存しました");
        } catch(e){ toast(e.message); }
      };
    }
    body.querySelectorAll("[data-prdel]").forEach(b=>b.onclick=async ()=>{
      if(!confirm("この前提データを削除しますか")) return;
      masters=null;
      await act("/api/admin/prereq",{procedure_id:b.dataset.pid, prereq_procedure_id:b.dataset.preid, type:"なし"},"前提データを削除しました");
    });
  } else if(ui.adminTab==="tasks"){
    const fDept = ui.taskDept || "すべて";
    const allTasks = masters.work_tasks || [];
    const list = allTasks.filter(t => fDept === "すべて" || t.dept_id === fDept);
    body.innerHTML = `<h3>業務マスタ（${list.length}件）</h3>
    <div class="card"><div class="row">
      <label style="margin:0">課で絞る <select id="tk-filter"><option value="すべて">すべての課</option>${masters.departments.map(d=>`<option value="${esc(d.id)}" ${d.id===fDept?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
    </div>
    <div class="row" style="margin-top:8px">
      <input id="tk-id" placeholder="業務ID (例: 証明-001)" style="width:140px">
      <select id="tk-dept">${masters.departments.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join("")}</select>
      <input id="tk-name" placeholder="業務名" style="flex:1;min-width:180px">
      <select id="tk-cat">${["発行","交付","申請受付","手続き","相談"].map(c=>`<option value="${c}">${c}</option>`).join("")}</select>
      <button class="btn-main" id="tk-save">追加・更新</button>
    </div></div>
    <table><thead><tr><th>業務ID</th><th>課</th><th>業務名</th><th>区分</th><th>状態</th><th>操作</th></tr></thead><tbody>
      ${list.map(t=>`<tr><td>${esc(t.id)}</td><td>${esc(deptName(t.dept_id))}</td><td>${esc(t.name)}</td><td>${esc(t.category)}</td><td>${t.enabled!==0?"有効":"無効"}</td>
      <td><button class="btn-sub" data-tktoggle="${esc(t.id)}" style="min-height:34px;padding:2px 10px">${t.enabled!==0?"無効化":"有効化"}</button></td></tr>`).join("")}
    </tbody></table>`;
    $("#tk-filter").onchange = e => { ui.taskDept = e.target.value; renderAdmin(); };
    $("#tk-save").onclick = async () => {
      masters = null;
      await act("/api/admin/work-task", {id:$("#tk-id").value, dept_id:$("#tk-dept").value, name:$("#tk-name").value, category:$("#tk-cat").value, enabled:true}, "業務を保存しました");
    };
    body.querySelectorAll("[data-tktoggle]").forEach(b=>b.onclick=async()=>{
      const t = allTasks.find(x=>x.id===b.dataset.tktoggle); if(!t) return;
      masters = null;
      await act("/api/admin/work-task", {id:t.id, dept_id:t.dept_id, name:t.name, category:t.category, procedure_id:t.procedure_id, counter_type:t.counter_type, enabled:t.enabled===0}, "業務の状態を変更しました");
    });
  } else if(ui.adminTab==="csv"){
    const targets = [
      ["departments", "部署マスタ（課ID, 課名）"],
      ["sections", "係マスタ（分野コード, 課ID, 係名）"],
      ["counter_settings", "窓口の受付設定（課ID, 窓口名, 受付状態）"],
      ["reception_purposes", "受付タブレット設定（用件名, 表示順, 案内ルート, 課ID, 窓口名）"],
      ["procedures", "手続きマスタ（手続きID, 手続き名, 分野コード, 課ID, 窓口名, 版）"],
      ["work_tasks", "業務マスタ（業務ID, 課ID, 業務名, 区分, 紐づく手続きID, 窓口名, 有効）"],
      ["prerequisites", "前提データ（手続きID, 前提手続きID, 種別, 案内メモ, 版）"],
      ["calendar_cells", "窓口カレンダー表・曜日別既定（課ID, 窓口名, 曜日, 時間帯, 対応可否, 席数）"],
    ];
    body.innerHTML = `<h3>設定パラメータの CSV 出力／取込</h3>
    <p class="muted">1種類ずつ CSV（UTF-8 BOM付き）で出力して Excel 等で編集し、そのまま取り込めます（UTF-8 / Shift-JIS 両対応、来庁ログには影響しません）。</p>
    <div class="card">
      <div class="row" style="margin-bottom:12px">
        <label style="margin:0">対象 <select id="csv-target">${targets.map(([k,l])=>`<option value="${k}">${esc(l)}</option>`).join("")}</select></label>
        <button class="btn-main" id="csv-export">CSV出力（ダウンロード）</button>
      </div>
      <div class="row">
        <input type="file" id="csv-file" accept=".csv,text/csv" style="display:none">
        <label for="csv-file" class="file-label-btn">CSVファイルを選ぶ</label>
        <span id="csv-fname" class="muted">未選択</span>
        <button class="btn-sub" id="csv-import">選択したCSVを取り込む</button>
      </div>
      <div id="csv-result" style="margin-top:10px">${ui.csvResult ? `<div class="notice ${ui.csvResult.ok?"notice-ok":"notice-error"}">${esc(ui.csvResult.msg)}</div>` : `<span class="muted">（まだ取り込みは実行されていません）</span>`}</div>
    </div>`;
    const setCsvRes = (ok, msg) => {
      ui.csvResult = {ok, msg};
      const el = $("#csv-result");
      if(el) el.innerHTML = `<div class="notice ${ok?"notice-ok":"notice-error"}">${esc(msg)}</div>`;
    };
    $("#csv-file").onchange = () => { const f = $("#csv-file").files[0]; $("#csv-fname").textContent = f ? f.name : "未選択"; };
    $("#csv-export").onclick = () => {
      const t = $("#csv-target").value;
      location.href = `/api/admin/config/export.csv?target=${encodeURIComponent(t)}&token=${encodeURIComponent(ui.token)}`;
    };
    $("#csv-import").onclick = async () => {
      const f = $("#csv-file").files[0];
      if(!f){ const m = "CSVファイルを選んでください"; setCsvRes(false, m); toast(m); return; }
      const t = $("#csv-target").value;
      if(!confirm(`「${t}」の設定をアップロードしたCSVの内容で置き換えますか？`)) return;
      const buf = await f.arrayBuffer();
      let text = "";
      try { text = new TextDecoder("utf-8", {fatal: true}).decode(buf); }
      catch { text = new TextDecoder("shift_jis").decode(buf); }
      masters = null;
      try {
        const res = await api("/api/admin/config/import.csv", {target: t, csv_text: text});
        const msg = `CSVを取り込みました（対象: ${t} / ${res.count}件）`;
        setCsvRes(true, msg);
        toast(msg);
        await refresh();
      } catch(e) {
        const msg = `CSV取込エラー: ${e.message || "内容を確認してください"}`;
        setCsvRes(false, msg);
        toast(msg);
      }
    };
  }
}
function renderDashboardPage(){
  main.innerHTML = `<div id="db-page-body"></div>`;
  renderDashboard($("#db-page-body"));
}

function renderDashboard(body){
  const t = core_today();
  const grans = [
    ["hour", "時間ごと"],
    ["day", "1日ごと"],
    ["week", "1週間ごと"],
    ["month", "1か月ごと"],
    ["quarter", "3か月ごと"],
    ["half", "6か月ごと"],
    ["year", "1年ごと"],
  ];
  const calcPresetStart = (todayStr, gran) => {
    if(gran === "hour" || gran === "day") return todayStr;
    const [y, m, day] = todayStr.split("-").map(Number);
    const fmtD = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
    if(gran === "week"){
      const d = new Date(y, m - 1, day - 6);
      return fmtD(d);
    }
    const backMonths = {month: 1, quarter: 3, half: 6, year: 12}[gran] || 0;
    const targetMonthLast = new Date(y, m - backMonths, 0).getDate();
    const d = new Date(y, m - 1 - backMonths, Math.min(day, targetMonthLast));
    return fmtD(d);
  };
  let curGran = "hour";
  body.innerHTML = `<h2>ボトルネック可視化ダッシュボード</h2>
  <div class="cat-pills" style="margin-bottom:10px" id="db-gran-bar">
    ${grans.map(([k, lbl]) => `<button class="pill-btn ${k===curGran?"active":""}" data-gran="${k}">${lbl}</button>`).join("")}
  </div>
  <div class="row" style="margin-bottom:12px">
    <label style="margin:0">開始日 <input type="date" id="db-from" value="${t}"></label>
    <label style="margin:0">終了日 <input type="date" id="db-to" value="${t}"></label>
    <label style="margin:0">課 <select id="db-dept"><option value="">すべて</option></select></label>
    <label style="margin:0">並び順 <select id="db-sort">
      <option value="total_minutes">総負荷（分）順</option>
      <option value="avg_wait">平均待ち時間順</option>
      <option value="avg_proc">平均対応時間順</option>
      <option value="max_proc">最大対応時間順</option>
      <option value="count">完了件数順</option>
    </select></label>
    <button class="btn-main" id="db-run">集計する</button>
    <label style="margin:0;display:flex;align-items:center;gap:4px"><input type="checkbox" id="db-auto" checked style="min-height:auto"> 10秒自動更新</label>
    <a id="db-csv" href="#">サマリーCSV出力</a>
  </div>
  <div id="db-out"></div>`;
  let lastData = null;
  const fmt = v => (v === null || v === undefined) ? "―" : (v >= 0 && v < 1 ? "1分未満" : `${Math.round(v)}分`);
  const draw = () => {
    if(!lastData) return;
    const s = lastData.summary;
    const out = $("#db-out");
    const rtProcs = lastData.realtime_procedures || [];
    if(s.visits === 0 && s.orders_done === 0 && rtProcs.length === 0){
      out.innerHTML = `<div class="notice notice-info">この期間の記録はありません（0件）</div>`;
      return;
    }
    const deptFilter = $("#db-dept").value;
    const sortKey = $("#db-sort").value;
    const rtFiltered = rtProcs.filter(r => !deptFilter || r.dept_id === deptFilter);
    const procs = (lastData.by_procedure || [])
      .filter(r => !deptFilter || r.dept_id === deptFilter)
      .slice()
      .sort((a, b) => (b[sortKey] || 0) - (a[sortKey] || 0));
    const maxRowTotal = Math.max(1, ...procs.map(r => (r.avg_wait || 0) + (r.avg_proc || 0) + (r.avg_back || 0)));
    const maxDeptTotal = Math.max(1, ...(lastData.by_dept || []).map(d => d.total_minutes || 0));
    const maxBandWait = Math.max(1, ...(lastData.by_band || []).map(b => b.avg_wait || 0));
    const journeys = (lastData.visit_journeys || []).filter(j => !deptFilter || (j.steps || []).some(st => st.dept_id === deptFilter));
    const bh = lastData.business_hours || {start: "08:30", end: "17:15"};
    const ratioNote = (s.stay_wait_pct !== null && s.stay_wait_pct !== undefined) ? `<div class="muted" style="font-size:13px">待ち ${s.stay_wait_pct}% ／ 手続き ${s.stay_proc_pct}%</div>` : "";

    out.innerHTML = `
      <div class="muted" style="margin-bottom:6px">※ 上段KPIは<strong>完了した手続き・訪問</strong>の集計です（現在進行中・不在の人数や経過時間は下の「リアルタイム詰まり状況」「課別 進捗」に表示されます）。</div>
      <div class="kpi-grid">
        <div class="kpi-card"><div class="muted">来庁数 / 完了手続き数</div><div class="kpi-val">${s.visits} 件 / ${s.orders_done} 件</div></div>
        <div class="kpi-card"><div class="muted nowrap">平均在庁 / 最大在庁</div><div class="kpi-val">${fmt(s.avg_stay_minutes)} / ${fmt(s.max_stay_minutes)}</div>${ratioNote}</div>
        <div class="kpi-card"><div class="muted">平均待ち / 最大待ち</div><div class="kpi-val">${fmt(s.avg_wait_minutes)} / ${fmt(s.max_wait_minutes)}</div></div>
        <div class="kpi-card"><div class="muted"><span class="nowrap">平均実対応</span> / <span class="nowrap">平均バックオフィス</span></div><div class="kpi-val">${fmt(s.avg_proc_minutes)} / ${fmt(s.avg_back_minutes)}</div></div>
        <div class="kpi-card"><div class="muted">平均つなぎ時間 / 不在件数</div><div class="kpi-val">${fmt(s.avg_gap_minutes)} / ${s.absent_count} 件</div></div>
      </div>

      ${(() => {
        const pd = (lastData.prev_day_summary || []).filter(x => !deptFilter || x.dept_id === deptFilter);
        if(!pd.length) return "";
        return `<h4>前日未完了の窓口別サマリー（日替わり締め記録）</h4>
        <table>
          <thead><tr><th>課名</th><th>窓口名</th><th>最終日</th><th>未完了人数</th><th>件数</th><th>内訳（残った状態別）</th><th>最長待ち</th></tr></thead>
          <tbody>
            ${pd.map(x => `<tr>
              <td>${esc(deptName(x.dept_id))}</td>
              <td>${esc(x.counter_type)}</td>
              <td>${esc(x.last_date)}</td>
              <td><b>${x.visitors} 人</b></td>
              <td>${x.orders} 件</td>
              <td>${esc(Object.entries(x.counts_by_status||{}).map(([st,c])=>`${word(st)}のまま ${c}件`).join(" ／ "))}</td>
              <td>${fmt(x.max_wait_min)}</td>
            </tr>`).join("")}
          </tbody>
        </table>`;
      })()}

      <h4>リアルタイム詰まり状況（今この瞬間、時間がかかっている手続き）</h4>
      ${rtFiltered.length === 0 ? `<div class="notice notice-ok">現在、待機中・対応中の手続きはありません。</div>` : `
      <table>
        <thead><tr><th>課名</th><th>手続き名</th><th>待機人数</th><th>対応中人数</th><th>現在の平均待ち</th><th>現在の最長待ち</th><th>現在の最長対応</th></tr></thead>
        <tbody>
          ${rtFiltered.map(r => {
            const warn = Math.max(r.current_max_wait || 0, r.current_max_active || 0) >= 15;
            return `<tr${warn ? ' class="row-warn"' : ''}>
              <td>${esc(deptName(r.dept_id))}</td>
              <td><b>${esc(r.procedure_name)}</b></td>
              <td>${r.waiting_count} 人</td>
              <td>${r.active_count} 人</td>
              <td>${fmt(r.current_avg_wait)}</td>
              <td><b>${fmt(r.current_max_wait)}</b></td>
              <td><b>${fmt(r.current_max_active)}</b></td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>`}

      <h4>課別 進捗・負荷バランス（来庁・終了・待機・現在の待ち時間）</h4>
      <div class="dept-load-list">
        ${(lastData.by_dept || []).map(d => {
          const wPct = (d.total_wait / maxDeptTotal * 100).toFixed(1);
          const pPct = (d.total_proc / maxDeptTotal * 100).toFixed(1);
          const bPct = (d.total_back / maxDeptTotal * 100).toFixed(1);
          return `<div class="card" style="margin:6px 0;padding:10px 14px">
            <div class="row" style="justify-content:space-between;margin-bottom:4px">
              <strong>${esc(deptName(d.dept_id))}</strong>
              <span>期間実績: 来庁 <b>${d.visitors_total}</b>人 ／ 終了 <b>${d.visitors_done}</b>人</span>
            </div>
            <div style="margin-bottom:6px;font-size:14px">現在: <span class="badge">待機 ${d.waiting_visitors ?? d.waiting_now}人（${d.waiting_now}件）</span> <span class="badge">対応中 ${d.active_visitors ?? d.active_now}人（${d.active_now}件）</span> ／ 現在の平均待ち <b>${fmt(d.current_avg_wait)}</b>（最長 ${fmt(d.current_max_wait)}）</div>
            ${d.total_minutes > 0 ? `<div class="db-bar" style="height:18px"><span style="width:${wPct}%;background:#2f6feb"></span><span style="width:${pPct}%;background:#00875f"></span><span style="width:${bPct}%;background:#d97706"></span></div>` : `<div class="muted" style="font-size:13px">完了実績なし（集計待ち）</div>`}
            <div class="muted" style="margin-top:4px">完了手続き ${d.count}件 ／ 総負荷 ${fmt(d.total_minutes)}（実績平均待ち ${fmt(d.avg_wait)}・対応 ${fmt(d.avg_proc)}）</div>
          </div>`;
        }).join("")}
      </div>

      <h4>業務別 処理時間ランキング（区間集計・未設定含む）</h4>
      ${(lastData.by_task || []).length === 0 ? `<div class="muted">業務区間の記録はまだありません</div>` : `
      <table>
        <thead><tr><th>業務名</th><th>件数</th><th>合計時間</th><th>平均時間</th><th>最大時間</th></tr></thead>
        <tbody>
          ${(lastData.by_task || []).map(t => `<tr${t.task_name==="未設定"?' style="background:#fffdf7"':''}>
            <td><b>${esc(t.task_name)}</b></td>
            <td>${t.count} 件</td>
            <td>${fmt(t.total_minutes)}</td>
            <td>${fmt(t.avg_minutes)}</td>
            <td>${fmt(t.max_minutes)}</td>
          </tr>`).join("")}
        </tbody>
      </table>`}

      <h4>課 × 手続き ボトルネックランキング（完了実績）</h4>
      <div class="db-legend">
        <span><i class="leg-dot" style="background:#2f6feb"></i>待ち時間</span>
        <span><i class="leg-dot" style="background:#00875f"></i>実対応時間</span>
        <span><i class="leg-dot" style="background:#d97706"></i>バックオフィス時間</span>
      </div>
      <table>
        <thead><tr><th>課名</th><th>手続き名</th><th>件数</th><th>平均待ち</th><th>平均対応</th><th>バックオフィス</th><th>最大対応</th><th>不在</th><th>総負荷</th><th>時間内訳バー</th></tr></thead>
        <tbody>
          ${procs.map(r => {
            const wPct = ((r.avg_wait || 0) / maxRowTotal * 100).toFixed(1);
            const pPct = ((r.avg_proc || 0) / maxRowTotal * 100).toFixed(1);
            const bPct = ((r.avg_back || 0) / maxRowTotal * 100).toFixed(1);
            return `<tr>
              <td>${esc(deptName(r.dept_id))}</td>
              <td>${esc(r.procedure_name)}</td>
              <td>${r.count}</td>
              <td>${fmt(r.avg_wait)}</td>
              <td>${fmt(r.avg_proc)}</td>
              <td>${fmt(r.avg_back)}</td>
              <td>${fmt(r.max_proc)}</td>
              <td>${r.absent_count}</td>
              <td><b>${fmt(r.total_minutes)}</b></td>
              <td style="min-width:140px">${(r.avg_wait + r.avg_proc + r.avg_back) > 0 ? `<div class="db-bar"><span style="width:${wPct}%;background:#2f6feb"></span><span style="width:${pPct}%;background:#00875f"></span><span style="width:${bPct}%;background:#d97706"></span></div>` : `<span class="muted">―</span>`}</td>
            </tr>`;
          }).join("") || `<tr><td colspan="10">該当データがありません</td></tr>`}
        </tbody>
      </table>

      <h4>期間別・時間別 滞在内訳の推移（色分け：初回待ち・つなぎ・対応・バックオフィス）</h4>
      <div class="db-legend">
        <span><i class="leg-dot" style="background:#2f6feb"></i>初回待ち</span>
        <span><i class="leg-dot" style="background:#60a5fa"></i>つなぎ待ち</span>
        <span><i class="leg-dot" style="background:#00875f"></i>手続き対応</span>
        <span><i class="leg-dot" style="background:#d97706"></i>バックオフィス</span>
      </div>
      ${(() => {
        const tr = lastData.trend || [];
        if(tr.length === 0) return `<div class="notice notice-info">集計対象のデータはありません</div>`;
        const maxTr = Math.max(0.1, ...tr.map(b => b.total || 0));
        return tr.map(b => {
          const w1 = (b.initial_wait / maxTr * 100).toFixed(1);
          const w2 = (b.gap_wait / maxTr * 100).toFixed(1);
          const pr = (b.proc / maxTr * 100).toFixed(1);
          const bk = (b.back / maxTr * 100).toFixed(1);
          const tip = `初回待ち ${fmt(b.initial_wait)} / つなぎ ${fmt(b.gap_wait)} / 対応 ${fmt(b.proc)} / バックオフィス ${fmt(b.back)}`;
          return `<div class="card" style="margin:4px 0;padding:8px 12px">
            <div class="row" style="justify-content:space-between;margin-bottom:4px">
              <strong>${esc(b.label)}（${b.visits}件）</strong>
              <span>待ち <b>${b.wait_pct}%</b> ／ 手続き <b>${b.proc_pct}%</b> <span class="muted">（計 ${fmt(b.total)}）</span></span>
            </div>
            <div class="db-bar" style="height:18px" title="${esc(tip)}"><span style="width:${w1}%;background:#2f6feb"></span><span style="width:${w2}%;background:#60a5fa"></span><span style="width:${pr}%;background:#00875f"></span><span style="width:${bk}%;background:#d97706"></span></div>
          </div>`;
        }).join("");
      })()}

      <h4>時間帯別 混雑・遅延ヒートマップ（営業時間 ${esc(bh.start)}〜${esc(bh.end)} ＋ 時間外）</h4>
      <div class="muted" style="font-size:13px;margin-bottom:4px">※ 完了した手続きを時間帯別に集計しています（未完了・進行中の件数も併記）。</div>
      <div class="heatmap-grid">
        ${(lastData.by_band || []).map(b => {
          const totalC = b.count + (b.open_count || 0);
          const ratio = b.count === 0 ? 0 : (b.avg_wait / maxBandWait);
          const lvl = totalC === 0 ? 0 : (b.count === 0 ? 1 : (ratio >= 0.75 ? 3 : ratio >= 0.4 ? 2 : 1));
          return `<div class="heatmap-card heat-${lvl}">
            <div style="font-weight:bold">${esc(b.band)}</div>
            <div>${b.count} 件${b.open_count ? ` <span class="muted">(進行中 ${b.open_count}件)</span>` : ""}</div>
            <div class="muted">待ち ${fmt(b.avg_wait)}</div>
          </div>`;
        }).join("")}
      </div>

      <h4>カレンダー予約枠 × 実績負荷（完了分の集計）</h4>
      ${(() => {
        const cs = lastData.calendar_slots || {slots: [], out_of_hours: []};
        const slots = (cs.slots || []).filter(r => !deptFilter || r.dept_id === deptFilter);
        const ooh = (cs.out_of_hours || []).filter(r => !deptFilter || r.dept_id === deptFilter);
        return `
          ${slots.length === 0 ? `<div class="muted">通常予約枠内の記録はありません</div>` : `
          <table>
            <thead><tr><th>課名</th><th>窓口名</th><th>時間枠</th><th>席数(供給分)</th><th>到着/完了/持越</th><th>平均待ち</th><th>対応+バックオフィス</th><th>負荷率</th></tr></thead>
            <tbody>
              ${slots.map(r => {
                const pending = (r.completed === 0 && r.arrivals > 0);
                const zeroLoad = (!pending && r.load_rate_pct === 0);
                const bg = (pending || zeroLoad) ? "#555" : (r.load_rate_pct >= 100 ? "#b42318" : (r.load_rate_pct >= 70 ? "#d97706" : "#00875f"));
                const lbl = pending ? `集計待ち（進行中 ${r.arrivals}件）` : (zeroLoad ? "0%（1分未満）" : `${r.load_rate_pct}%`);
                return `<tr${!pending && r.load_rate_pct >= 100 ? ' class="row-warn"' : ''}>
                  <td>${esc(deptName(r.dept_id))}</td>
                  <td>${esc(r.counter_type)}</td>
                  <td><b>${esc(r.band)}</b></td>
                  <td>${r.seats_avg}席 (${r.capacity_min}分)</td>
                  <td>${r.arrivals} / ${r.completed} / ${r.carryover}</td>
                  <td>${fmt(r.avg_wait)}</td>
                  <td>${fmt(r.proc_min)} + ${fmt(r.back_min)}</td>
                  <td><span class="badge" style="background:${bg};color:#fff;border-color:${bg}">${lbl}</span></td>
                </tr>`;
              }).join("")}
            </tbody>
          </table>`}
          <h5 style="margin:12px 0 4px">時間外（特別扱い：営業時間外・休み枠・0席・受付停止）</h5>
          ${ooh.length === 0 ? `<div class="muted">時間外・休み枠の受付はありません</div>` : `
          <table>
            <thead><tr><th>課名</th><th>窓口名</th><th>到着</th><th>特別対応(完了)</th><th>見送り</th><th>平均待ち</th><th>対応時間</th><th>バックオフィス</th></tr></thead>
            <tbody>
              ${ooh.map(r => `<tr>
                <td>${esc(deptName(r.dept_id))}</td>
                <td>${esc(r.counter_type)}</td>
                <td>${r.arrivals}件</td>
                <td>${r.approved || r.completed}件 (${r.completed}完了)</td>
                <td>${r.declined || 0}件</td>
                <td>${fmt(r.avg_wait)}</td>
                <td>${fmt(r.proc_min)}</td>
                <td>${fmt(r.back_min)}</td>
              </tr>`).join("")}
            </tbody>
          </table>`}
        `;
      })()}

      <h4>来庁者ごとの滞在時間内訳（人の動き：待ち vs つなぎ vs 対応）</h4>
      <div class="db-legend">
        <span><i class="leg-dot" style="background:#2f6feb"></i>初回待ち</span>
        <span><i class="leg-dot" style="background:#60a5fa"></i>つなぎ待ち</span>
        <span><i class="leg-dot" style="background:#00875f"></i>手続き対応</span>
        <span><i class="leg-dot" style="background:#d97706"></i>バックオフィス</span>
      </div>
      ${journeys.length === 0 ? `<div class="notice notice-info">該当する来庁記録はありません</div>` : journeys.map(j => {
        const denom = Math.max(0.1, j.stay_min || 0);
        const w1 = (j.initial_wait_min / denom * 100).toFixed(1);
        const w2 = (j.gap_wait_min / denom * 100).toFixed(1);
        const pr = (j.proc_total_min / denom * 100).toFixed(1);
        const bk = (j.back_total_min / denom * 100).toFixed(1);
        const flow = (j.steps || []).map((st, i) => `${i > 0 ? `<span class="muted"> → つなぎ${fmt(st.gap_from_prev_min)} → </span>` : ""}<span class="badge">${esc(deptName(st.dept_id))}: ${esc(st.procedure_name)}（${i === 0 ? `待${fmt(st.wait_min)}/` : ""}対応${fmt(st.proc_min)}）</span>`).join("");
        return `<div class="card" style="margin:6px 0;padding:10px 14px">
          <div class="row" style="justify-content:space-between;margin-bottom:6px">
            <span><strong>${j.number}番</strong> ${badge(j.status)}${j.has_absent?` ${badge("不在保留")}`:""}${j.has_hold?` ${badge("保留")}`:""} <b>在庁 ${fmt(j.stay_min)}</b>（待ち割合 <b>${j.wait_ratio_pct}%</b>）</span>
            <span class="muted">初回待ち ${fmt(j.initial_wait_min)} / つなぎ ${fmt(j.gap_wait_min)} / 対応 ${fmt(j.proc_total_min)} / バックオフィス ${fmt(j.back_total_min)}</span>
          </div>
          <div class="db-bar" style="height:14px;margin-bottom:6px"><span style="width:${w1}%;background:#2f6feb"></span><span style="width:${w2}%;background:#60a5fa"></span><span style="width:${pr}%;background:#00875f"></span><span style="width:${bk}%;background:#d97706"></span></div>
          <div style="font-size:13px;line-height:1.8">${flow}</div>
        </div>`;
      }).join("")}`;
  };
  const load = async () => {
    if(!$("#db-from")) return;
    const f = $("#db-from").value, to = $("#db-to").value;
    const deptVal = $("#db-dept") ? $("#db-dept").value : "";
    $("#db-csv").href = `/api/dashboard/export.csv?from=${f}&to=${to}&dept_id=${encodeURIComponent(deptVal)}`;
    lastData = await api(`/api/dashboard?from=${f}&to=${to}&granularity=${encodeURIComponent(curGran)}&dept_id=${encodeURIComponent(deptVal)}`);
    if(!$("#db-dept")) return;
    const depts = lastData.depts || [...new Set((lastData.by_dept || []).map(d => d.dept_id))];
    $("#db-dept").innerHTML = `<option value="">すべて</option>` + depts.map(d => `<option value="${esc(d)}"${d===deptVal?" selected":""}>${esc(deptName(d))}</option>`).join("");
    draw();
  };
  body.querySelectorAll("[data-gran]").forEach(btn => btn.onclick = () => {
    curGran = btn.dataset.gran;
    body.querySelectorAll("[data-gran]").forEach(x => x.classList.toggle("active", x === btn));
    const endStr = core_today();
    $("#db-from").value = calcPresetStart(endStr, curGran);
    $("#db-to").value = endStr;
    load();
  });
  $("#db-run").onclick = load;
  $("#db-dept").onchange = load;
  $("#db-sort").onchange = draw;
  if(window._dbTimer){ clearInterval(window._dbTimer); window._dbTimer = null; }
  window._dbTimer = setInterval(()=>{ if($("#db-auto") && $("#db-auto").checked) load(); }, 10000);
  load();
}

function core_today(){ return state?.date || new Date().toLocaleDateString("sv-SE"); }

refresh();
setInterval(()=>{ if(!role || (role.kind!=="admin" && role.kind!=="dashboard")) refresh(); }, 3000);
