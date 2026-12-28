// Shared helpers: DOM, modals, dialogs, toasts, friendly errors, formatting.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

// Only http(s) links are ever put in an href (blocks javascript: and data: links from sheets or edits).
export function safeUrl(url) {
  const s = String(url || "").trim();
  return /^https?:\/\//i.test(s) ? s : "";
}

export function show(el, visible = true) {
  const node = typeof el === "string" ? $(el) : el;
  if (node) node.classList.toggle("hidden", !visible);
}

export const plural = (n, word, many = `${word}s`) => `${Number(n) || 0} ${Number(n) === 1 ? word : many}`;

/* ---------- Errors ----------
   AppError: a message written for the person using the app. It is shown as it is.
   Anything else (Firebase, Google, network, code bugs) is turned into a plain message by friendlyError(),
   and the technical detail goes to the browser console only. */
export class AppError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = "AppError";
    this.userFacing = true;
    Object.assign(this, extra);
  }
}

const CONTACT = "If this keeps happening, contact your admin.";
const GENERIC = `Something went wrong. Please try again. ${CONTACT}`;

const FIRESTORE_MSG = {
  "permission-denied": "You don't have permission to do this. Your access may have changed, so refresh the page. " + CONTACT,
  "unauthenticated": "Your session has ended. Refresh the page and sign in again.",
  "unavailable": "Can't reach the server. Check your internet connection and try again.",
  "deadline-exceeded": "The server took too long to respond. Please try again.",
  "resource-exhausted": "Too many requests right now. Wait a minute and try again.",
  "not-found": "This item no longer exists. It may have been deleted. Refresh the page.",
  "already-exists": "This item already exists.",
  "aborted": "Someone else changed this at the same moment. Refresh the page and try again.",
  "failed-precondition": "This view isn't available yet. " + CONTACT,
  "cancelled": "The action was cancelled. Please try again.",
  "invalid-argument": "Some of the details aren't valid. Check them and try again.",
  "internal": GENERIC,
  "unknown": GENERIC
};

const AUTH_MSG = {
  "auth/popup-blocked": "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.",
  "auth/network-request-failed": "Can't reach Google. Check your internet connection and try again.",
  "auth/too-many-requests": "Too many sign-in attempts. Wait a few minutes and try again.",
  "auth/user-disabled": "This account has been disabled. " + CONTACT,
  "auth/unauthorized-domain": "Sign-in isn't available from this web address. " + CONTACT,
  "auth/operation-not-allowed": "Google sign-in isn't turned on for this app. " + CONTACT,
  "auth/internal-error": "Sign-in failed. Please try again.",
  "auth/web-storage-unsupported": "Your browser is blocking cookies or storage. Allow them for this site, or try another browser."
};

const DRIVE_REASON_MSG = {
  storageQuotaExceeded: "The shared drive is out of storage. " + CONTACT,
  teamDriveFileLimitExceeded: "The shared drive has reached its file limit. " + CONTACT,
  numChildrenInNonRootLimitExceeded: "This Drive folder has too many files. " + CONTACT,
  uploadLimitExceeded: "You've reached Google Drive's daily upload limit. Try again tomorrow, or ask a colleague to upload.",
  dailyLimitExceeded: "Google Drive's daily limit was reached. Try again tomorrow.",
  insufficientFilePermissions: "You don't have access to this Drive file or folder. Ask your admin to add you to the shared drive.",
  teamDriveMembershipRequired: "You aren't a member of the shared drive. Ask your admin to add you.",
  fileNotExportable: "This link isn't a Google Sheet. Paste the link of a Google Sheet.",
  cannotExportFile: "This Google Sheet can't be read. Ask its owner to allow downloads, or upload it as an Excel file.",
  exportSizeLimitExceeded: "This Google Sheet is too large to load. Download it as Excel and upload the file instead."
};

