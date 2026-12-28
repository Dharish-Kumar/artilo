// Help & support: one page for everyone.
// - Everyone: raise a ticket (problem, suggestion, question), see their tickets and the conversation.
// - Admins: also "All tickets": reply, mark resolved, reopen.
// Tickets are stored in the "feedback" collection; replies in feedback/{id}/replies.
import * as CFG from "./config.js";
import {
  db, collection, doc, addDoc, updateDoc, writeBatch, query, where, orderBy, limit,
  onSnapshot, serverTimestamp, increment
} from "./firebase.js";
import { getUser, ensureGoogleToken, ROLE_LABEL } from "./auth.js";
import { $, $$, esc, show, toast, modal, formatDate, reportError, getLastError, copyText, plural, busyOverlay } from "./ui.js";
import { getDocs } from "./firebase.js";
import { getAdminEmails } from "./admins.js";
import { sendEmail } from "./email.js";
import { appVersion } from "./version.js";
import { sendTicketMessage } from "./notifications.js";
import { attachPicker, uploadTicketFiles, attachmentsHtml, attachmentsEmailHtml } from "./ticket-files.js";

// Shown as the contact on the Help & support page. Optional SUPPORT_EMAIL in config.js overrides it.
export const SUPPORT_EMAIL = String(CFG.SUPPORT_EMAIL || "dharishkumar.k@bigbasket.com").toLowerCase();

const TYPES = { problem: "Problem", suggestion: "Suggestion", question: "Question" };
const MAX = 2000;
const STATUS = { new: "Open", resolved: "Resolved" };

let unsubList = null;
let unsubCount = null;
let scope = "mine";
let status = "new";
let tickets = [];
let bound = false;

// app.js tells us how to open a request (go to Requests + its details)
let openRequestFn = null;
export const setTicketRequestOpener = fn => { openRequestFn = fn; };

const ticketTitle = t => t.subject || String(t.message || "").split("\n")[0].slice(0, 90) || "(no subject)";

/* ---------- Mail tag (support contact) ---------- */
const MAIL_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>`;
const COPY_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>`;
export function mailTagHtml(email = SUPPORT_EMAIL) {
  return `<span class="mail-chip">
    <a href="mailto:${esc(email)}" title="Send an email to ${esc(email)}">${MAIL_ICON}<span>${esc(email)}</span></a>
    <button type="button" class="mail-copy" data-copy="${esc(email)}" title="Copy email address" aria-label="Copy ${esc(email)}">${COPY_ICON}</button>
  </span>`;
}
document.addEventListener("click", async e => {
  const b = e.target.closest(".mail-copy");
  if (!b) return;
  await copyText(b.dataset.copy);
  toast(`Copied ${b.dataset.copy}`, "success", 2500);
});

