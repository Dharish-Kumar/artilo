// Dashboard (overview): status totals, what needs attention, my work / team workload,
// requests raised vs completed per week, and recent updates. Loaded when the page opens; Refresh reloads.
import { db, collection, query, where, orderBy, limit, getDocs, getCountFromServer } from "./firebase.js";
import { getUser } from "./auth.js";
import { $, esc, badge, plural, todayStr, reportError } from "./ui.js";
import { recentNotifications, titleHtml, openItem, onNotificationsChange } from "./notifications.js";
import { initReportTools } from "./report.js";

const RECENT = 300;          // latest requests used for the lists and the chart
const WEEKS = 8;
let nav = { goTo: null, showFilter: null, openRequest: null };
let bound = false;
let loadId = 0;

export function initOverview(n) {
  nav = { ...nav, ...n };
  bind();
  load();
}
export function stopOverview() { loadId++; }

function bind() {
  if (bound) return;
  bound = true;
  onNotificationsChange(() => { const el = document.getElementById("dashUpdates"); if (el) el.innerHTML = updatesHtml(); });
  initReportTools({ onRefresh: load }); // period + Excel / CSV / PDF downloads, and Refresh
  $("#dashBody").addEventListener("click", e => {
    const t = e.target.closest("[data-go]");
    if (t) { nav.goTo("requests"); if (t.dataset.go !== "all") nav.showFilter(t.dataset.go); return; }
    const r = e.target.closest("[data-open]");
    if (r) { nav.openRequest(r.dataset.open); return; }
    const n = e.target.closest("[data-notif]");
    if (n) { const item = recentNotifications(20).find(i => i.id === n.dataset.notif); if (item) openItem(item); return; }
    const tg = e.target.closest(".chart-table-toggle");
    if (tg) {
      const tbl = $("#chartTable");
      const showing = !tbl.classList.contains("hidden");
      tbl.classList.toggle("hidden", showing);
      tg.textContent = showing ? "View as table" : "Hide table";
      tg.setAttribute("aria-expanded", String(!showing));
    }
  });
}

/* ---------- data ---------- */
async function load() {
  const mine = ++loadId;
  const user = getUser();
  greet(user);
  $("#dashRefresh").disabled = true;
  $("#dashRefresh").classList.add("is-spinning");
  try {
    const base = collection(db, "requests");
    const statusCount = s => getCountFromServer(query(base, where("archived", "==", false), where("status", "==", s)))
      .then(r => r.data().count).catch(() => null);
    const [open, inProgress, onHold, completedAll, snap] = await Promise.all([
      statusCount("open"), statusCount("in_progress"), statusCount("on_hold"), statusCount("completed"),
      getDocs(query(base, where("archived", "==", false), orderBy("createdAt", "desc"), limit(RECENT)))
    ]);
    if (mine !== loadId) return;
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    render(user, { open, inProgress, onHold, completedAll }, rows, snap.size >= RECENT);
  } catch (err) {
    if (mine !== loadId) return;
    $("#dashBody").innerHTML = `<div class="alert alert-error">The overview couldn't be loaded. ${esc(reportError(err, "overview"))}</div>`;
  } finally {
    $("#dashRefresh").disabled = false;
    $("#dashRefresh").classList.remove("is-spinning");
  }
}

function greet(user) {
  const h = new Date().getHours();
  const part = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  $("#dashGreeting").textContent = `${part}, ${String(user.name || "").split(" ")[0]}`;
  $("#dashSub").textContent = `Here's where things stand · ${new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}`;
}

/* ---------- helpers ---------- */
const DAY = 864e5;
const ms = ts => ts?.toMillis?.() || 0;
const dayDiff = yyyyMmDd => {
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - t) / DAY);
};
const dueLabel = due => {
  const n = dayDiff(due);
  if (n < 0) return `<span class="due-bad">Overdue ${plural(-n, "day")}</span>`;
  if (n === 0) return `<span class="due-warn">Due today</span>`;
  if (n === 1) return `<span class="due-warn">Due tomorrow</span>`;
  return `<span class="muted">Due in ${n} days</span>`;
};
const num = n => (n === null || n === undefined ? "—" : String(n));