function googleApiMessage(err) {
  const s = err.status;
  if (err.reason && DRIVE_REASON_MSG[err.reason]) return DRIVE_REASON_MSG[err.reason];
  if (s === 401) return "Your Google session expired. Please try again.";
  if (s === 403 && /rate|quota/i.test(err.reason || "")) return "Google is busy right now. Wait a minute and try again.";
  if (s === 403) return "Google refused access. Make sure you can open this file or folder in Drive. " + CONTACT;
  if (s === 404) return "The Drive file or folder couldn't be found. It may have been moved or deleted, or you don't have access to it.";
  if (s === 429) return "Google is busy right now. Wait a minute and try again.";
  if (s === 400) return "Google couldn't process this request. Please try again. " + CONTACT;
  if (s >= 500) return "Google's servers are having trouble. Please try again in a few minutes.";
  return null;
}

/** A message a person can act on, never a technical one. */
export function friendlyError(err, fallback = GENERIC) {
  if (!err) return fallback;
  if (err.userFacing) return err.message;
  const code = String(err.code || "");
  if (code.startsWith("auth/")) return AUTH_MSG[code] || "Sign-in failed. Please try again.";
  if (err.name === "FirebaseError" || code in FIRESTORE_MSG) {
    const key = code.replace(/^firestore\//, "");
    if (FIRESTORE_MSG[key]) return FIRESTORE_MSG[key];
  }
  if (err.status) {
    const m = googleApiMessage(err);
    if (m) return m;
  }
  if (!navigator.onLine || err instanceof TypeError && /fetch|network|load failed/i.test(err.message)) {
    return "You seem to be offline. Check your internet connection and try again.";
  }
  return fallback;
}

// The last error, attached to a problem report so admins see what went wrong.
let lastError = null;
export const getLastError = () => lastError;

/** Log the technical detail for the developer, return the friendly message. */
export function reportError(err, context = "") {
  if (!err?.userFacing) console.error(`[ImageRequests]${context ? " " + context : ""}`, err);
  const message = friendlyError(err);
  lastError = {
    message,
    context,
    technical: [err?.code, err?.status, err?.reason, err?.name, String(err?.message || err || "")]
      .filter(Boolean).join(" · ").slice(0, 400),
    at: new Date().toISOString()
  };
  return message;
}

/* ---------- Modal ---------- */
// modal({ title, subtitle, size: "md"|"lg"|"xl", body, footer, toolbar, backdropClose }) → controller
const openModals = [];

export function modal({ title, subtitle = "", size = "md", body = "", footer = "", toolbar = "", backdropClose = true }) {
  const el = document.createElement("div");
  el.className = "modal";
  const titleId = `m-title-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  el.innerHTML = `
    <div class="modal-box ${size}" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1">
      <div class="modal-head">
        <div class="min0"><h2 class="ellipsis m-title" id="${titleId}"></h2><div class="muted small m-sub">${subtitle}</div></div>
        <button type="button" class="icon-btn m-x" aria-label="Close">&times;</button>
      </div>
      ${toolbar ? `<div class="modal-toolbar">${toolbar}</div>` : ""}
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ""}
    </div>`;
  el.querySelector(".m-title").textContent = title;
  el.querySelector(".m-title").title = title;

  const returnFocus = document.activeElement;
  let locked = false;
  let beforeClose = null;
  const closers = [];
  const onKey = e => {
    if (e.key === "Escape" && openModals[openModals.length - 1] === ctl) { e.stopPropagation(); ctl.close(); }
  };
  const ctl = {
    el,
    body: el.querySelector(".modal-body"),
    $: sel => el.querySelector(sel),
    $$: sel => [...el.querySelectorAll(sel)],
    close(force = false) {
      if (!el.isConnected) return true;
      if (locked && !force) { toast("Please wait until the current task finishes."); return false; }
      if (!force && beforeClose && beforeClose() === false) return false;
      el.remove();
      document.removeEventListener("keydown", onKey);
      const i = openModals.indexOf(ctl);
      if (i >= 0) openModals.splice(i, 1);
      if (!openModals.length) document.body.classList.remove("no-scroll");
      closers.forEach(fn => { try { fn(); } catch (err) { console.error(err); } });
      if (returnFocus?.isConnected) returnFocus.focus?.({ preventScroll: true });
      return true;
    },
    lock(v) { locked = v; el.querySelector(".m-x").disabled = v; },
    onClose(fn) { closers.push(fn); },
    // fn() returns false to keep the modal open (e.g. to ask "Discard changes?")
    setBeforeClose(fn) { beforeClose = fn; }
  };
  let downOnBackdrop = false;
  el.addEventListener("mousedown", e => { downOnBackdrop = e.target === el; });
  el.addEventListener("mouseup", e => {
    if (backdropClose && downOnBackdrop && e.target === el) ctl.close();
    downOnBackdrop = false;
  });
  el.addEventListener("click", e => {
    if (e.target.closest(".m-x") || e.target.closest("[data-close]")) ctl.close();
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(el);
  document.body.classList.add("no-scroll");
  openModals.push(ctl);
  requestAnimationFrame(() => {
    const first = el.querySelector(".modal-body [autofocus], .modal-body input:not([type=file]):not([disabled]), .modal-body textarea, .modal-body select");
    (first || el.querySelector(".modal-box")).focus({ preventScroll: true });
  });
  return ctl;
}

/* ---------- Confirm dialog ----------
   onConfirm runs inside the click on the confirm button, so it may open Google's permission popup. */
export function confirmDialog({
  title, message = "", confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false, typeToConfirm = "", onConfirm
}) {
  const m = modal({
    title,
    body: `
      <div class="confirm-msg">${message}</div>
      ${typeToConfirm ? `
        <label class="form-label confirm-type"><span>Type <b>${esc(typeToConfirm)}</b> to confirm</span>
          <input class="input c-type" autocomplete="off" spellcheck="false">
        </label>` : ""}`,
    footer: `
      <button type="button" class="btn btn-ghost" data-close>${esc(cancelLabel)}</button>
      <button type="button" class="btn ${danger ? "btn-danger" : "btn-primary"} c-ok" ${typeToConfirm ? "disabled" : ""}>${esc(confirmLabel)}</button>`
  });
  const ok = m.$(".c-ok");
  const input = m.$(".c-type");
  input?.addEventListener("input", () => { ok.disabled = input.value.trim().toUpperCase() !== typeToConfirm.toUpperCase(); });
  input?.addEventListener("keydown", e => { if (e.key === "Enter" && !ok.disabled) ok.click(); });
  if (!input) requestAnimationFrame(() => ok.focus());
  m.confirmed = false;
  ok.addEventListener("click", () => {
    m.confirmed = true;
    m.close(true);
    onConfirm?.();
  });
  return m;
}

/* ---------- Toast ----------
   Error toasts get a "Report" button when app.js sets toast.onReport. */
export function toast(message, type = "info", ms = 5000, action = null) {
  let stack = $(".toast-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.className = "toast-stack";
    stack.setAttribute("role", "status");
    stack.setAttribute("aria-live", "polite");
    document.body.appendChild(stack);
  }
  // Same message already showing: don't stack duplicates
  if ([...stack.children].some(t => t.dataset.msg === message)) return;
  while (stack.children.length >= 4) stack.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.dataset.msg = message;
  const report = !action && type === "error" && typeof toast.onReport === "function";
  el.innerHTML = `<span class="toast-text"></span>
    ${report || action ? `<button type="button" class="toast-action"></button>` : ""}
    <button type="button" class="toast-x" aria-label="Dismiss">&times;</button>`;
  el.querySelector(".toast-text").textContent = message;
  const actBtn = el.querySelector(".toast-action");
  if (actBtn) {
    actBtn.textContent = action ? action.label : "Report";
    actBtn.addEventListener("click", () => { el.remove(); action ? action.onClick() : toast.onReport(message); });
  }
  el.querySelector(".toast-x").addEventListener("click", () => el.remove());
  stack.appendChild(el);
  setTimeout(() => el.remove(), type === "error" ? Math.max(ms, 8000) : ms);
}

/* ---------- Formatting ---------- */
const pad = n => String(n).padStart(2, "0");

export function formatDate(ts) {
  const d = ts?.toDate ? ts.toDate() : ts instanceof Date ? ts : null;
  if (!d || Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
}

export function formatDay(yyyyMmDd) {
  if (!yyyyMmDd || !/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return "—";
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const isOverdue = (due, status) => Boolean(due) && status !== "completed" && due < todayStr();

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function slugify(text, fallback = "Request") {
  const s = String(text || "").normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return s || fallback;
}

export const normSku = s => String(s || "").trim().toUpperCase();

export const initials = name =>
  String(name || "?").split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("") || "?";

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

export function downloadText(filename, text, type = "text/csv") {
  // BOM so Excel opens UTF-8 CSV files (non-English names) correctly
  const url = URL.createObjectURL(new Blob([type === "text/csv" ? "﻿" + text : text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function runPool(items, concurrency, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  }));
}

/* ---------- Labels ---------- */
export const STATUS_LABEL = { open: "Open", in_progress: "In progress", on_hold: "On hold", completed: "Completed" };
export const badge = (status, title = "") =>
  `<span class="badge badge-${esc(status)}" ${title ? `title="${esc(title)}"` : ""}><i class="badge-dot" aria-hidden="true"></i>${STATUS_LABEL[status] || esc(status)}</span>`;

export const PRIORITY_LABEL = { low: "Low", normal: "Normal", medium: "Normal", high: "High", urgent: "Urgent" };
export const priorityLabel = p => PRIORITY_LABEL[p] || "Normal";

export const WORK_TYPES = [
  "Image Editing", "Renaming", "Image Resize", "Hero image", "Multi Pack", "Combo pack", "FNV Hero Image",
  "Made in india logo", "Color may vary", "Swatches", "Authentication", "Product May Vary", "PL Hero Images",
  "Dimension images", "Farmer Image Resize"
];
export const FIELD_LABEL = {
  name: "Request name", subject: "Subject", workTypes: "Type of work", instructions: "Instructions", priority: "Priority", dueDate: "Due date"
};
// A changed field's value, readable (dates and priorities)
export function fieldValue(key, value) {
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return "—";
  if (Array.isArray(value)) return value.join(", ");
  if (key === "dueDate") return formatDay(value);
  if (key === "priority") return priorityLabel(value);
  return String(value);
}

export const EVENT_LABEL = {
  created: "Raised", started: "Started", partial_delivery: "Partial delivery", on_hold: "On hold",
  resumed: "Resumed", edited: "Edited", revised: "New files", completed: "Completed", archived: "Deleted", restored: "Restored"
};

export const ICONS = {
  edit: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`,
  trash: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>`,
  sheet: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16M10 3v18"/></svg>`,
  folderSm: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
  output: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-8 8"/></svg>`,
  eye: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
  note: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>`,
  ext: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`,
  copy: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>`,
  history: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>`,
  folder: `<svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
  uploadFolder: `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5 12 11l2.5 2.5"/></svg>`,
  check: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  pause: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg>`,
  warn: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>`
};
/* ---------- Tool loaders (pencil, brush, pen, ruler) ----------
   <div class="tool-loader" data-tool="brush"></div> anywhere (or a plain .spinner) gets an animated drawing tool.
   SMIL animation: works in every current browser, no script runs per frame. */
