// Dashboard report: requests raised in a period (this month, last month, a year, or custom dates),
// downloaded as Excel (Summary + Requests sheets), CSV, or a PDF.
import { db, collection, query, where, orderBy, limit, getDocs, Timestamp } from "./firebase.js";
import { getUser } from "./auth.js";
import { $, esc, toast, reportError, downloadText, plural, STATUS_LABEL, priorityLabel, busyOverlay, todayStr } from "./ui.js";
import { loadXlsxLib } from "./excel.js";

const MAX_ROWS = 5000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* ---------- period ---------- */
const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseYmd = s => { const [y, m, d] = String(s || "").split("-").map(Number); return y && m && d ? new Date(y, m - 1, d) : null; };
const nice = d => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;

/** { from, to (exclusive), label, file } for the picked period */
export function periodRange(kind, fromStr, toStr, now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth();
  let from, to, label;
  switch (kind) {
    case "last_month": from = new Date(y, m - 1, 1); to = new Date(y, m, 1); label = `${MONTHS[from.getMonth()]} ${from.getFullYear()}`; break;
    case "this_year": from = new Date(y, 0, 1); to = new Date(y + 1, 0, 1); label = `${y}`; break;
    case "last_year": from = new Date(y - 1, 0, 1); to = new Date(y, 0, 1); label = `${y - 1}`; break;
    case "last_30": to = new Date(startOfDay(now).getTime() + 864e5); from = new Date(to.getTime() - 30 * 864e5); label = "Last 30 days"; break;
    case "custom": {
      const a = parseYmd(fromStr), b = parseYmd(toStr);
      if (!a || !b) return null;
      from = a <= b ? a : b;
      to = new Date((a <= b ? b : a).getTime() + 864e5);
      label = `${nice(from)} – ${nice(new Date(to.getTime() - 864e5))}`;
      break;
    }
    default: from = new Date(y, m, 1); to = new Date(y, m + 1, 1); label = `${MONTHS[m]} ${y}`;
  }
  const last = new Date(to.getTime() - 864e5);
  return { from, to, label, sub: `${nice(from)} – ${nice(last)}`, file: `${ymd(from)}_to_${ymd(last)}` };
}

/* ---------- data ---------- */
const d = ts => ts?.toDate ? ts.toDate() : null;
const dstr = ts => { const x = d(ts); return x ? ymd(x) : ""; };
const people = p => p?.name || p?.email || "";

async function fetchRows(range) {
  const snap = await getDocs(query(collection(db, "requests"),
    where("archived", "==", false),
    where("createdAt", ">=", Timestamp.fromDate(range.from)),
    where("createdAt", "<", Timestamp.fromDate(range.to)),
    orderBy("createdAt", "desc"), limit(MAX_ROWS)));
  return snap.docs.map(x => ({ id: x.id, ...x.data() }));
}

function toTable(rows) {
  const today = todayStr();
  return rows.map(r => {
    const done = r.status === "completed";
    const completed = dstr(r.completedAt);
    const overdue = r.dueDate && (done ? (completed && completed > r.dueDate) : today > r.dueDate);
    const versions = Array.isArray(r.fileVersions) ? r.fileVersions : [];
    const latest = versions.length ? versions[versions.length - 1] : null;
    return {
      Raised: dstr(r.createdAt),
      Request: r.name || "",
      Subject: r.subject || "",
      "Type of work": (r.workTypes || []).join(", "),
      Priority: priorityLabel(r.priority || "normal"),
      Status: STATUS_LABEL[r.status] || r.status || "",
      "Requested by": people(r.createdBy),
      "Requester email": r.createdBy?.email || "",
      Editor: people(r.assignedTo),
      SKUs: Number(r.skuCount) || 0,
      "SKUs delivered": Number(r.skusDelivered) || 0,
      Images: Number(r.imageCount) || 0,
      "Images delivered": Number(r.imagesDelivered) || 0,
      Due: r.dueDate || "",
      Completed: completed,
      Overdue: overdue ? "Yes" : "No",
      "File versions": versions.length || (r.requestFolder ? 1 : 0),
      "Request files": latest?.link || r.requestFolder?.link || "",
      "Output folder": r.output?.folderLink || ""
    };
  });
}

