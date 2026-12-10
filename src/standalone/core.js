// 単独版の中核: サーバー版 core.py の JavaScript 移植（状態はブラウザ内に持つ）
const BANDS = ["8:30","9:00","9:30","10:00","10:30","11:00","11:30","12:00","12:30","13:00","13:30","14:00","14:30","15:00","15:30","16:00","16:30","17:00"];
const GENERAL_DEPT = "住民課", GENERAL_COUNTER = "総合窓口", SEL_PROC = "SEL";
const LS_KEY = "fd_demo_db_v1";
let DB = null;

function nowIso(){ return new Date().toISOString(); }
function todayStr(){ return new Date().toLocaleDateString("sv-SE"); }
function bandOf(d){ const m = d.getHours()*60 + d.getMinutes(); const start = 8*60+30; if(m < start) return BANDS[0]; const i = Math.floor((m-start)/30); return BANDS[Math.min(i, BANDS.length-1)]; }
function save(){ localStorage.setItem(LS_KEY, JSON.stringify(DB)); }
function load(){
  const raw = localStorage.getItem(LS_KEY);
  if(raw){ DB = JSON.parse(raw); return; }
  DB = { visits:[], orders:[], events:[], seat_states:{}, settings:{},
         procedures: FD_DATA.procedures, life_events: FD_DATA.life_events, conditions: FD_DATA.conditions,
         prerequisites: FD_DATA.prerequisites, departments: FD_DATA.departments, calendar_cells: [] };
  for(const dept of Object.keys(FD_DATA.counters)) for(const ct of FD_DATA.counters[dept])
    for(let wd=0; wd<7; wd++) for(const band of BANDS)
      DB.calendar_cells.push({dept_id:dept, counter_type:ct, weekday:wd, band, date:'', available: wd<=4 ? 1:0, seats:1});
  DB.nextVisit = 1; DB.nextOrder = 1; DB.nextEvent = 1;
  save();
}
function ev(visit_id, order_id, kind, detail){ DB.events.push({id: DB.nextEvent++, visit_id, order_id, kind, detail: detail||null, at: nowIso()}); }
const findOrder = id => DB.orders.find(o=>o.id===id);
const findVisit = id => DB.visits.find(v=>v.id===id);
const findProc = id => DB.procedures.find(p=>p.id===id);