const LINES = {
  pencil: "M14 40 C 30 14, 46 14, 56 30 S 84 50, 106 22",
  brush: "M12 34 C 32 22, 48 44, 64 32 S 94 22, 108 32",
  pen: "M12 38 C 22 22, 30 46, 40 32 C 48 20, 54 42, 64 30 C 72 22, 78 40, 88 30 L 108 26",
  ruler: "M16 26 H 104"
};
const GLYPH = {
  pencil: `<g transform="rotate(-38)"><rect x="-31" y="-4" width="5" height="8" rx="1.6" fill="var(--accent)"/><path d="M-26 -4 h19 l7 4 l-7 4 h-19 z" fill="var(--card)" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M-7 -4 l7 4 l-7 4" fill="#F3D9B1" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M-2.4 -1.4 L0 0 L-2.4 1.4z" fill="currentColor"/></g>`,
  brush: `<g transform="rotate(-30)"><rect x="-36" y="-2.4" width="18" height="4.8" rx="2.4" fill="currentColor" opacity=".7"/><rect x="-19" y="-3.6" width="7" height="7.2" rx="1.4" fill="var(--muted)"/><path d="M-12 -4 C -5 -4 -1 -1.8 1 0 C -1 1.8 -5 4 -12 4 z" fill="var(--accent)"/></g>`,
  pen: `<g transform="rotate(-42)"><rect x="-34" y="-3.6" width="20" height="7.2" rx="3.6" fill="currentColor"/><path d="M-14 -3.6 L-5 -2 L0 0 L-5 2 L-14 3.6 z" fill="var(--muted)"/><circle cx="-7" cy="0" r="1" fill="var(--card)"/></g>`,
  ruler: `<g transform="rotate(-62)"><rect x="-30" y="-3.4" width="22" height="6.8" rx="1.6" fill="#F6C344" stroke="currentColor" stroke-width="1.4"/><path d="M-8 -3.4 l8 3.4 l-8 3.4" fill="#F3D9B1" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></g>`
};
export function toolSvg(tool = "pencil") {
  const t = LINES[tool] ? tool : "pencil";
  const d = LINES[t];
  const brush = t === "brush";
  const ruler = t === "ruler" ? `<g class="tl-ruler"><rect x="10" y="32" width="100" height="14" rx="3"/>${
    Array.from({ length: 19 }, (_, i) => `<line x1="${15 + i * 5}" y1="32" x2="${15 + i * 5}" y2="${i % 2 ? 36 : 39}"/>`).join("")}</g>` : "";
  const timing = `dur="2.2s" repeatCount="indefinite" keyTimes="0;.72;1"`;
  return `<svg class="tl-svg" viewBox="0 0 120 56" aria-hidden="true" focusable="false">
    ${ruler}
    <path class="tl-trace" d="${d}"/>
    <path class="tl-line${brush ? " is-paint" : ""}" d="${d}" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100">
      <animate attributeName="stroke-dashoffset" values="100;0;0" ${timing}/>
      <animate attributeName="opacity" values="1;1;0" ${timing}/>
    </path>
    <g class="tl-tool">${GLYPH[t]}
      <animateMotion path="${d}" rotate="0" keyPoints="0;1;1" calcMode="linear" ${timing}/>
    </g>
  </svg>`;
}
export const loaderHtml = (tool = "pencil", label = "") =>
  `<div class="tool-loader" data-tool="${tool}" role="status" aria-label="${esc(label || "Loading")}">${toolSvg(tool)}${label ? `<span class="tl-label">${esc(label)}</span>` : ""}</div>`;

