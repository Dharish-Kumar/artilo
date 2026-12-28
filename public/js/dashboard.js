// Requests dashboard: live table, status filters with counts, search, row actions.
import {
  db, collection, doc, getDoc, getDocs, query, where, orderBy, limit, onSnapshot, getCountFromServer
} from "./firebase.js";
import { getUser, ensureGoogleToken } from "./auth.js";
import { PAGE_SIZE } from "./config.js";
import {
  $, $$, esc, show, toast, badge, formatDate, formatDay, isOverdue, normSku, ICONS,
  safeUrl, plural, priorityLabel, confirmDialog, reportError, copyText, avatarHtml
} from "./ui.js";
import {
  startWork, resumeRequest, archiveRequest, restoreRequest,
  removalDate, daysSinceDeleted, REMIND_AFTER_DAYS, DELETE_AFTER_DAYS
} from "./requests.js";
import { emailAfter } from "./email.js";
import { openRequestForm } from "./request-form.js";
import { openUpload } from "./upload.js";
import { openFiles } from "./files.js";
import { openHistory } from "./history.js";
import { openHold } from "./hold.js";
import { openDetails } from "./details.js";
import { openNewTicket } from "./support.js";

const FILTERS = [["all", "All"], ["open", "Open"], ["in_progress", "In progress"], ["on_hold", "On hold"], ["completed", "Completed"]];
const FILTER_EMPTY = {
  all: "No requests yet", open: "No open requests", in_progress: "Nothing in progress",
  on_hold: "Nothing on hold", completed: "No completed requests yet", archived: "No deleted requests"
};
let filter = "all";
let pageLimit = PAGE_SIZE;
let rows = [];
let skuResults = null;
let unsubscribe = null;
let busyId = null;
let bound = false;
let countTimer = 0;
let loaded = false;

/** Switch the list to a filter (used by the "Review deleted requests" button). */
export function showFilter(key) {
  $(`#statusFilters [data-filter="${key}"]`)?.click();
  document.querySelector("#requestsPage")?.scrollIntoView({ block: "start", behavior: "smooth" });
}

let opener = null;
export function initDashboard({ openRequest } = {}) {
  opener = openRequest || null;
  bind();
  renderFilters();
  subscribe();
  openFromLink();
}

export function stopDashboard() {
  unsubscribe?.();
  unsubscribe = null;
  clearTimeout(countTimer);
  rows = [];
  skuResults = null;
  filter = "all";
  pageLimit = PAGE_SIZE;
  loaded = false;
  $("#requestBody").innerHTML = "";
  $("#searchInput").value = "";
  show("#skuSearchBar", false);
  show("#emptyState", false);
}

/* ---------- data ---------- */
function subscribe() {
  unsubscribe?.();
  loaded = false;
  show("#listLoading", true);
  show("#emptyState", false);
  const cons = [where("archived", "==", filter === "archived")];
  if (!["all", "archived"].includes(filter)) cons.push(where("status", "==", filter));
  unsubscribe = onSnapshot(
    query(collection(db, "requests"), ...cons, orderBy("createdAt", "desc"), limit(pageLimit)),
    snap => {
      rows = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
      loaded = true;
      show("#loadMoreBtn", snap.size >= pageLimit && !skuResults);
      show("#listLoading", false);
      render();
      clearTimeout(countTimer);
      countTimer = setTimeout(refreshCounts, 400);
    },
    err => {
      loaded = true;
      show("#listLoading", false);
      rows = [];
      render(reportError(err, "requests list"));
    }
  );
}

async function refreshCounts() {
  const base = collection(db, "requests");
  try {
    const counts = await Promise.all(FILTERS.map(async ([key]) => {
      const cons = [where("archived", "==", false)];
      if (key !== "all") cons.push(where("status", "==", key));
      return [key, (await getCountFromServer(query(base, ...cons))).data().count];
    }));
    counts.forEach(([key, n]) => {
      const el = $(`[data-count="${key}"]`);
      if (el) { el.textContent = n; el.classList.remove("hidden"); }
    });
  } catch (err) {
    console.warn("[ImageRequests] counts", err); // counts are optional: the chips just show no number
  }
}