function createOrder(visit_id, proc_id, proc_name, dept_id, counter_type, prereq_type, prereq_order_id){
  const key = DB.orders.reduce((m,o)=>Math.max(m,o.queue_key), 0) + 1;
  const o = { id: DB.nextOrder++, visit_id, procedure_id: proc_id, procedure_name: proc_name, dept_id, counter_type,
              seat_no: null, prereq_type: prereq_type||"なし", prereq_order_id: prereq_order_id||null,
              status: "待機中", wait_since: nowIso(), queue_key: key, created_at: nowIso() };
  DB.orders.push(o); ev(visit_id, o.id, "作成", proc_name); return o;
}
function createVisit(purposes, proxy){
  const date = todayStr();
  const number = DB.visits.filter(v=>v.date===date).reduce((m,v)=>Math.max(m,v.number),0) + 1;
  const v = { id: DB.nextVisit++, number, date, created_at: nowIso(), purposes, proxy: proxy?1:0, status: "受付済み" };
  DB.visits.push(v); ev(v.id, null, "目的タップ", purposes.join("・"));
  createOrder(v.id, SEL_PROC, "選定", GENERAL_DEPT, GENERAL_COUNTER, "なし", null);
  autoCallAll(); save();
  return { visit_id: v.id, number };
}
function linkPrereq(visit_id, proc_id){
  for(const r of DB.prerequisites.filter(r=>r.procedure_id===proc_id)){
    if(r.type==="なし") continue;
    const t = DB.orders.find(o=>o.visit_id===visit_id && o.procedure_id===r.prereq_procedure_id && !["対応済み","処理キャンセル"].includes(o.status));
    if(t) return [r.type, t.id];
  }
  return ["なし", null];
}
function issueOrders(visit_id, procedure_ids){
  const sel = DB.orders.find(o=>o.visit_id===visit_id && o.procedure_id===SEL_PROC);
  const created = [];
  for(const pid of procedure_ids){
    const proc = findProc(pid); if(!proc) continue;
    const [t, oid] = linkPrereq(visit_id, pid);
    created.push(createOrder(visit_id, pid, proc.name, proc.dept_id, proc.counter_type, t, oid).id);
  }
  if(sel && ["待機中","呼び出し中","対応中"].includes(sel.status)){
    if(sel.status!=="対応中"){ sel.status="対応中"; ev(visit_id, sel.id, "開始", "選定"); }
    sel.status="対応済み"; sel.seat_no=null; ev(visit_id, sel.id, "終了", "選定");
  }
  const v = findVisit(visit_id); if(v && v.status==="受付済み") v.status="進行中";
  autoCallAll(); save(); return created;
}
function addOrder(visit_id, procedure_id){
  const proc = findProc(procedure_id); if(!proc) throw new Error("手続きが見つかりません");
  const [t, oid] = linkPrereq(visit_id, procedure_id);
  const o = createOrder(visit_id, procedure_id, proc.name, proc.dept_id, proc.counter_type, t, oid);
  autoCallAll(); save(); return o.id;
}
function seatsFor(dept_id, counter_type, at){
  at = at || new Date(); const date = at.toLocaleDateString("sv-SE"); const band = bandOf(at);
  const wd = (at.getDay()+6)%7; // 月曜=0 … 日曜=6（サーバー版と同じ並び）
  let cell = DB.calendar_cells.find(c=>c.dept_id===dept_id && c.counter_type===counter_type && c.date===date && c.band===band)
          || DB.calendar_cells.find(c=>c.dept_id===dept_id && c.counter_type===counter_type && c.date==='' && c.weekday===wd && c.band===band);
  if(!cell || !cell.available) return [];
  const out = [];
  for(let n=1; n<=cell.seats; n++){
    const st = DB.seat_states[`${dept_id}|${counter_type}|${date}|${n}`];
    out.push({ seat_no: n, suspended: st==="休止" });
  }
  return out;
}
function visitBusy(visit_id){ return DB.orders.some(o=>o.visit_id===visit_id && ["呼び出し中","対応中"].includes(o.status)); }
function eligible(dept_id, counter_type){
  return DB.orders.filter(o=>o.dept_id===dept_id && o.counter_type===counter_type && o.status==="待機中")
    .sort((a,b)=>a.queue_key-b.queue_key || a.id-b.id)
    .filter(o=>{
      if(o.prereq_order_id){ const pre = findOrder(o.prereq_order_id); if(o.prereq_type==="必須" && (!pre || pre.status!=="対応済み")) return false; }
      return !visitBusy(o.visit_id);
    });
}
function autoCallAll(){
  const counters = [...new Set(DB.calendar_cells.map(c=>c.dept_id+"|"+c.counter_type))];
  for(const key of counters){
    const [dept_id, counter_type] = key.split("|");
    for(const seat of seatsFor(dept_id, counter_type)){
      if(seat.suspended) continue;
      if(DB.orders.some(o=>o.dept_id===dept_id && o.counter_type===counter_type && o.seat_no===seat.seat_no && ["呼び出し中","対応中"].includes(o.status))) continue;
      const cand = eligible(dept_id, counter_type); if(!cand.length) break;
      const o = cand[0]; o.status="呼び出し中"; o.seat_no=seat.seat_no;
      ev(o.visit_id, o.id, "呼び出し", `${dept_id} ${counter_type} ${seat.seat_no}番窓口`);
    }
  }
}
function startOrder(order_id){ const o=findOrder(order_id); if(!o || o.status!=="呼び出し中") throw new Error("呼び出し中の手続きだけ開始できます"); o.status="対応中"; ev(o.visit_id,o.id,"開始",o.procedure_name); save(); }
function endOrder(order_id){ const o=findOrder(order_id); if(!o || o.status!=="対応中") throw new Error("対応中の手続きだけ終了できます"); o.status="対応済み"; ev(o.visit_id,o.id,"終了",o.procedure_name); const done=checkVisitDone(o.visit_id); autoCallAll(); save(); return {visit_completed: done}; }
function backofficeStart(order_id){ const o=findOrder(order_id); if(!o || o.status!=="対応中") throw new Error("対応中の手続きだけ裏作業にできます"); o.status="裏作業中"; o.seat_no=null; ev(o.visit_id,o.id,"裏作業開始",o.procedure_name); autoCallAll(); save(); }
function backofficeEnd(order_id){ const o=findOrder(order_id); if(!o || o.status!=="裏作業中") throw new Error("裏作業中の手続きだけ戻せます"); const k=DB.orders.filter(x=>x.status==="待機中").reduce((m,x)=>Math.min(m,x.queue_key),1); o.status="待機中"; o.queue_key=k-1; ev(o.visit_id,o.id,"裏作業終了",o.procedure_name); autoCallAll(); save(); }
function markAbsent(order_id){ const o=findOrder(order_id); if(!o || o.status!=="呼び出し中") throw new Error("呼び出し中の手続きだけ不在にできます"); o.status="不在保留"; o.seat_no=null; ev(o.visit_id,o.id,"状態変更","呼び出し不在"); autoCallAll(); save(); }
function recallOrder(order_id){ const o=findOrder(order_id); if(!o || o.status!=="不在保留") throw new Error("呼び出し不在の手続きだけ呼び直せます"); const k=DB.orders.filter(x=>x.dept_id===o.dept_id && x.counter_type===o.counter_type && x.status==="待機中").reduce((m,x)=>Math.min(m,x.queue_key),1); o.status="待機中"; o.queue_key=k-1; o.wait_since=nowIso(); ev(o.visit_id,o.id,"状態変更","再呼び出し"); autoCallAll(); save(); }
function cancelOrderInternal(o, cascade=true){
  o.status="処理キャンセル"; o.seat_no=null; ev(o.visit_id,o.id,"状態変更","処理キャンセル");
  if(cascade) for(const s of DB.orders.filter(x=>x.prereq_order_id===o.id && ["待機中","保留"].includes(x.status))){
    if(s.prereq_type==="必須"){ s.status="保留"; ev(s.visit_id,s.id,"状態変更","前提キャンセル（要確認）"); }
  }
}
function cancelOrder(order_id){ const o=findOrder(order_id); if(!o) throw new Error("手続きが見つかりません");
  if(o.status==="対応中") throw new Error("対応中の手続きは取り消せません。対応が終わってから取り消してください");
  if(["対応済み","処理キャンセル"].includes(o.status)) throw new Error("この手続きはすでに終わっています");
  cancelOrderInternal(o); checkVisitDone(o.visit_id); autoCallAll(); save(); }
