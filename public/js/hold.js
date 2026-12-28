// Put an In progress request on hold without uploading (reason required).
import { getUser, ensureGoogleToken } from "./auth.js";
import { modal, toast, reportError, esc } from "./ui.js";
import { holdRequest } from "./requests.js";
import { emailAfter } from "./email.js";

// reason: pre-filled text. onDone(): runs after the request is on hold (e.g. offer "Delete now").
export function openHold(req, { reason = "", note = "", onDone = null } = {}) {
  const m = modal({
    title: `Put on hold · ${req.name}`,
    backdropClose: false,
    body: `
      ${note ? `<div class="alert alert-info hold-note-box">${note}</div>` : ""}
      <label class="form-label">Reason *
        <textarea class="input h-reason" rows="4" maxlength="1000" placeholder="Waiting for reference images for 3 SKUs">${esc(reason)}</textarea>
      </label>
      <p class="hint">${req.assignedTo?.name ? `${esc(req.assignedTo.name)} and the requester get a message and an email.` : "The requester gets a message and an email."}</p>
      <p class="error-text h-error" role="alert"></p>`,
    footer: `<button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-primary h-save">Put on hold</button>`
  });

  m.$(".h-save").addEventListener("click", async () => {
    const reason = m.$(".h-reason").value.trim();
    if (reason.length < 3) { m.$(".h-error").textContent = "Write why the request is on hold."; m.$(".h-reason").focus(); return; }
    const tokenReady = ensureGoogleToken(); // inside the click, for the email
    tokenReady.catch(() => {});
    m.lock(true);
    m.$(".h-save").disabled = true;
    m.$(".h-save").textContent = "Saving…";
    m.$(".h-error").textContent = "";
    try {
      const res = await holdRequest(getUser(), req.id, reason);
      m.lock(false);
      m.close(true);
      emailAfter(req.id, res.historyId, tokenReady);
      if (onDone) onDone({ ...req, status: "on_hold", holdReason: reason });
      else toast(`"${req.name}" is on hold.`, "success");
    } catch (err) {
      m.$(".h-error").textContent = reportError(err, "hold");
      m.lock(false);
      m.$(".h-save").disabled = false;
      m.$(".h-save").textContent = "Put on hold";
    }
  });
}