let searching = false;
async function searchSku() {
  const code = normSku($("#searchInput").value);
  if (!code || searching) { if (!code) clearSkuSearch(); return; }
  searching = true;
  $("#searchInput").classList.add("is-busy");
  try {
    const snap = await getDocs(query(collection(db, "requests"),
      where("archived", "==", false), where("skuCodes", "array-contains", code), limit(50)));
    skuResults = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    $("#skuSearchInfo").innerHTML = skuResults.length
      ? `${plural(skuResults.length, "request")} ${skuResults.length === 1 ? "contains" : "contain"} SKU <strong>${esc(code)}</strong>.`
      : `No request contains SKU <strong>${esc(code)}</strong>.`;
    show("#skuSearchBar", true);
    show("#loadMoreBtn", false);
    render();
  } catch (err) {
    toast(reportError(err, "SKU search"), "error");
  } finally {
    searching = false;
    $("#searchInput").classList.remove("is-busy");
  }
}

function clearSkuSearch() {
  const had = Boolean(skuResults);
  skuResults = null;
  show("#skuSearchBar", false);
  if (had) show("#loadMoreBtn", rows.length >= pageLimit);
  render();
}

// Email button link: ?request=<id>
async function openFromLink() {
  const id = new URLSearchParams(location.search).get("request");
  if (!id) return;
  history.replaceState(null, "", location.pathname);
  if (opener) { opener(id); return; }
  try {
    const snap = await getDoc(doc(db, "requests", id));
    if (snap.exists()) openDetails({ id: snap.id, ...snap.data() }, act);
    else toast("This request couldn't be found. It may have been deleted.", "error");
  } catch (err) {
    toast(reportError(err, "open from link"), "error");
  }
}

/* ---------- UI ---------- */
function renderFilters() {
  const user = getUser();
  const list = user.isAdmin ? [...FILTERS, ["archived", "Deleted"]] : FILTERS; // only admins restore
  $("#statusFilters").innerHTML = list.map(([key, label]) => `
    <button type="button" class="chip ${filter === key ? "active" : ""}" data-filter="${key}" role="tab" aria-selected="${filter === key}">
      ${label}${key !== "archived" ? ` <span class="chip-count hidden" data-count="${key}"></span>` : ""}
    </button>`).join("");
}

function bind() {
  if (bound) return;
  bound = true;

  $("#statusFilters").addEventListener("click", e => {
    const chip = e.target.closest("[data-filter]");
    if (!chip || chip.dataset.filter === filter) return;
    filter = chip.dataset.filter;
    pageLimit = PAGE_SIZE;
    skuResults = null;
    show("#skuSearchBar", false);
    $$("#statusFilters .chip").forEach(c => {
      c.classList.toggle("active", c === chip);
      c.setAttribute("aria-selected", String(c === chip));
    });
    $("#requestBody").innerHTML = "";
    subscribe();
  });

  $("#searchInput").addEventListener("input", e => { if (!e.target.value) clearSkuSearch(); else render(); });
  $("#searchInput").addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); searchSku(); }
    if (e.key === "Escape" && e.target.value) { e.target.value = ""; clearSkuSearch(); }
  });
  $("#clearSkuSearch").addEventListener("click", () => { $("#searchInput").value = ""; clearSkuSearch(); $("#searchInput").focus(); });
  $("#loadMoreBtn").addEventListener("click", () => {
    pageLimit += PAGE_SIZE;
    $("#loadMoreBtn").disabled = true;
    subscribe();
    setTimeout(() => { $("#loadMoreBtn").disabled = false; }, 600);
  });

  $("#requestBody").addEventListener("click", async e => {
    const copy = e.target.closest("[data-copy-email]");
    if (copy) {
      await copyText(copy.dataset.copyEmail);
      toast(`Copied ${copy.dataset.copyEmail}`, "success", 2500);
      return;
    }
    const btn = e.target.closest("[data-act]");
    if (!btn || btn.disabled) return;
    const r = (skuResults || rows).find(x => x.id === btn.dataset.id);
    if (r) act(btn.dataset.act, r);
  });
}