/* ---------- New ticket (everyone) ---------- */
export function openNewTicket({ type = "problem", prefill = "", message = "", subject = "", request = null } = {}) {
  const user = getUser();
  if (!user) return;
  const recentError = getLastError();
  const errorFresh = recentError && Date.now() - Date.parse(recentError.at) < 10 * 60 * 1000;
  const m = modal({
    title: "New support ticket",
    size: "lg",
    backdropClose: false,
    body: `
      <div class="form">
        <div class="to-row"><span class="muted small">To</span> ${mailTagHtml()} <span class="muted small">and the app admins</span></div>
        <div class="form-row two">
          <label>Type
            <select class="input t-type">
              ${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${k === type ? "selected" : ""}>${v}</option>`).join("")}
            </select>
          </label>
          <label>Subject *
            <input class="input t-subject" maxlength="120" placeholder="Upload stops halfway" value="${esc(subject)}">
          </label>
        </div>
        <label><span>Related request <span class="label-opt">(optional: admins can open it from the ticket)</span></span>
          <select class="input t-req"><option value="">None</option>${request ? `<option value="${esc(request.id)}" selected>${esc(request.name)}</option>` : ""}</select>
        </label>
        <label>Message *
          <textarea class="input t-msg" rows="6" maxlength="${MAX}" placeholder="What happened, or what would help? For a problem, tell us what you clicked and what you expected."></textarea>
          <span class="muted small t-count">0 / ${MAX}</span>
        </label>
        <div class="t-attach"></div>
        <label class="check-row"><input type="checkbox" class="t-details" checked>
          <span>Include technical details (app version, browser${errorFresh ? ", the last error shown" : ""}). This helps admins fix problems faster.</span>
        </label>
        <p class="error-text t-error" role="alert"></p>
      </div>`,
    footer: `<button type="button" class="btn btn-ghost" data-close>Cancel</button>
             <button type="button" class="btn btn-primary t-send">Send ticket</button>`
  });
  const msg = m.$(".t-msg");
  const subj = m.$(".t-subject");
  if (prefill) {
    msg.value = `The app showed this message: “${prefill}”\n\nWhat I was doing: `;
    if (!subj.value) subj.value = "Error message in the app";
  } else if (message) msg.value = message;
  // Recent requests for "Related request"
  getDocs(query(collection(db, "requests"), where("archived", "==", false), orderBy("createdAt", "desc"), limit(40)))
    .then(snap => {
      const sel = m.$(".t-req");
      if (!sel) return;
      const keep = sel.value;
      const opts = snap.docs.filter(d => d.id !== request?.id)
        .map(d => `<option value="${esc(d.id)}">${esc(d.data().name)}${d.data().subject ? ` · ${esc(String(d.data().subject).slice(0, 50))}` : ""}</option>`).join("");
      sel.insertAdjacentHTML("beforeend", opts);
      sel.value = keep;
    }).catch(err => console.warn("[ImageRequests] ticket requests", err));
  const picker = attachPicker(m.$(".t-attach"), { pasteTarget: msg, dropTarget: m.$(".form"), onError: e => { m.$(".t-error").textContent = e; } });
  const count = () => { m.$(".t-count").textContent = `${msg.value.length} / ${MAX}`; };
  count();
  msg.addEventListener("input", count);
  requestAnimationFrame(() => { (subj.value ? msg : subj).focus(); });

  m.$(".t-send").addEventListener("click", async () => {
    const text = msg.value.trim();
    const title = subj.value.trim();
    const err = m.$(".t-error");
    [subj, msg].forEach(el => el.removeAttribute("aria-invalid"));
    if (title.length < 3) { err.textContent = "Add a short subject."; subj.setAttribute("aria-invalid", "true"); subj.focus(); return; }
    if (text.length < 5) { err.textContent = "Write a few words about it."; msg.setAttribute("aria-invalid", "true"); msg.focus(); return; }
    const tokenReady = ensureGoogleToken(); // inside the click: may open Google's window for the email and attachments
    tokenReady.catch(() => {});
    const btn = m.$(".t-send");
    btn.disabled = true;
    btn.textContent = "Sending…";
    m.lock(true);
    picker.setDisabled(true);
    err.textContent = "";
    const busy = busyOverlay({ within: m.el.querySelector(".modal-box"), tool: "pen", title: "Sending your ticket", text: picker.files.length ? "Uploading screenshots…" : "" });
    const unlock = () => { busy.close(); m.lock(false); picker.setDisabled(false); btn.disabled = false; btn.textContent = "Send ticket"; };

    let attachments = [];
    if (picker.files.length) {
      try {
        await tokenReady;
        attachments = await uploadTicketFiles(picker.files, user, (done, total) => {
          btn.textContent = `Uploading ${Math.min(done + 1, total)} of ${total}…`;
          busy.set(`Uploading screenshot ${Math.min(done + 1, total)} of ${total}…`);
        });
        btn.textContent = "Sending…";
      } catch (e) {
        unlock();
        err.textContent = `The screenshots couldn't be uploaded. ${reportError(e, "ticket attachments")} Remove them to send the ticket without them.`;
        return;
      }
    }

    const entry = {
      type: m.$(".t-type").value,
      subject: title.slice(0, 120),
      message: text.slice(0, MAX),
      byEmail: user.email, byName: user.name, byRole: user.role,
      status: "new", at: serverTimestamp(), lastUpdateAt: serverTimestamp(), replyCount: 0,
      ...(attachments.length ? { attachments } : {}),
      ...(m.$(".t-req").value ? { requestId: m.$(".t-req").value, requestName: m.$(".t-req").selectedOptions[0].textContent.split(" · ")[0].slice(0, 200) } : {}),
      details: m.$(".t-details").checked ? {
        version: appVersion(),
        page: location.pathname + location.search,
        browser: navigator.userAgent.slice(0, 300),
        screen: `${window.innerWidth}×${window.innerHeight}`,
        lastError: errorFresh ? `${recentError.message} [${recentError.context}] ${recentError.technical}`.slice(0, 600) : ""
      } : null
    };
    let ref;
    try {
      ref = await addDoc(collection(db, "feedback"), entry);
    } catch (e) {
      unlock();
      err.textContent = reportError(e, "ticket save");
      return;
    }
    busy.close();
    m.close(true);
    toast("Ticket sent. You'll get a notification when an admin replies.", "success");
    // Admins: in-app notification + email. The ticket is already saved, so a failed email isn't an error.
    const admins = await getAdminEmails();
    sendTicketMessage(admins, { ticketId: ref.id, subject: entry.subject, event: "ticket_new", message: `${TYPES[entry.type]}: ${entry.subject}` });
    let emailed = false;
    try {
      await tokenReady;
      await sendEmail({ to: [...new Set([SUPPORT_EMAIL, ...admins])], subject: `[Artilo] ${TYPES[entry.type]}: ${entry.subject}`, html: ticketEmailHtml(entry) });
      emailed = true;
    } catch (e) {
      console.warn("[ImageRequests] ticket email", e);
    }
    updateDoc(ref, { emailStatus: emailed ? "sent" : "failed" }).catch(() => {});
  });
}