function summarize(table) {
  const count = f => table.filter(f).length;
  const sum = k => table.reduce((t, r) => t + (Number(r[k]) || 0), 0);
  const done = table.filter(r => r.Status === STATUS_LABEL.completed);
  const onTime = done.filter(r => r.Overdue === "No").length;
  const byEditor = {};
  done.forEach(r => { const k = r.Editor || "—"; byEditor[k] = (byEditor[k] || 0) + 1; });
  const byType = {};
  table.forEach(r => String(r["Type of work"] || "").split(", ").filter(Boolean).forEach(t => { byType[t] = (byType[t] || 0) + 1; }));
  return {
    total: table.length,
    status: ["open", "in_progress", "on_hold", "completed"].map(s => [STATUS_LABEL[s], count(r => r.Status === STATUS_LABEL[s])]),
    skus: sum("SKUs"), skusDone: sum("SKUs delivered"), images: sum("Images"), imagesDone: sum("Images delivered"),
    onTime: done.length ? Math.round(onTime / done.length * 100) : null,
    overdueOpen: count(r => r.Overdue === "Yes" && r.Status !== STATUS_LABEL.completed),
    byEditor: Object.entries(byEditor).sort((a, b) => b[1] - a[1]),
    byType: Object.entries(byType).sort((a, b) => b[1] - a[1])
  };
}