function resolveHold(order_id, decision){ const o=findOrder(order_id); if(!o || o.status!=="保留") throw new Error("前提の確認待ちの手続きだけ選べます");
  if(decision==="続ける"){ o.status="待機中"; o.prereq_order_id=null; ev(o.visit_id,o.id,"状態変更","前提の確認待ちを続ける"); autoCallAll(); }
  else if(decision==="取り消す"){ cancelOrderInternal(o); checkVisitDone(o.visit_id); autoCallAll(); }
  else throw new Error("続ける／取り消す のどちらかを選んでください");
  save(); }
function manualFix(order_id, newStatus){ const allowed=["待機中","対応済み","処理キャンセル","不在保留"]; if(!allowed.includes(newStatus)) throw new Error("直せる状態は、待機中・対応済み・取り消し・呼び出し不在です");
  const o=findOrder(order_id); if(!o) throw new Error("手続きが見つかりません"); o.status=newStatus; if(newStatus!=="待機中") o.seat_no=null;
  ev(o.visit_id,o.id,"状態変更",`手動で修正: ${newStatus}`); checkVisitDone(o.visit_id); autoCallAll(); save(); }
function cancelVisit(visit_id){ const rows=DB.orders.filter(o=>o.visit_id===visit_id && !["対応済み","処理キャンセル"].includes(o.status));
  if(rows.some(o=>o.status==="対応中")) throw new Error("対応中の手続きがあるため、訪問を取り消せません");
  for(const o of rows) cancelOrderInternal(o, false);
  const v=findVisit(visit_id); v.status="取り消し"; ev(visit_id,null,"状態変更","訪問の取り消し"); save(); }
function suspendSeat(dept_id, counter_type, seat_no, suspend){
  if(suspend && DB.orders.some(o=>o.dept_id===dept_id && o.counter_type===counter_type && o.seat_no===seat_no && o.status==="対応中")) throw new Error("対応中の席は休止できません。対応が終わってから休止してください");
  DB.seat_states[`${dept_id}|${counter_type}|${todayStr()}|${seat_no}`] = suspend ? "休止" : "開いている";
  if(!suspend) autoCallAll(); save(); }