/* ---------- render ---------- */
function render(user, c, rows, capped) {
  const today = todayStr();
  const active = rows.filter(r => r.status !== "completed");
  const scopeRows = user.isAdmin || user.canWork ? rows : rows.filter(r => r.createdBy?.email === user.email);
  const overdue = active.filter(r => r.dueDate && r.dueDate < today);
  const attention = scopeRows
    .filter(r => r.status !== "completed" && r.dueDate && dayDiff(r.dueDate) <= 3)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 7);
  const since30 = Date.now() - 30 * DAY;
  const done30 = rows.filter(r => r.status === "completed" && (ms(r.completedAt) || ms(r.updatedAt)) >= since30).length;

  const tile = (key, label, value, sub, cls = "") => `
    <button type="button" class="kpi ${cls}" data-go="${key}">
      <span class="kpi-label">${label}</span>
      <span class="kpi-value">${value}</span>
      <span class="kpi-sub">${sub}</span>
    </button>`;

  $("#dashBody").innerHTML = `
    <div class="kpi-grid">
      ${tile("open", `${badge("open")}`, num(c.open), "Waiting for an editor")}
      ${tile("in_progress", `${badge("in_progress")}`, num(c.inProgress), "Being worked on")}
      ${tile("on_hold", `${badge("on_hold")}`, num(c.onHold), "Paused with a reason")}
      ${tile("all", `<span class="kpi-flag">⚠ Overdue</span>`, String(overdue.length), "Past the due date", overdue.length ? "is-alert" : "")}
      ${tile("completed", `${badge("completed")}`, String(done30), `In the last 30 days · ${num(c.completedAll)} in total`)}
    </div>

    <div class="dash-grid two-one">
      <section class="card dash-card">
        <div class="dash-card-head">
          <h3>Raised and completed per week</h3>
          <button type="button" class="link-btn small chart-table-toggle" aria-expanded="false" aria-controls="chartTable">View as table</button>
        </div>
        ${chartHtml(rows)}
      </section>
      <section class="card dash-card">
        <div class="dash-card-head"><h3>Needs attention</h3><span class="muted small">Overdue or due in 3 days</span></div>
        ${attention.length ? `<ul class="dash-list">${attention.map(r => `
          <li><button type="button" class="dash-row" data-open="${esc(r.id)}">
            <span class="dash-row-main"><span class="strong clip">${esc(r.name)}</span><span class="small">${dueLabel(r.dueDate)}</span></span>
            ${badge(r.status)}
          </button></li>`).join("")}</ul>`
          : `<div class="dash-empty">Nothing overdue or due soon. 🎉</div>`}
      </section>
    </div>

    <div class="dash-grid">
      <section class="card dash-card">${workHtml(user, rows)}</section>
      <section class="card dash-card">
        <div class="dash-card-head"><h3>Recent updates</h3></div>
        <div id="dashUpdates">${updatesHtml()}</div>
      </section>
    </div>
    ${capped ? `<p class="muted small">Lists and the chart use the latest ${RECENT} requests. The status totals count every request.</p>` : ""}`;
  wireChart();
}