// Fill every empty loader (static ones in index.html, and .spinner made by any module)
function fillLoaders(root = document) {
  root.querySelectorAll?.(".tool-loader:not([data-filled]), .spinner:not([data-filled])").forEach(el => {
    el.dataset.filled = "1";
    if (el.classList.contains("spinner")) { el.classList.add("tool-loader", "is-mini"); el.dataset.tool = el.dataset.tool || "pencil"; }
    if (!el.querySelector("svg")) el.insertAdjacentHTML("afterbegin", toolSvg(el.dataset.tool));
  });
}
if (typeof document !== "undefined") {
  fillLoaders();
  new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => {
    if (n.nodeType === 1) { if (n.matches?.(".tool-loader, .spinner")) fillLoaders(n.parentNode || document); else fillLoaders(n); }
  }))).observe(document.documentElement, { childList: true, subtree: true });
}

/** A card with a drawing tool over a modal or the whole page, while something saves.
 *  const busy = busyOverlay({ tool: "pen", title: "Raising your request", text: "Uploading 3 / 12" }); busy.set("…"); busy.close(); */
export function busyOverlay({ tool = "pencil", title = "Working…", text = "", within = null } = {}) {
  const host = within || document.body;
  const el = document.createElement("div");
  el.className = `busy-overlay${within ? " is-inside" : ""}`;
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.innerHTML = `<div class="busy-card">${toolSvg(tool)}<strong class="busy-title"></strong><span class="busy-text muted small"></span></div>`;
  el.querySelector(".busy-title").textContent = title;
  el.querySelector(".busy-text").textContent = text;
  el.dataset.filled = "1";
  host.appendChild(el);
  return {
    set(t, heading) { el.querySelector(".busy-text").textContent = t || ""; if (heading) el.querySelector(".busy-title").textContent = heading; },
    close() { el.classList.add("is-leaving"); setTimeout(() => el.remove(), 160); }
  };
}