function ticketEmailHtml(e) {
  const row = (k, v) => v ? `<tr><td style="padding:4px 12px 4px 0;color:#64748B;vertical-align:top">${k}</td><td style="padding:4px 0">${v}</td></tr>` : "";
  return `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#0F172A;background:#F8FAFC;margin:0;padding:24px">
    <div style="max-width:620px;margin:auto;background:#fff;border:1px solid #E2E8F0;border-radius:10px;padding:22px 24px">
      <div style="font-size:12px;color:#64748B;text-transform:uppercase;letter-spacing:.04em">${esc(TYPES[e.type])}</div>
      <div style="font-size:18px;font-weight:bold;margin:4px 0 12px">${esc(e.subject)}</div>
      <div style="white-space:pre-wrap;font-size:14px;line-height:1.5;padding:12px 14px;background:#F8FAFC;border-radius:6px">${esc(e.message)}</div>
      <table style="font-size:13px;margin-top:14px">
        ${row("From", `${esc(e.byName)} (${esc(e.byEmail)}) · ${esc(ROLE_LABEL[e.byRole] || e.byRole)}`)}
        ${row("Request", e.requestId ? `<a href="${esc(location.origin)}/?request=${encodeURIComponent(e.requestId)}">${esc(e.requestName || "Open request")}</a>` : "")}
        ${row("Attachments", attachmentsEmailHtml(e.attachments))}
        ${row("Version", esc(e.details?.version))}
        ${row("Last error", esc(e.details?.lastError))}
      </table>
      <a href="${esc(location.origin)}" style="display:inline-block;margin-top:16px;background:#4F46E5;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px">Open Help &amp; support</a>
    </div></body></html>`;
}