function visibleRows() {
  if (skuResults) return skuResults;
  const s = $("#searchInput").value.trim().toLowerCase();
  if (!s) return rows;
  return rows.filter(r =>
    [r.name, r.subject, r.instructions, ...(r.workTypes || []), r.createdBy?.email, r.createdBy?.name, r.assignedTo?.email, r.assignedTo?.name]
      .some(v => String(v || "").toLowerCase().includes(s)) ||
    (r.skuCodes || []).some(c => c.toLowerCase().includes(s)));
}

function render(loadError = "") {
  const user = getUser();
  if (!user) return;
  const list = loadError ? [] : visibleRows();
  $("#requestBody").innerHTML = list.map(r => rowHtml(r, user)).join("");
  const searchText = $("#searchInput").value.trim();
  show("#emptyState", list.length === 0 && loaded);
  if (loadError) {
    $("#emptyTitle").textContent = "Couldn't load requests";
    $("#emptyText").textContent = loadError;
  } else if (skuResults || searchText) {
    $("#emptyTitle").textContent = "No matching requests";
    $("#emptyText").textContent = skuResults
      ? "No request contains this SKU code. Check the code and try again."
      : "Nothing on this page matches your search. Press Enter to search all requests by SKU code.";
  } else {
    $("#emptyTitle").textContent = FILTER_EMPTY[filter] || "No requests here";
    $("#emptyText").textContent = filter === "all"
      ? (user.canRequest ? "Click “Raise request” to add the first one." : "New requests will appear here.")
      : filter === "archived" ? `Deleted requests are kept here for ${DELETE_AFTER_DAYS} days so you can restore them, then they're removed permanently.` : "";
  }
}

const firstLine = s => String(s || "").split("\n")[0];
const fmtShort = d => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
const iconLink = (href, label, svg, extra = "") => {
  const url = safeUrl(href);
  return url ? `<a class="file-ico" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(label)}" aria-label="${esc(label)}">${svg}${extra}</a>` : "";
};
// Latest set of request files (v1, v2… after the requester sends revised files)
export function latestFiles(r) {
  const v = Array.isArray(r.fileVersions) && r.fileVersions.length ? r.fileVersions[r.fileVersions.length - 1] : null;
  return v ? { link: v.link, label: `v${v.v}`, count: r.fileVersions.length } : r.requestFolder ? { link: r.requestFolder.link, label: "", count: 1 } : null;
}

function workTypesHtml(types) {
  if (!types?.length) return `<span class="muted small">—</span>`;
  const shown = types.slice(0, 2).map(t => `<span class="wt-tag" title="${esc(t)}">${esc(t)}</span>`).join("");
  const more = types.length > 2
    ? `<button type="button" class="wt-tag wt-more" data-pop="${esc(types.join("|"))}" data-pop-list data-pop-title="Type of work" aria-label="All ${types.length} types of work">+${types.length - 2}</button>` : "";
  return `<div class="wt-cell">${shown}${more}</div>`;
}