/* ---------- Popovers: full text on hover/focus ----------
   <span data-pop="Full text" data-pop-title="Instructions">short…</span> */
let popEl = null, popFor = null, popTimer = 0;
function placePop(target) {
  const r = target.getBoundingClientRect();
  const w = Math.min(380, window.innerWidth - 24);
  popEl.style.maxWidth = `${w}px`;
  const pr = popEl.getBoundingClientRect();
  let left = Math.min(Math.max(12, r.left), window.innerWidth - pr.width - 12);
  let top = r.bottom + 8;
  if (top + pr.height > window.innerHeight - 12) top = Math.max(12, r.top - pr.height - 8);
  popEl.style.left = `${left}px`;
  popEl.style.top = `${top}px`;
}
function openPop(target) {
  clearTimeout(popTimer);
  const text = target.getAttribute("data-pop");
  if (!text) return;
  if (!popEl) {
    popEl = document.createElement("div");
    popEl.className = "popover";
    popEl.setAttribute("role", "tooltip");
    popEl.addEventListener("mouseenter", () => clearTimeout(popTimer));
    popEl.addEventListener("mouseleave", () => closePop());
    document.body.appendChild(popEl);
  }
  popFor = target;
  const title = target.getAttribute("data-pop-title");
  const list = target.hasAttribute("data-pop-list");
  popEl.innerHTML = `${title ? `<div class="pop-title">${esc(title)}</div>` : ""}${list
    ? `<div class="pop-tags">${text.split("|").map(t => `<span class="wt-tag">${esc(t)}</span>`).join("")}</div>`
    : `<div class="pop-body"></div>`}`;
  if (!list) popEl.querySelector(".pop-body").textContent = text;
  popEl.classList.add("is-open");
  placePop(target);
}
function closePop(delay = 0) {
  clearTimeout(popTimer);
  popTimer = setTimeout(() => { popEl?.classList.remove("is-open"); popFor = null; }, delay);
}
if (typeof document !== "undefined") {
  document.addEventListener("mouseover", e => {
    const t = e.target.closest?.("[data-pop]");
    if (t && t !== popFor) openPop(t);
    else if (!t && popFor && !e.target.closest?.(".popover")) closePop(120);
  });
  document.addEventListener("focusin", e => { const t = e.target.closest?.("[data-pop]"); if (t) openPop(t); });
  document.addEventListener("focusout", e => { if (e.target.closest?.("[data-pop]")) closePop(120); });
  document.addEventListener("scroll", () => closePop(), true);
  document.addEventListener("keydown", e => { if (e.key === "Escape") closePop(); });
}

