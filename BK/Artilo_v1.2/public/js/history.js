// Activity history of a request (live), with "Resend email" for every entry.
import { db, collection, query, orderBy, onSnapshot } from "./firebase.js";
import { ensureGoogleToken } from "./auth.js";
import { modal, toast, esc, formatDate, EVENT_LABEL, FIELD_LABEL, fieldValue, safeUrl, reportError } from "./ui.js";
import { notify } from "./email.js";

export function openHistory(req) {
  const m = modal({ title: `History · ${req.name}`, size: "lg", body: `<div class="spinner"></div>` });
  let entries = [];

  const unsub = onSnapshot(
    query(collection(db, "requests", req.id, "history"), orderBy("at", "asc")),
    snap => {
      entries = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
      render();
    },
    err => { m.body.innerHTML = `<div class="alert alert-error">The history couldn't be loaded. ${esc(reportError(err, "history"))}</div>`; }
  );
  m.onClose(unsub);

  function render() {
    if (!entries.length) { m.body.innerHTML = `<p class="muted">No activity yet.</p>`; return; }
    m.body.innerHTML = `<ol class="timeline">${entries.map(h => `
      <li class="ev-${esc(h.event)}">
        <div class="t-head"><span class="t-event">${esc(EVENT_LABEL[h.event] || h.event)}</span><span class="t-msg">${esc(h.message)}</span></div>
        ${h.comment ? `<div class="t-comment">“${esc(h.comment)}”</div>` : ""}
        ${h.after && Object.keys(h.after).length ? `<div class="t-changes">${Object.keys(h.after).map(k =>
          `<div><b>${esc(FIELD_LABEL[k] || k)}</b>: <s>${esc(fieldValue(k, h.before?.[k]))}</s> → ${esc(fieldValue(k, h.after[k]))}</div>`).join("")}</div>` : ""}
        ${h.details?.mismatches?.length ? `<div class="t-changes">Image count differs: ${esc(h.details.mismatches.join(", "))}</div>` : ""}
        <div class="t-meta">
          ${esc(h.byName)} (${esc(h.byEmail)}) · ${formatDate(h.at)}
          ${safeUrl(h.folderLink) ? ` · <a href="${esc(safeUrl(h.folderLink))}" target="_blank" rel="noopener noreferrer">Open folder</a>` : ""}
          ${h.emailStatus === "sent" ? ` · <span class="ok-inline">Email sent</span>` : ""}
          ${h.emailStatus === "failed" ? ` · <span class="error-inline" title="${esc(h.emailError || "")}">Email not sent</span>` : ""}
          · <button type="button" class="link-btn" data-resend="${esc(h.id)}">${h.emailStatus === "sent" ? "Resend email" : "Send email"}</button>
        </div>
        ${h.emailStatus === "failed" && h.emailError ? `<div class="t-meta error-inline">${esc(h.emailError)}</div>` : ""}
      </li>`).join("")}</ol>`;
  }

  m.body.addEventListener("click", async e => {
    const btn = e.target.closest("[data-resend]");
    if (!btn) return;
    const tokenReady = ensureGoogleToken(); // inside the click
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      await tokenReady;
      const result = await notify(req.id, btn.dataset.resend, { force: true });
      toast(result === "sent" ? "Email sent." : "The email couldn't be sent. The reason is shown under the entry.", result === "sent" ? "success" : "error");
    } catch (err) {
      toast(reportError(err, "resend email"), "error");
    } finally {
      if (btn.isConnected) { btn.disabled = false; btn.textContent = label; }
    }
  });
}