/* ---------- Page ---------- */
/** Admins: live count of open tickets on the sidebar badge. */
export function watchSupportCount() {
  unsubCount?.();
  const u = getUser();
  show("#scopeAll", Boolean(u?.isAdmin));
  if (!u?.isAdmin) { show("#supportBadge", false); return; }
  unsubCount = onSnapshot(query(collection(db, "feedback"), where("status", "==", "new")), snap => {
    const n = snap.size;
    $("#supportBadge").textContent = n > 99 ? "99+" : String(n);
    show("#supportBadge", n > 0);
    $("#allNewCount").textContent = n || "";
  }, err => console.warn("[ImageRequests] ticket count", err));
}

export function initSupportPage() {
  bindPage();
  $("#supportEmailTag").innerHTML = mailTagHtml();
  const u = getUser();
  if (!u.isAdmin && scope === "all") scope = "mine";
  syncChips();
  load();
}

function load() {
  const u = getUser();
  unsubList?.();
  show("#ticketLoading", true);
  $(".tickets-table").classList.toggle("show-from", scope === "all");
  const q = scope === "all"
    ? query(collection(db, "feedback"), ...(status === "all" ? [] : [where("status", "==", status)]), orderBy("at", "desc"), limit(200))
    : query(collection(db, "feedback"), where("byEmail", "==", u.email), orderBy("at", "desc"), limit(100));
  unsubList = onSnapshot(q, snap => {
    tickets = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
    show("#ticketLoading", false);
    render();
  }, err => {
    show("#ticketLoading", false);
    $("#ticketBody").innerHTML = `<tr><td colspan="5"><div class="alert alert-error">Tickets couldn't be loaded. ${esc(reportError(err, "tickets"))}</div></td></tr>`;
  });
}

export const stopSupportPage = () => { unsubList?.(); unsubList = null; };
export function stopSupport() {
  stopSupportPage();
  unsubCount?.(); unsubCount = null;
  tickets = [];
}

function syncChips() {
  $$("#supportScope .chip").forEach(c => { const on = c.dataset.scope === scope; c.classList.toggle("active", on); c.setAttribute("aria-selected", String(on)); });
  $$("#supportStatus .chip").forEach(c => { const on = c.dataset.st === status; c.classList.toggle("active", on); c.setAttribute("aria-selected", String(on)); });
}

function bindPage() {
  if (bound) return;
  bound = true;
  $("#newTicketBtn").addEventListener("click", () => openNewTicket());
  $("#supportScope").addEventListener("click", e => {
    const c = e.target.closest("[data-scope]");
    if (!c || c.dataset.scope === scope) return;
    scope = c.dataset.scope;
    syncChips();
    load();
  });
  $("#supportStatus").addEventListener("click", e => {
    const c = e.target.closest("[data-st]");
    if (!c || c.dataset.st === status) return;
    status = c.dataset.st;
    syncChips();
    if (scope === "all") load(); else render();
  });
  $("#ticketBody").addEventListener("click", e => {
    const tr = e.target.closest("tr[data-id]");
    if (tr) openTicket(tr.dataset.id);
  });
  $("#ticketBody").addEventListener("keydown", e => {
    const tr = e.target.closest("tr[data-id]");
    if (tr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openTicket(tr.dataset.id); }
  });
}