function rowHtml(r, user) {
  const id = esc(r.id);
  const mine = r.assignedTo?.email === user.email;
  const archivedView = filter === "archived" || r.archived;
  const busy = busyId === r.id ? "disabled" : "";
  const b = (act, label, cls = "btn-outline") =>
    `<button type="button" class="btn btn-sm ${cls}" data-act="${act}" data-id="${id}" ${busy}>${label}</button>`;

  // Admin: everything. Contributor: edit/delete own requests. Editor: start + upload.
  const owns = r.createdBy?.email === user.email;
  const manage = user.isAdmin || (user.role === "contributor" && owns); // edit, delete, restore
  const pause = user.isAdmin || mine || owns;                           // hold, resume
  const ib = (act, label, svg, cls = "") =>
    `<button type="button" class="icon-btn act-icon ${cls}" data-act="${act}" data-id="${id}" title="${label}" aria-label="${label} ${esc(r.name)}" ${busy}>${svg}</button>`;
  const editIcon = ib("edit", "Edit", ICONS.edit);
  const deleteIcon = ib("delete", "Delete", ICONS.trash, "danger");
  const editDelete = manage ? [editIcon, deleteIcon] : [];
  let actions = [];
  const delDays = r.archived ? daysSinceDeleted(r) : 0;
  if (archivedView) actions = user.isAdmin && delDays < DELETE_AFTER_DAYS ? [b("restore", "Restore")] : [];
  else if (r.status === "open") actions = [...(user.canWork ? [b("start", "Start work", "btn-primary")] : []), ...editDelete];
  // In progress: owner/admin still see Delete, which explains why it can't be deleted and offers Hold instead
  else if (r.status === "in_progress") actions = [...(pause ? [b("hold", "Hold")] : []), ...(manage ? [deleteIcon] : [])];
  else if (r.status === "on_hold") actions = [
    ...(manage ? [b("edit", "Fix", mine ? "btn-outline" : "btn-primary")] : []),
    ...(pause ? [b("resume", "Resume", mine ? "btn-primary" : "btn-outline")] : []),
    ...(manage ? [deleteIcon] : [])];
  else if (r.status === "completed") actions = manage ? [deleteIcon] : [];
  let actionCell = actions.join("");
  if (!actions.length && r.assignedTo && !mine && r.status !== "completed" && !archivedView) {
    actionCell = `<span class="with-chip">${avatarHtml(r.assignedTo.name, r.assignedTo.email)}<span class="clip">With ${esc(r.assignedTo.name)}</span></span>`;
  } else if (!actions.length && archivedView) {
    actionCell = `<span class="muted">—</span>`;
  } else if (!actions.length && r.status === "completed") {
    actionCell = `<span class="done-text">${ICONS.check.replace(/28/g, "15")} Done${r.output?.lastUploadBy?.name ? `<span class="muted"> · ${esc(r.output.lastUploadBy.name)}</span>` : ""}</span>`;
  } else if (!actions.length) {
    actionCell = `<span class="muted">—</span>`;
  }
  const canUpload = user.canWork && !archivedView && r.status === "in_progress" && mine;
  if (canUpload) actionCell = b("upload", "Upload", "btn-primary") + actionCell;

  // Request files: the sheet, then one icon per version (v1, v2, v3…), newest highlighted
  const versions = Array.isArray(r.fileVersions) ? r.fileVersions : [];
  const shownV = versions.slice(-3);
  const olderV = versions.slice(0, -3);
  const reqFiles = [
    r.excel ? iconLink(r.excel.link, r.excel.name === "Google Sheet" ? "Google Sheet" : "Excel sheet", ICONS.sheet) : "",
    olderV.length ? `<span class="ver-more" data-pop="${esc(olderV.map(v => `v${v.v}`).join("|"))}" data-pop-list data-pop-title="Earlier versions (open from the details)">+${olderV.length}</span>` : "",
    ...shownV.map((v, i) => {
      const latest = i === shownV.length - 1;
      const url = safeUrl(v.link);
      return url ? `<a class="ver-ico${latest ? " is-latest" : ""}" href="${esc(url)}" target="_blank" rel="noopener noreferrer"
        title="Request files v${esc(v.v)}${latest && versions.length > 1 ? " (latest)" : ""}${v.at?.toDate ? ` · ${esc(formatDate(v.at))}` : ""}" aria-label="Request files version ${esc(v.v)}">${ICONS.folderSm}<span>v${esc(v.v)}</span></a>` : "";
    }),
    !versions.length && r.requestFolder ? iconLink(r.requestFolder.link, "Request files", ICONS.folderSm) : ""
  ].join("") || `<span class="muted">—</span>`;
  // Output: the editor's images (viewer) and the output folder
  const outFiles = r.output ? [
    `<button type="button" class="file-ico is-output" data-act="files" data-id="${id}" title="Edited images: view ${plural(r.output.fileCount, "file")}" aria-label="View edited images">${ICONS.output}<span class="ico-count">${Number(r.output.fileCount) || 0}</span></button>`,
    iconLink(r.output.folderLink, "Output folder in Drive", ICONS.ext)
  ].join("") : `<span class="muted">—</span>`;

  const total = Number(r.skuCount) || 0;
  const done = Number(r.skusDelivered) || 0;
  const pct = total ? Math.round(done / total * 100) : 0;
  const progress = (r.status === "completed" || done > 0) && !r.archived
    ? `<div class="mini-progress" title="${done} of ${plural(total, "SKU")} delivered"><span style="width:${r.status === "completed" ? 100 : pct}%"></span></div><div class="muted xsmall">${r.status === "completed" ? `${plural(total, "SKU")} delivered` : `${done} of ${total} SKUs`}</div>` : "";

  const prio = r.priority && !["normal", "medium"].includes(r.priority)
    ? `<span class="prio-pill prio-${esc(r.priority)}">${esc(priorityLabel(r.priority))}</span>` : "";
  const overdue = isOverdue(r.dueDate, r.status);
  const created = r.createdAt?.toDate ? r.createdAt.toDate() : null;
  const instr = String(r.instructions || "").trim();
  const holdReason = r.status === "on_hold" && r.holdReason && !r.archived
    ? `<button type="button" class="hold-chip" data-pop="${esc(r.holdReason)}" data-pop-title="Why it's on hold" data-act="details" data-id="${id}">${esc(firstLine(r.holdReason))}</button>` : "";

  return `
    <tr class="req-row st-${esc(r.status)}${r.archived ? " is-archived" : ""}">
      <td class="name-cell">
        <button type="button" class="link-btn title-btn" data-act="details" data-id="${id}" title="Open details of ${esc(r.name)}">${esc(r.name)}</button>
        <div class="req-subject-row">
          <span class="req-subject clip" title="${esc(r.subject)}">${esc(r.subject)}</span>
          ${instr ? `<button type="button" class="instr-btn" data-pop="${esc(instr)}" data-pop-title="Instructions" data-act="details" data-id="${id}" aria-label="Instructions: ${esc(firstLine(instr))}">${ICONS.note}</button>` : ""}
        </div>
        <div class="req-meta">
          <span>${plural(r.skuCount, "SKU")}</span><span class="dot-sep"></span><span>${plural(r.imageCount, "image")}</span>${prio}
        </div>
      </td>
      <td class="type-cell" data-label="Type of work">${workTypesHtml(r.workTypes)}</td>
      <td class="person-cell" data-label="Requested by">
        <div class="person">${avatarHtml(r.createdBy?.name, r.createdBy?.email)}
          <div class="min0">
            <div class="clip person-name">${esc(r.createdBy?.name)}</div>
            ${r.createdBy?.email ? `<div class="copy-wrap"><span class="muted xsmall clip" title="${esc(r.createdBy.email)}">${esc(r.createdBy.email)}</span>
              <button type="button" class="copy-btn" data-copy-email="${esc(r.createdBy.email)}" title="Copy email" aria-label="Copy ${esc(r.createdBy.email)}">${ICONS.copy}</button></div>` : ""}
          </div>
        </div>
      </td>
      <td class="date-cell" data-label="Dates">
        <div class="date-line" title="Raised ${esc(formatDate(r.createdAt))}"><span class="muted xsmall">Raised</span> ${created ? fmtShort(created) : "—"}</div>
        <div class="date-line ${overdue ? "overdue" : ""}"><span class="${overdue ? "" : "muted"} xsmall">${overdue ? "Overdue" : "Due"}</span> ${r.dueDate ? formatDay(r.dueDate).replace(/ \d{4}$/, "") : "—"}</div>
      </td>
      <td class="status-cell" data-label="Status">
        ${badge(r.status)}
        ${holdReason}
        ${r.archived ? deletedNote(r, delDays) : progress}
      </td>
      <td class="files-cell" data-label="Request files"><div class="file-icons">${reqFiles}</div></td>
      <td class="files-cell out-cell" data-label="Output"><div class="file-icons">${outFiles}</div></td>
      <td class="action-cell"><div class="action-row">${actionCell}</div></td>
      <td class="center history-cell"><button type="button" class="icon-btn" data-act="history" data-id="${id}" title="History" aria-label="History of ${esc(r.name)}">${ICONS.history}</button></td>
    </tr>`;
}