/* My work (contributor / editor) or team workload (admin) */
function workHtml(user, rows) {
  if (user.isAdmin) {
    const by = new Map();
    const since30 = Date.now() - 30 * DAY;
    rows.forEach(r => {
      if (!r.assignedTo?.email) return;
      const k = r.assignedTo.email;
      const e = by.get(k) || { name: r.assignedTo.name || k, inProgress: 0, onHold: 0, done: 0 };
      if (r.status === "in_progress") e.inProgress++;
      if (r.status === "on_hold") e.onHold++;
      if (r.status === "completed" && (ms(r.completedAt) || ms(r.updatedAt)) >= since30) e.done++;
      by.set(k, e);
    });
    const list = [...by.values()].sort((a, b) => (b.inProgress + b.onHold) - (a.inProgress + a.onHold) || b.done - a.done);
    const waiting = rows.filter(r => r.status === "open").length;
    return `
      <div class="dash-card-head"><h3>Team workload</h3>
        <button type="button" class="link-btn small" data-go="open">${plural(waiting, "request")} waiting to start</button></div>
      ${list.length ? `<table class="table compact dash-table">
        <thead><tr><th>Editor</th><th class="num">In progress</th><th class="num">On hold</th><th class="num">Done (30 days)</th></tr></thead>
        <tbody>${list.map(e => `<tr><td>${esc(e.name)}</td><td class="num">${e.inProgress}</td><td class="num">${e.onHold}</td><td class="num">${e.done}</td></tr>`).join("")}</tbody>
      </table>` : `<div class="dash-empty">No editor has started a request yet.</div>`}`;
  }
  if (user.canWork) {
    const mine = rows.filter(r => r.assignedTo?.email === user.email && ["in_progress", "on_hold"].includes(r.status));
    const waiting = rows.filter(r => r.status === "open").length;
    return `
      <div class="dash-card-head"><h3>Assigned to me</h3>
        <button type="button" class="link-btn small" data-go="open">${plural(waiting, "request")} waiting to start</button></div>
      ${mine.length ? `<ul class="dash-list">${mine.slice(0, 7).map(r => `
        <li><button type="button" class="dash-row" data-open="${esc(r.id)}">
          <span class="dash-row-main"><span class="strong clip">${esc(r.name)}</span>
            <span class="muted small">${r.skusDelivered || 0} of ${plural(r.skuCount, "SKU")} delivered${r.dueDate ? ` · ${dueLabel(r.dueDate)}` : ""}</span></span>
          ${badge(r.status)}
        </button></li>`).join("")}</ul>`
        : `<div class="dash-empty">Nothing assigned to you right now. Pick one from the open requests.</div>`}`;
  }
  const mine = rows.filter(r => r.createdBy?.email === user.email);
  const cnt = s => mine.filter(r => r.status === s).length;
  return `
    <div class="dash-card-head"><h3>My requests</h3><button type="button" class="link-btn small" data-go="all">See all</button></div>
    <div class="mini-stats">
      <span>${badge("open")} ${cnt("open")}</span><span>${badge("in_progress")} ${cnt("in_progress")}</span>
      <span>${badge("on_hold")} ${cnt("on_hold")}</span><span>${badge("completed")} ${cnt("completed")}</span>
    </div>
    ${mine.length ? `<ul class="dash-list">${mine.slice(0, 6).map(r => `
      <li><button type="button" class="dash-row" data-open="${esc(r.id)}">
        <span class="dash-row-main"><span class="strong clip">${esc(r.name)}</span>
          <span class="muted small">${r.assignedTo?.name ? `With ${esc(r.assignedTo.name)}` : "Not started yet"}</span></span>
        ${badge(r.status)}
      </button></li>`).join("")}</ul>`
      : `<div class="dash-empty">You haven't raised a request yet. Click “Raise request” to start.</div>`}`;
}

function updatesHtml() {
  const list = recentNotifications(6);
  if (!list.length) return `<div class="dash-empty">No updates yet. Updates on your requests and tickets appear here and in the bell.</div>`;
  return `<ul class="dash-list">${list.map(i => `
    <li><button type="button" class="dash-row" data-notif="${esc(i.id)}">
      <span class="dash-row-main"><span class="notif-title">${titleHtml(i)}</span>
        <span class="muted small clip">${esc(i.message)}</span></span>
      ${i.read ? "" : `<span class="notif-dot" aria-label="Unread"></span>`}
    </button></li>`).join("")}</ul>`;
}