function render() {
  const list = scope === "all" || status === "all" ? tickets : tickets.filter(t => t.status === status);
  $("#ticketBody").innerHTML = list.length ? list.map(t => `
    <tr data-id="${esc(t.id)}" tabindex="0" class="ticket-row ${t.status === "resolved" ? "is-resolved" : ""}">
      <td>
        <div class="ticket-title"><span class="fb-type-pill fb-${esc(t.type)}">${esc(TYPES[t.type] || t.type)}</span> <span class="strong">${esc(ticketTitle(t))}</span>${t.requestName ? ` <span class="wt-tag" title="Related request">${esc(t.requestName)}</span>` : ""}${t.attachments?.length ? ` <span class="muted small" title="${plural(t.attachments.length, "attachment")}">📎 ${t.attachments.length}</span>` : ""}</div>
        <div class="muted small clip">${esc(String(t.message || "").replace(/\s+/g, " ").slice(0, 140))}</div>
      </td>
      <td class="col-from"><div class="clip">${esc(t.byName)}</div><div class="muted small clip">${esc(ROLE_LABEL[t.byRole] || "")}</div></td>
      <td><span class="badge ${t.status === "resolved" ? "badge-completed" : "badge-open"}">${STATUS[t.status] || t.status}</span></td>
      <td class="nowrap">${t.replyCount || (t.adminReply ? 1 : 0) ? plural(t.replyCount || 1, "reply", "replies") : `<span class="muted">—</span>`}</td>
      <td class="nowrap">${formatDate(t.lastUpdateAt || t.resolvedAt || t.at)}${t.lastReplyBy ? `<div class="muted small clip">by ${esc(t.lastReplyBy)}</div>` : ""}</td>
    </tr>`).join("")
    : `<tr><td colspan="5"><div class="empty"><p class="strong">${status === "resolved" ? "No resolved tickets" : status === "new" ? "No open tickets" : "No tickets yet"}</p>
        <p class="muted">${scope === "mine" ? "Found a problem or have an idea? Click “New ticket”." : ""}</p></div></td></tr>`;
}