function deletedNote(r, days) {
  const on = removalDate(r).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const deleted = r.archivedAt?.toDate ? r.archivedAt.toDate().toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : "";
  if (days >= DELETE_AFTER_DAYS) return `<div class="small removal-soon">Being removed permanently</div>`;
  return `<div class="muted small">Deleted ${esc(deleted)}</div>
    <div class="small ${days >= REMIND_AFTER_DAYS ? "removal-soon" : "muted"}">Removed on ${esc(on)}</div>`;
}

/* ---------- actions ---------- */
// Someone is working on it: say so plainly, and offer "Put on hold instead" → then "Delete now"
function explainNoDelete(r) {
  const editor = r.assignedTo?.name || "An editor";
  confirmDialog({
    title: "This request can't be deleted now",
    message: `<p><strong>${esc(editor)}</strong> has started work on <strong>${esc(r.name)}</strong>, so it can't be deleted while they're working on it.</p>
      <p>If you don't need it any more, put it on hold instead. ${esc(editor)} gets a message to stop. Once it's on hold, you can delete it.</p>`,
    confirmLabel: "Put on hold instead",
    cancelLabel: "Keep it",
    onConfirm: () => openHold(r, {
      reason: "Not needed any more. Please stop work on this request.",
      note: `Tell ${esc(editor)} why you're stopping this request. You can delete it after this.`,
      onDone: held => toast(`"${held.name}" is on hold. ${editor} has been told to stop.`, "success", 15000, {
        label: "Delete now",
        onClick: () => act("delete", held)
      })
    })
  });
}