/* ---------- Theme: light / dark / follow the computer ---------- */
const THEME_KEY = "artilo.theme";
export function getThemeChoice() {
  try { return localStorage.getItem(THEME_KEY) || "system"; } catch { return "system"; }
}
const systemDark = () => window.matchMedia?.("(prefers-color-scheme: dark)").matches;
export const isDark = () => document.documentElement.getAttribute("data-theme") === "dark";
const themeListeners = new Set();
export const onThemeChange = fn => { themeListeners.add(fn); return () => themeListeners.delete(fn); };
export function applyTheme(choice = getThemeChoice()) {
  const dark = choice === "dark" || (choice === "system" && systemDark());
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#15151C" : "#4F46E5");
  themeListeners.forEach(fn => { try { fn(dark, choice); } catch { /* ignore */ } });
}
export function setTheme(choice) {
  try { localStorage.setItem(THEME_KEY, choice); } catch { /* ignore */ }
  document.documentElement.classList.add("theme-anim");
  applyTheme(choice);
  setTimeout(() => document.documentElement.classList.remove("theme-anim"), 350);
}
if (typeof window !== "undefined" && window.matchMedia) {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (getThemeChoice() === "system") applyTheme("system"); });
}

/** Small avatar circle with initials */
export const avatarHtml = (name, email = "") => {
  const key = String(email || name || "?").split("@")[0];
  let x = 2166136261;
  for (const ch of key) { x ^= ch.charCodeAt(0); x = Math.imul(x, 16777619) >>> 0; }
  const h = x % 360;
  return `<span class="avatar" style="--av-h:${h}" aria-hidden="true">${esc(initials(name || email))}</span>`;
};