/* ---------- One ticket: conversation ---------- */
export function openTicket(id) {
  const me = getUser();
  let ticket = null;
  let replies = [];
  const m = modal({
    title: "Ticket",
    size: "lg",
    body: `<div class="spinner"></div>`,
    footer: `<span class="tk-actions"></span><button type="button" class="btn btn-ghost" data-close>Close</button>`
  });
  const stopTicket = onSnapshot(doc(db, "feedback", id), snap => {
    if (!snap.exists()) { m.body.innerHTML = `<div class="alert alert-error">This ticket couldn't be found.</div>`; return; }
    ticket = { id, ...snap.data({ serverTimestamps: "estimate" }) };
    paint();
  }, err => { m.body.innerHTML = `<div class="alert alert-error">This ticket couldn't be opened. ${esc(reportError(err, "ticket"))}</div>`; });
  const stopReplies = onSnapshot(query(collection(db, "feedback", id, "replies"), orderBy("at", "asc"), limit(200)), snap => {
    replies = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
    if (ticket) paint();
  }, err => console.warn("[ImageRequests] replies", err));
  m.onClose(() => { stopTicket(); stopReplies(); });

  let draft = "";
  let picker = null;
  // Put files back into a freshly drawn picker (it has no public "add", so go through its input)
  function pendingFiles(files) {
    const dt = new DataTransfer();
    files.forEach(f => dt.items.add(f));
    const input = m.$(".tk-attach .att-input");
    input.files = dt.files;
    input.dispatchEvent(new Event("change"));
  }
  function paint() {
    const t = ticket;
    const isOwner = t.byEmail === me.email;
    const canReply = me.isAdmin || isOwner;
    const d = t.details || {};
    const keepFocus = document.activeElement?.classList.contains("tk-reply");
    if (m.$(".tk-reply")) draft = m.$(".tk-reply").value;
    m.$(".m-title").textContent = ticketTitle(t);
    m.$(".m-sub").innerHTML = `${esc(TYPES[t.type] || t.type)} · from ${esc(t.byName)} · ${formatDate(t.at)}`;
    const thread = [
      ...(t.adminReply && !replies.length ? [{ text: t.adminReply, byName: t.resolvedBy || "Admin", byRole: "admin", at: t.resolvedAt }] : []),
      ...replies
    ];
    m.body.innerHTML = `
      <div class="tk-status">
        <span class="badge ${t.status === "resolved" ? "badge-completed" : "badge-open"}">${STATUS[t.status] || t.status}</span>
        ${t.requestId ? `<button type="button" class="btn btn-outline btn-sm tk-open-req" title="Open the request this ticket is about">Open request: ${esc(t.requestName || "details")} →</button>` : ""}
        ${t.status === "resolved" && t.resolvedBy ? `<span class="muted small">Resolved by ${esc(t.resolvedBy)}${t.resolvedAt ? ` · ${formatDate(t.resolvedAt)}` : ""}</span>` : ""}
      </div>
      <div class="tk-thread">
        <div class="tk-msg is-start">
          <div class="tk-meta"><b>${esc(t.byName)}</b> <span class="muted small">${esc(ROLE_LABEL[t.byRole] || "")} · ${formatDate(t.at)}</span></div>
          <div class="pre">${esc(t.message)}</div>
          ${attachmentsHtml(t.attachments)}
        </div>
        ${thread.map(r => `
          <div class="tk-msg ${r.byRole === "admin" ? "is-admin" : ""} ${r.byEmail === me.email ? "is-me" : ""}">
            <div class="tk-meta"><b>${esc(r.byName)}</b> <span class="muted small">${r.byRole === "admin" ? "Admin" : esc(ROLE_LABEL[r.byRole] || "")} · ${formatDate(r.at)}</span></div>
            ${r.text ? `<div class="pre">${esc(r.text)}</div>` : ""}
            ${attachmentsHtml(r.attachments)}
          </div>`).join("")}
      </div>
      ${me.isAdmin && (d.version || d.lastError || d.browser) ? `
        <details class="fb-tech"><summary>Technical details</summary>
          <dl class="detail-grid compact">
            ${d.version ? `<dt>Version</dt><dd>${esc(d.version)}</dd>` : ""}
            ${d.lastError ? `<dt>Last error</dt><dd class="mono small">${esc(d.lastError)}</dd>` : ""}
            ${d.page ? `<dt>Page</dt><dd class="mono small">${esc(d.page)}</dd>` : ""}
            ${d.screen ? `<dt>Screen</dt><dd>${esc(d.screen)}</dd>` : ""}
            ${d.browser ? `<dt>Browser</dt><dd class="small">${esc(d.browser)}</dd>` : ""}
          </dl>
        </details>` : ""}
      ${canReply ? `
        <div class="tk-compose">
          <textarea class="input tk-reply" rows="3" maxlength="${MAX}" placeholder="${me.isAdmin && !isOwner ? `Reply to ${esc(t.byName)}…` : "Add more details or reply…"}"></textarea>
          <div class="tk-attach"></div>
          <div class="tk-compose-foot">
            <span class="muted small">${me.isAdmin && !isOwner ? `${esc(t.byName)} gets a notification.` : "The admins get a notification."}${t.status === "resolved" && isOwner ? " Replying reopens the ticket." : ""}</span>
            <span class="tk-compose-btns">
              ${me.isAdmin && t.status !== "resolved" ? `<button type="button" class="btn btn-outline btn-sm tk-send-resolve">Reply and resolve</button>` : ""}
              <button type="button" class="btn btn-primary btn-sm tk-send">Send reply</button>
            </span>
          </div>
          <p class="error-text tk-error" role="alert"></p>
        </div>` : ""}`;
    const box = m.$(".tk-reply");
    if (box) { box.value = draft; if (keepFocus) box.focus(); }
    // The conversation re-draws on every update: keep the files already picked
    if (box) {
      const keep = picker?.files || [];
      picker = attachPicker(m.$(".tk-attach"), { pasteTarget: box, dropTarget: m.$(".tk-compose"), onError: e => { m.$(".tk-error").textContent = e; } });
      if (keep.length) pendingFiles(keep);
    }
    m.$(".tk-actions").innerHTML = me.isAdmin || isOwner
      ? (t.status === "resolved"
        ? `<button type="button" class="btn btn-ghost tk-reopen">Reopen</button>`
        : `<button type="button" class="btn btn-ghost tk-resolve">Mark resolved</button>`)
      : "";
    m.$(".tk-open-req")?.addEventListener("click", () => { m.close(); openRequestFn?.(t.requestId); });
    m.$(".tk-send")?.addEventListener("click", () => send(false));
    m.$(".tk-send-resolve")?.addEventListener("click", () => send(true));
    m.$(".tk-resolve")?.addEventListener("click", () => setStatus("resolved"));
    m.$(".tk-reopen")?.addEventListener("click", () => setStatus("new"));
    const thr = m.$(".tk-thread");
    if (thr) thr.scrollTop = thr.scrollHeight;
  }

  // Who should hear about a change: the other side of the conversation
  async function others() {
    if (ticket.byEmail !== me.email) return [ticket.byEmail];
    return (await getAdminEmails()).filter(e => e !== me.email);
  }

  async function send(resolve) {
    const box = m.$(".tk-reply");
    const text = box.value.trim();
    const files = picker?.files || [];
    if (text.length < 2 && !files.length) { m.$(".tk-error").textContent = "Write your reply or attach a screenshot first."; box.focus(); return; }
    const tokenReady = files.length ? ensureGoogleToken() : null; // inside the click: Google may ask for Drive access
    tokenReady?.catch(() => {});
    const sendBtn = m.$(resolve ? ".tk-send-resolve" : ".tk-send");
    const sendLabel = sendBtn?.textContent;
    $$(".tk-compose button", m.el).forEach(b => { b.disabled = true; });
    m.$(".tk-error").textContent = "";
    try {
      let attachments = [];
      if (files.length) {
        try {
          await tokenReady;
          attachments = await uploadTicketFiles(files, me, (done, total) => { if (sendBtn) sendBtn.textContent = `Uploading ${Math.min(done + 1, total)} of ${total}…`; });
        } catch (e) {
          throw Object.assign(new Error("attachments"), { userFacing: true, message: `The screenshots couldn't be uploaded. ${reportError(e, "reply attachments")}` });
        }
      }
      const batch = writeBatch(db);
      batch.set(doc(collection(db, "feedback", id, "replies")), {
        text: text.slice(0, MAX), byEmail: me.email, byName: me.name, byRole: me.role, at: serverTimestamp(),
        ...(attachments.length ? { attachments } : {})
      });
      const upd = { lastUpdateAt: serverTimestamp(), replyCount: increment(1), lastReplyBy: me.name };
      if (resolve) Object.assign(upd, { status: "resolved", resolvedBy: me.email, resolvedAt: serverTimestamp() });
      else if (ticket.status === "resolved" && ticket.byEmail === me.email) upd.status = "new"; // owner's reply reopens
      batch.update(doc(db, "feedback", id), upd);
      await batch.commit();
      draft = "";
      picker?.clear();
      sendTicketMessage(await others(), {
        ticketId: id, subject: ticketTitle(ticket),
        event: resolve ? "ticket_resolved" : "ticket_reply",
        message: text || `Sent ${plural(attachments.length, "screenshot")}`
      });
      toast(resolve ? "Reply sent and ticket resolved." : "Reply sent.", "success");
    } catch (err) {
      m.$(".tk-error").textContent = err?.userFacing ? err.message : reportError(err, "ticket reply");
      $$(".tk-compose button", m.el).forEach(b => { b.disabled = false; });
      if (sendBtn?.isConnected) sendBtn.textContent = sendLabel;
    }
  }

  async function setStatus(next) {
    try {
      await updateDoc(doc(db, "feedback", id), next === "resolved"
        ? { status: "resolved", resolvedBy: me.email, resolvedAt: serverTimestamp(), lastUpdateAt: serverTimestamp() }
        : { status: "new", lastUpdateAt: serverTimestamp() });
      sendTicketMessage(await others(), {
        ticketId: id, subject: ticketTitle(ticket),
        event: next === "resolved" ? "ticket_resolved" : "ticket_reopened",
        message: next === "resolved" ? `${me.name} marked this ticket as resolved.` : `${me.name} reopened this ticket.`
      });
      toast(next === "resolved" ? "Ticket marked as resolved." : "Ticket reopened.", "success");
    } catch (err) {
      toast(reportError(err, "ticket status"), "error");
    }
  }
}