// Called inside the click, so Google's permission popup (for the email) is allowed to open.
async function run(r, fn, okMsg, okAction = null) {
  const tokenReady = ensureGoogleToken();
  tokenReady.catch(() => {});
  busyId = r.id;
  render();
  try {
    const res = await fn();
    toast(okMsg, "success", okAction ? 12000 : 5000, okAction);
    emailAfter(r.id, res?.historyId, tokenReady);
  } catch (err) {
    toast(reportError(err, "request action"), "error");
  } finally {
    busyId = null;
    render();
  }
}

export function act(type, r) {
  const user = getUser();
  const name = `<strong>${esc(r.name)}</strong>`;
  switch (type) {
    case "start":
      confirmDialog({
        title: "Start work?",
        message: `<p>${name} will be assigned to you and its status will change to <b>In progress</b>.</p>`,
        confirmLabel: "Start work",
        onConfirm: () => run(r, () => startWork(user, r.id), "Work started. The request is now In progress.")
      });
      break;
    case "resume":
      run(r, () => resumeRequest(user, r.id), "Resumed. The request is In progress again.");
      break;
    case "delete":
      if (r.status === "in_progress") { explainNoDelete(r); break; }
      confirmDialog({
        title: "Delete this request?",
        message: `<p>${name} will be deleted. It's kept for <b>${DELETE_AFTER_DAYS} days</b> in case you need it back${user.isAdmin
          ? `: you can restore it from <b>Deleted</b>.`
          : `: to restore it, contact an admin through <b>Help &amp; support</b> or by email.`}
          After ${DELETE_AFTER_DAYS} days its details, SKU list and history are removed permanently. Files in Google Drive are kept.</p>`,
        confirmLabel: "Delete request",
        danger: true,
        typeToConfirm: "DELETE",
        onConfirm: () => run(r, () => archiveRequest(user, r.id),
          user.isAdmin
            ? `Request deleted. It's kept for ${DELETE_AFTER_DAYS} days. You can restore it from Deleted.`
            : `Request deleted. It's saved for ${DELETE_AFTER_DAYS} days. To restore it, contact an admin.`,
          user.isAdmin ? null : {
            label: "Contact admin",
            onClick: () => openNewTicket({ type: "question", subject: `Please restore "${r.name}"`, message: `Please restore the request "${r.name}" (ID ${r.id}). I deleted it by mistake.` })
          })
      });
      break;
    case "restore":
      run(r, () => restoreRequest(user, r.id), "Request restored.");
      break;
    case "edit": openRequestForm(r); break;
    case "hold": openHold(r); break;
    case "upload": openUpload(r); break;
    case "files": openFiles(r); break;
    case "history": openHistory(r); break;
    case "details": openDetails(r, act); break;
    case "report": openNewTicket({ type: "problem", subject: `Problem with "${r.name}"`.slice(0, 120), request: { id: r.id, name: r.name } }); break;
  }
}