/* ---------- chart: grouped bars, raised vs completed, last 8 weeks ---------- */
let chartData = [];
function weekStart(d) {
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // Monday
  return x;
}
function chartHtml(rows) {
  const thisWeek = weekStart(new Date());
  chartData = Array.from({ length: WEEKS }, (_, i) => {
    const start = new Date(thisWeek); start.setDate(start.getDate() - (WEEKS - 1 - i) * 7);
    return { start, raised: 0, completed: 0 };
  });
  const idx = t => {
    if (!t) return -1;
    const i = Math.round((weekStart(new Date(t)) - chartData[0].start) / (7 * DAY));
    return i >= 0 && i < WEEKS ? i : -1;
  };
  rows.forEach(r => {
    const a = idx(ms(r.createdAt)); if (a >= 0) chartData[a].raised++;
    if (r.status === "completed") { const b = idx(ms(r.completedAt) || ms(r.updatedAt)); if (b >= 0) chartData[b].completed++; }
  });

  const W = 640, H = 230, L = 34, R = 8, T = 12, B = 28;
  const max = Math.max(1, ...chartData.map(d => Math.max(d.raised, d.completed)));
  const step = max <= 5 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : Math.ceil(max / 5 / 5) * 5;
  const top = Math.ceil(max / step) * step;
  const y = v => T + (H - T - B) * (1 - v / top);
  const slot = (W - L - R) / WEEKS;
  const bw = Math.min(22, (slot - 16) / 2);
  const bar = (x, v, cls) => {
    if (!v) return "";
    const yy = y(v), h = H - B - yy, r = Math.min(4, h);
    return `<path class="${cls}" d="M${x},${H - B} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + bw - r} Q${x + bw},${yy} ${x + bw},${yy + r} V${H - B} Z"/>`;
  };
  const fmt = d => d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const grid = [];
  for (let v = 0; v <= top; v += step) {
    grid.push(`<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="${v === 0 ? "c-base" : "c-grid"}"/><text x="${L - 8}" y="${y(v) + 4}" class="c-axis" text-anchor="end">${v}</text>`);
  }
  const groups = chartData.map((d, i) => {
    const cx = L + slot * i + slot / 2;
    const x1 = cx - bw - 1, x2 = cx + 1; // 2px gap between the pair
    return `<g class="c-week" data-i="${i}">
      <rect class="c-hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}"/>
      ${bar(x1, d.raised, "c-s1")}${bar(x2, d.completed, "c-s2")}
      <text x="${cx}" y="${H - 9}" class="c-axis" text-anchor="middle">${fmt(d.start)}</text>
    </g>`;
  }).join("");
  const total = chartData.reduce((a, d) => [a[0] + d.raised, a[1] + d.completed], [0, 0]);

  return `
    <div class="chart-legend" aria-hidden="true">
      <span><i class="sw sw1"></i>Raised</span><span><i class="sw sw2"></i>Completed</span>
      <span class="muted small">Last ${WEEKS} weeks · ${total[0]} raised · ${total[1]} completed</span>
    </div>
    <div class="chart-wrap viz-root">
      <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Requests raised and completed per week for the last ${WEEKS} weeks. ${total[0]} raised and ${total[1]} completed in total.">
        ${grid.join("")}${groups}
      </svg>
      <div class="chart-tip hidden" role="presentation"></div>
    </div>
    <table id="chartTable" class="table compact dash-table hidden">
      <thead><tr><th>Week starting</th><th class="num">Raised</th><th class="num">Completed</th></tr></thead>
      <tbody>${chartData.map(d => `<tr><td>${d.start.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}</td><td class="num">${d.raised}</td><td class="num">${d.completed}</td></tr>`).join("")}</tbody>
    </table>`;
}

function wireChart() {
  const wrap = document.querySelector(".chart-wrap");
  if (!wrap) return;
  const tip = wrap.querySelector(".chart-tip");
  const svg = wrap.querySelector("svg");
  const showTip = g => {
    const d = chartData[Number(g.dataset.i)];
    svg.querySelectorAll(".c-week").forEach(x => x.classList.toggle("is-hover", x === g));
    tip.innerHTML = `<div class="strong">Week of ${d.start.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</div>
      <div><i class="sw sw1"></i>Raised <b>${d.raised}</b></div><div><i class="sw sw2"></i>Completed <b>${d.completed}</b></div>`;
    const box = g.querySelector(".c-hit").getBoundingClientRect();
    const wb = wrap.getBoundingClientRect();
    tip.classList.remove("hidden");
    const left = Math.min(Math.max(box.left - wb.left + box.width / 2 - tip.offsetWidth / 2, 0), wb.width - tip.offsetWidth);
    tip.style.left = `${left}px`;
    tip.style.top = `0px`;
  };
  const hideTip = () => { tip.classList.add("hidden"); svg.querySelectorAll(".c-week").forEach(x => x.classList.remove("is-hover")); };
  svg.querySelectorAll(".c-week").forEach(g => {
    g.addEventListener("mouseenter", () => showTip(g));
    g.addEventListener("click", () => showTip(g));
  });
  svg.addEventListener("mouseleave", hideTip);
}