/* ---------- formats ---------- */
function saveBlob(name, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function asCsv(table) {
  const cols = table.length ? Object.keys(table[0]) : ["Raised", "Request"];
  const q = v => { const s = String(v ?? ""); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : "") + s.replace(/"/g, '""')}"` : s; };
  return [cols.join(","), ...table.map(r => cols.map(c => q(r[c])).join(","))].join("\n");
}

async function asXlsx(table, sum, range, user) {
  const XLSX = await loadXlsxLib();
  const wb = XLSX.utils.book_new();
  const summary = [
    ["Artilo report", ""],
    ["Period", `${range.label} (${range.sub})`],
    ["Downloaded by", `${user.name} · ${new Date().toLocaleString("en-IN")}`],
    [],
    ["Requests raised", sum.total],
    ...sum.status.map(([k, v]) => [k, v]),
    ["Overdue, not completed", sum.overdueOpen],
    ["Completed on time", sum.onTime == null ? "—" : `${sum.onTime}%`],
    [],
    ["SKUs", `${sum.skusDone} delivered of ${sum.skus}`],
    ["Images", `${sum.imagesDone} delivered of ${sum.images}`],
    [],
    ["Completed by editor", ""], ...sum.byEditor,
    [],
    ["Type of work", "Requests"], ...sum.byType
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(summary);
  ws1["!cols"] = [{ wch: 28 }, { wch: 44 }];
  XLSX.utils.book_append_sheet(wb, ws1, "Summary");
  const ws2 = XLSX.utils.json_to_sheet(table.length ? table : [{ Raised: "", Request: "No requests in this period" }]);
  ws2["!cols"] = [12, 26, 34, 30, 10, 12, 20, 28, 20, 7, 9, 8, 10, 12, 12, 9, 9, 40, 40].map(wch => ({ wch }));
  ws2["!autofilter"] = { ref: ws2["!ref"] };
  XLSX.utils.book_append_sheet(wb, ws2, "Requests");
  const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  return new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

let pdfLib = null;
async function asPdf(table, sum, range, user) {
  pdfLib ??= import("../vendor/jspdf.bundle.js").catch(e => { pdfLib = null; throw e; });
  const { jsPDF, autoTable } = await pdfLib;
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const brand = [79, 70, 229], ink = [23, 23, 31], muted = [110, 110, 126];
  // header
  doc.setFillColor(...brand); doc.roundedRect(36, 30, 26, 26, 6, 6, "F");
  doc.setTextColor(255); doc.setFont("helvetica", "bold"); doc.setFontSize(15); doc.text("A", 49, 48, { align: "center" });
  doc.setTextColor(...ink); doc.setFontSize(17); doc.text("Artilo report", 72, 44);
  doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(...muted);
  doc.text(`${range.label}  ·  ${range.sub}`, 72, 58);
  doc.text(`Downloaded by ${user.name} · ${new Date().toLocaleString("en-IN")}`, W - 36, 44, { align: "right" });
  // summary tiles
  const tiles = [["Requests", String(sum.total)], ...sum.status.map(([k, v]) => [k, String(v)]),
    ["SKUs delivered", `${sum.skusDone}/${sum.skus}`], ["On time", sum.onTime == null ? "—" : `${sum.onTime}%`]];
  const tw = (W - 72 - (tiles.length - 1) * 8) / tiles.length;
  tiles.forEach(([k, v], i) => {
    const x = 36 + i * (tw + 8);
    doc.setDrawColor(231, 231, 237); doc.setFillColor(246, 246, 249); doc.roundedRect(x, 74, tw, 44, 6, 6, "FD");
    doc.setFontSize(8); doc.setTextColor(...muted); doc.text(k.toUpperCase(), x + 10, 89);
    doc.setFontSize(14); doc.setFont("helvetica", "bold"); doc.setTextColor(...ink); doc.text(v, x + 10, 109);
    doc.setFont("helvetica", "normal");
  });
  const cols = ["Raised", "Request", "Type of work", "Status", "Requested by", "Editor", "SKUs", "Due", "Completed"];
  autoTable(doc, {
    startY: 134,
    head: [cols],
    body: table.length ? table.map(r => [r.Raised, `${r.Request}\n${r.Subject}`, r["Type of work"], r.Status, r["Requested by"], r.Editor || "—",
      `${r["SKUs delivered"]}/${r.SKUs}`, `${r.Due}${r.Overdue === "Yes" ? " (late)" : ""}`, r.Completed || "—"]) : [["", "No requests in this period", "", "", "", "", "", "", ""]],
    styles: { font: "helvetica", fontSize: 8.5, cellPadding: 5, textColor: ink, lineColor: [231, 231, 237], lineWidth: 0.5, overflow: "linebreak" },
    headStyles: { fillColor: [246, 246, 249], textColor: muted, fontStyle: "bold", fontSize: 7.5 },
    alternateRowStyles: { fillColor: [252, 252, 253] },
    columnStyles: { 0: { cellWidth: 58 }, 1: { cellWidth: 170 }, 2: { cellWidth: 120 }, 3: { cellWidth: 62 }, 6: { cellWidth: 40, halign: "right" }, 7: { cellWidth: 72 }, 8: { cellWidth: 60 } },
    margin: { left: 36, right: 36 },
    didParseCell: h => {
      if (h.section === "body" && h.column.index === 3) {
        const c = { Completed: [14, 122, 69], "On hold": [180, 35, 65], "In progress": [138, 83, 0], Open: [43, 69, 201] }[h.cell.raw];
        if (c) { h.cell.styles.textColor = c; h.cell.styles.fontStyle = "bold"; }
      }
      if (h.section === "body" && h.column.index === 7 && String(h.cell.raw).includes("(late)")) h.cell.styles.textColor = [220, 46, 63];
    },
    didDrawPage: () => {
      const H = doc.internal.pageSize.getHeight();
      doc.setFontSize(8); doc.setTextColor(...muted);
      doc.text(`Artilo · ${range.label}`, 36, H - 18);
      doc.text(`Page ${doc.internal.getNumberOfPages()}`, W - 36, H - 18, { align: "right" });
    }
  });
  if (table.length >= MAX_ROWS) { doc.setFontSize(9); doc.setTextColor(...muted); doc.text(`Only the first ${MAX_ROWS} requests are included.`, 36, doc.lastAutoTable.finalY + 16); }
  return doc.output("blob");
}

/* ---------- toolbar ---------- */
let bound = false;
export function initReportTools({ onRefresh }) {
  if (bound) return;
  bound = true;
  const kind = $("#rpPeriod");
  const custom = $("#rpCustom");
  const today = ymd(new Date());
  $("#rpFrom").value = ymd(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  $("#rpTo").value = today;
  $("#rpFrom").max = today;
  $("#rpTo").max = today;
  const sync = () => {
    custom.classList.toggle("hidden", kind.value !== "custom");
    const r = periodRange(kind.value, $("#rpFrom").value, $("#rpTo").value);
    $("#rpHint").textContent = r ? r.sub : "Pick both dates";
  };
  kind.addEventListener("change", sync);
  $("#rpFrom").addEventListener("change", sync);
  $("#rpTo").addEventListener("change", sync);
  sync();
  $("#dashRefresh").addEventListener("click", onRefresh);
  document.querySelectorAll("[data-report]").forEach(b => b.addEventListener("click", () => download(b.dataset.report, b)));
}

let running = false;
async function download(format, btn) {
  if (running) return;
  const range = periodRange($("#rpPeriod").value, $("#rpFrom").value, $("#rpTo").value);
  if (!range) { toast("Pick a start and an end date for the custom period.", "error"); return; }
  running = true;
  btn.disabled = true;
  const busy = busyOverlay({ tool: "ruler", title: `Preparing your ${format.toUpperCase()} report`, text: `${range.label} · ${range.sub}` });
  try {
    const user = getUser();
    const rows = await fetchRows(range);
    const table = toTable(rows);
    const sum = summarize(table);
    const name = `artilo-report_${range.file}`;
    busy.set(`${plural(table.length, "request")} · building the file…`);
    if (format === "csv") downloadText(`${name}.csv`, asCsv(table));
    else if (format === "xlsx") saveBlob(`${name}.xlsx`, await asXlsx(table, sum, range, user));
    else saveBlob(`${name}.pdf`, await asPdf(table, sum, range, user));
    toast(`Report downloaded: ${plural(table.length, "request")} raised in ${range.label}.`, "success");
  } catch (err) {
    toast(`The report couldn't be made. ${reportError(err, `report ${format}`)}`, "error");
  } finally {
    busy.close();
    btn.disabled = false;
    running = false;
  }
}

export const _test = { periodRange, toTable, summarize, asCsv, esc };
