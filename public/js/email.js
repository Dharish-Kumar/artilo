// Activity emails, sent from the signed-in person's own Gmail.
// All emails of one request stay in ONE thread: same subject + In-Reply-To/References
// pointing at the first email's Message-ID.
import { db, doc, getDoc, getDocs, collection, query, orderBy, limit, updateDoc } from "./firebase.js";
import { currentToken, gmailAllowed, getUser } from "./auth.js";
import { EMAIL_EVENTS, EMAIL_CC } from "./config.js";
import { renderEmail } from "./email-template.js";
import { toast, AppError } from "./ui.js";
import { sendActivityMessages } from "./notifications.js";

/** After a saved change: wait for the Google token asked for at the click, then email. */
export async function emailAfter(requestId, historyId, tokenPromise) {
  if (!historyId) return;
  sendActivityMessages(requestId, historyId); // in-app messages (no Google permission needed)
  try { await tokenPromise; } catch { /* handled below: no token → failed */ }
  const result = await notify(requestId, historyId);
  if (result === "failed") toast("Saved, but the email couldn't be sent. Open History to send it again.", "error", 8000);
}

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const SKU_EVENTS = ["created", "edited", "revised", "partial_delivery", "completed"];

function b64utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const b64url = s => b64utf8(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encodeHeader = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64utf8(s)}?=`);

function buildMime({ fromName, from, to, cc, subject, html, inReplyTo }) {
  const headers = [
    `From: ${encodeHeader(fromName)} <${from}>`,
    `To: ${to.join(", ")}`,
    cc.length ? `Cc: ${cc.join(", ")}` : null,
    `Subject: ${encodeHeader(subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    inReplyTo ? `In-Reply-To: ${inReplyTo}` : null,
    inReplyTo ? `References: ${inReplyTo}` : null
  ].filter(Boolean);
  return b64url(headers.join("\r\n") + "\r\n\r\n" + b64utf8(html).replace(/.{1,76}/g, "$&\r\n"));
}

async function gmail(path, init = {}) {
  const token = currentToken();
  if (!token) throw new AppError("Google access wasn't given or has expired. Click Send email and allow access.");
  const res = await fetch(GMAIL + path, {
    ...init,
    headers: { ...(init.headers || {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("[ImageRequests] Gmail", res.status, body?.error);
    throw new AppError(
      res.status === 401 ? "Google access expired. Click Send email to try again."
        : res.status === 403 ? "Gmail didn't allow sending. Click Send email and allow sending email in the Google window."
          : res.status === 429 ? "Gmail's sending limit was reached. Try again later."
            : res.status === 400 ? "The email couldn't be built. Check that the requester's email address is valid."
              : "Gmail is having trouble right now. Try again in a few minutes.");
  }
  return body;
}

/** A plain email (feedback, reminders) from the signed-in person's Gmail. Throws AppError on failure. */
export async function sendEmail({ to, cc = [], subject, html }) {
  const me = getUser();
  const list = [...new Set(to.map(e => String(e || "").toLowerCase()).filter(Boolean))];
  if (!list.length) throw new AppError("No admin email address is set up. Ask an admin to open the Users page once.");
  if (!gmailAllowed()) throw new AppError("Permission to send email wasn't given. Try again and tick the Gmail permission in the Google window.");
  const raw = buildMime({ fromName: me.name, from: me.email, to: list, cc: cc.filter(e => !list.includes(e)), subject, html, inReplyTo: null });
  await gmail("/messages/send", { method: "POST", body: JSON.stringify({ raw }) });
}

/** Send the email for one history entry. Never throws: the result is saved on the entry. */
export async function notify(requestId, historyId, { force = false } = {}) {
  const me = getUser();
  const reqRef = doc(db, "requests", requestId);
  const histRef = doc(db, "requests", requestId, "history", historyId);
  try {
    const [reqSnap, histSnap] = await Promise.all([getDoc(reqRef), getDoc(histRef)]);
    const req = reqSnap.data();
    const hist = histSnap.data();
    if (!req || !hist) return "missing";
    if (!force && !EMAIL_EVENTS.includes(hist.event === "revised" ? "edited" : hist.event)) return "off"; // new files follow the "edited" setting
    if (!gmailAllowed()) throw new AppError("Permission to send email wasn't given. Click Send email and tick the Gmail permission in the Google window.");

    const skus = SKU_EVENTS.includes(hist.event)
      ? (await getDocs(query(collection(reqRef, "skus"), orderBy("skuCode"), limit(300)))).docs.map(d => d.data())
      : [];
    const to = [req.createdBy?.email].filter(Boolean);
    const cc = [...new Set([req.assignedTo?.email, ...EMAIL_CC].map(e => String(e || "").toLowerCase()))]
      .filter(e => e && !to.includes(e));
    const thread = req.emailThread;
    const subject = thread?.subject || `[Artilo] ${req.name} - ${req.subject}`;
    const html = renderEmail({ requestId, req, hist, skus, appUrl: location.origin });

    const raw = buildMime({ fromName: me.name, from: me.email, to, cc, subject, html, inReplyTo: thread?.messageId || null });
    const payload = { raw };
    if (thread?.threadId && thread.owner === me.email) payload.threadId = thread.threadId; // same mailbox → same thread id
    const sent = await gmail("/messages/send", { method: "POST", body: JSON.stringify(payload) });

    if (!thread) {
      const msg = await gmail(`/messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`);
      const messageId = (msg.payload?.headers || []).find(h => h.name.toLowerCase() === "message-id")?.value || null;
      await updateDoc(reqRef, { emailThread: { messageId, threadId: sent.threadId, owner: me.email, subject } }).catch(() => {});
    }
    await updateDoc(histRef, { emailStatus: "sent", emailError: "" });
    return "sent";
  } catch (err) {
    if (!err?.userFacing) console.error("[ImageRequests] email", err);
    const reason = err?.userFacing ? err.message
      : !navigator.onLine ? "You were offline when the email was sent."
        : "The email couldn't be sent. Please try again.";
    await updateDoc(histRef, { emailStatus: "failed", emailError: reason.slice(0, 300) }).catch(() => {});
    return "failed";
  }
}