function checkVisitDone(visit_id){ const sel=DB.orders.find(o=>o.visit_id===visit_id && o.procedure_id===SEL_PROC); if(!sel || sel.status!=="対応済み") return false;
  const rest=DB.orders.filter(o=>o.visit_id===visit_id && o.procedure_id!==SEL_PROC);
  if(rest.length && rest.every(o=>["対応済み","処理キャンセル"].includes(o.status))){ const v=findVisit(visit_id); v.status="完了"; ev(visit_id,null,"状態変更","訪問の完了"); return true; } return false; }
function closeDay(){ const date=todayStr(); let n=0;
  for(const v of DB.visits.filter(v=>v.date===date && !["完了","途中終了","取り消し"].includes(v.status))){
    for(const o of DB.orders.filter(o=>o.visit_id===v.id && !["対応済み","処理キャンセル"].includes(o.status))){ o.status="途中終了"; o.seat_no=null; }
    v.status="途中終了"; ev(v.id,null,"状態変更","途中終了（閉庁）"); n++; }
  DB.settings.last_close_date=date; save(); return n; }
function fullState(){
  const date=todayStr();
  const visits=DB.visits.filter(v=>v.date===date).sort((a,b)=>a.number-b.number)
    .map(v=>({...v, orders: DB.orders.filter(o=>o.visit_id===v.id).sort((a,b)=>a.queue_key-b.queue_key || a.id-b.id)}));
  const seats={}; const counters=[...new Set(DB.calendar_cells.map(c=>c.dept_id+"|"+c.counter_type))];
  for(const k of counters){ const [d,ct]=k.split("|"); seats[k]=seatsFor(d,ct); }
  const waiting_counts={};
  for(const v of visits) for(const o of v.orders) if(["待機中","保留"].includes(o.status)) waiting_counts[o.dept_id]=(waiting_counts[o.dept_id]||0)+1;
  const calls=visits.flatMap(v=>v.orders).filter(o=>["呼び出し中","対応中"].includes(o.status)).sort((a,b)=>b.id-a.id);
  return { date, visits, seats, waiting_counts, calls, bands: BANDS };
}
function mastersData(){
  return { procedures: DB.procedures.filter(p=>p.id!==SEL_PROC), life_events: DB.life_events, conditions: DB.conditions,
           prerequisites: DB.prerequisites, departments: DB.departments,
           calendar: DB.calendar_cells.filter(c=>c.date==='') };
}
function statsData(df, dt){
  const evs=DB.events.filter(e=>e.at.slice(0,10)>=df && e.at.slice(0,10)<=dt);
  const per={}; for(const e of evs){ if(e.order_id==null) continue; (per[e.order_id]=per[e.order_id]||[]).push(e); }
  const durs=[];
  for(const [oid, lst] of Object.entries(per)){
    let start=null,end=null,back=0,bstart=null;
    for(const e of lst){ const t=new Date(e.at).getTime();
      if(e.kind==="開始") start=t; else if(e.kind==="終了") end=t;
      else if(e.kind==="裏作業開始") bstart=t; else if(e.kind==="裏作業終了" && bstart!=null){ back+=(t-bstart)/60000; bstart=null; } }
    if(start!=null && end!=null){ const o=findOrder(+oid); if(o) durs.push({dept_id:o.dept_id, procedure_name:o.procedure_name, visit_id:o.visit_id, minutes: Math.round(((end-start)/60000-back)*10)/10, start, end}); }
  }
  const avg=xs=> xs.length? Math.round(xs.reduce((a,b)=>a+b,0)/xs.length*10)/10 : null;
  const byDept={}, byProc={}, byVisit={};
  for(const d of durs){ (byDept[d.dept_id]=byDept[d.dept_id]||[]).push(d.minutes); (byProc[d.procedure_name]=byProc[d.procedure_name]||[]).push(d.minutes); (byVisit[d.visit_id]=byVisit[d.visit_id]||[]).push(d); }
  const gaps=[];
  for(const lst of Object.values(byVisit)){ lst.sort((a,b)=>a.start-b.start); for(let i=1;i<lst.length;i++) gaps.push((lst[i].start-lst[i-1].end)/60000); }
  return { visits: DB.visits.filter(v=>v.date>=df && v.date<=dt).length, orders_done: durs.length,
           avg_minutes_by_dept: Object.fromEntries(Object.entries(byDept).map(([k,v])=>[k,avg(v)])),
           avg_minutes_by_procedure: Object.fromEntries(Object.entries(byProc).map(([k,v])=>[k,avg(v)])),
           avg_gap_minutes: avg(gaps.map(g=>Math.round(g*10)/10)) };
}
function eventsCsv(df, dt){
  const rows=[["時刻","受付番号(訪問ID)","手続き","種類","内容"]];
  for(const e of DB.events.filter(e=>e.at.slice(0,10)>=df && e.at.slice(0,10)<=dt)){
    const v=e.visit_id!=null?findVisit(e.visit_id):null; const o=e.order_id!=null?findOrder(e.order_id):null;
    rows.push([e.at, v?v.number:"", o?o.procedure_name:"", e.kind, e.detail||""]);
  }
  return rows.map(r=>r.map(x=>`"${String(x).replace(/"/g,'""')}"`).join(",")).join("\n");
}
// API のふりをする層（画面 app.js はそのまま使う）
async function localApi(path, body){
  const u = new URL(path, "http://local");
  if(u.pathname==="/api/state"){ autoCallAll(); return fullState(); }
  if(u.pathname==="/api/masters") return mastersData();
  if(u.pathname==="/api/stats") return statsData(u.searchParams.get("from")||todayStr(), u.searchParams.get("to")||todayStr());
  if(!body) throw new Error("not found");
  switch(u.pathname){
    case "/api/visit": if(!body.purposes || !body.purposes.length) throw new Error("ご用件を1つ以上選んでください"); return createVisit(body.purposes, !!body.proxy);
    case "/api/selection/issue": return { created: issueOrders(+body.visit_id, body.procedure_ids||[]) };
    case "/api/order/add": return { order_id: addOrder(+body.visit_id, body.procedure_id) };
    case "/api/order/start": startOrder(+body.order_id); return {ok:true};
    case "/api/order/end": return endOrder(+body.order_id);
    case "/api/order/backoffice/start": backofficeStart(+body.order_id); return {ok:true};
    case "/api/order/backoffice/end": backofficeEnd(+body.order_id); return {ok:true};
    case "/api/order/absent": markAbsent(+body.order_id); return {ok:true};
    case "/api/order/recall": recallOrder(+body.order_id); return {ok:true};
    case "/api/order/cancel": cancelOrder(+body.order_id); return {ok:true};
    case "/api/order/hold": resolveHold(+body.order_id, body.decision||""); return {ok:true};
    case "/api/order/fix": manualFix(+body.order_id, body.status||""); return {ok:true};
    case "/api/visit/cancel": cancelVisit(+body.visit_id); return {ok:true};
    case "/api/seat": suspendSeat(body.dept_id, body.counter_type, +body.seat_no, !!body.suspend); return {ok:true};
    case "/api/admin/login": if(body.pass!=="madoguchi") throw new Error("合言葉が違います"); return { token: "local" };
    case "/api/admin/calendar": { const c=DB.calendar_cells.find(c=>c.dept_id===body.dept_id && c.counter_type===body.counter_type && c.date==='' && c.weekday===+body.weekday && c.band===body.band);
      if(c){ c.available = body.available?1:0; c.seats = +body.seats||1; } autoCallAll(); save(); return {ok:true}; }
    case "/api/admin/calendar-date": { let c=DB.calendar_cells.find(c=>c.dept_id===body.dept_id && c.counter_type===body.counter_type && c.date===body.date && c.band===body.band);
      if(!c){ c={dept_id:body.dept_id, counter_type:body.counter_type, weekday:-1, band:body.band, date:body.date, available:0, seats:1}; DB.calendar_cells.push(c); }
      c.available = body.available?1:0; c.seats = +body.seats||1; autoCallAll(); save(); return {ok:true}; }
    case "/api/admin/procedure": { const p=findProc(body.procedure_id); if(p){ p.dept_id=body.dept_id; p.counter_type=body.counter_type; p.version=(p.version||1)+1; } save(); return {ok:true}; }
    case "/api/admin/prereq": { DB.prerequisites = DB.prerequisites.filter(r=>!(r.procedure_id===body.procedure_id && r.prereq_procedure_id===body.prereq_procedure_id));
      if(body.type && body.type!=="なし") DB.prerequisites.push({procedure_id:body.procedure_id, prereq_procedure_id:body.prereq_procedure_id, type:body.type, version:1});
      save(); return {ok:true}; }
    case "/api/admin/close-day": return { closed: closeDay() };
  }
  throw new Error("not found");
}
window.addEventListener("storage", e=>{ if(e.key===LS_KEY){ DB = JSON.parse(e.newValue); if(typeof refresh==="function") refresh(); } });
load();
