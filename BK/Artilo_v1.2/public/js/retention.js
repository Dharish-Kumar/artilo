// Deleted requests: reminder to admins 3 days before, permanent removal after 30 days (numbers in requests.js).
// There is no server, so this runs when an admin opens the app (and every few hours while it stays open).
import { db, collection, getDocs, query, where, limit } from "./firebase.js";
import { getUser, ensureGoogleToken, currentToken, gmailAllowed } from "./auth.js";
import { $, show, esc, toast, plural, reportError, formatDate } from "./ui.js";
import {
  purgeRequest, markReminded, removalDate, daysSinceDeleted, REMIND_AFTER_DAYS, DELETE_AFTER_DAYS
} from "./requests.js";
import { getAdminEmails, syncAdminEmails } from "./admins.js";
import { sendEmail } from "./email.js";

const fmtDay = d => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
let soon = [];
let running = false;
let timer = 0;
let bound = false;

export function startRetention({ onReview }) {
  const user = getUser();
  if (!user?.isAdmin) return;
  if (!bound) {
    bound = true;
    $("#retentionReview").addEventListener("click", () => onReview());
    $("#retentionEmail").addEventListener("click", emailNow);
  }
  run();
  clearInterval(timer);
  timer = setInterval(run, 6 * 60 * 60 * 1000);
}

export function stopRetention() {
  clearInterval(timer);
  soon = [];
  show("#retentionBar", false);
}

async function run() {
  const user = getUser();
  if (!user?.isAdmin || running) return;
  running = true;
  try {
    // Keep the team list current (admins and editors: emails and in-app messages use it)
    getDocs(collection(db, "users"))
      .then(s => syncAdminEmails(s.docs.map(d => d.data()), user.email)).catch(() => {});

    const snap = await getDocs(query(collection(db, "requests"), where("archived", "==", true), limit(500)));
    const deleted = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => r.archivedAt?.toMillis);
    const due = deleted.filter(r => daysSinceDeleted(r) >= DELETE_AFTER_DAYS);
    soon = deleted.filter(r => daysSinceDeleted(r) >= REMIND_AFTER_DAYS && daysSinceDeleted(r) < DELETE_AFTER_DAYS)
      .sort((a, b) => removalDate(a) - removalDate(b));

    let removed = 0;
    for (const r of due) {
      try { await purgeRequest(user, r); removed++; }
      catch (err) { reportError(err, `purge ${r.id}`); }
    }
    if (removed) {
      toast(`${plural(removed, "deleted request")} ${removed === 1 ? "was" : "were"} removed permanently (deleted more than ${DELETE_AFTER_DAYS} days ago). Drive files are kept.`, "info", 9000);
    }

    renderBar();
    // Email once per request, if Google access is already available (no popup without a click)
    if (soon.some(r => !r.purgeReminderAt) && currentToken() && gmailAllowed()) await sendReminder(true);
  } catch (err) {
    console.warn("[ImageRequests] retention", err); // retry next time
  } finally {
    running = false;
  }
}

function renderBar() {
  show("#retentionBar", soon.length > 0);
  if (!soon.length) return;
  const first = removalDate(soon[0]);
  $("#retentionText").innerHTML = soon.length === 1
    ? `The deleted request <strong>${esc(soon[0].name)}</strong> will be removed permanently on <strong>${fmtDay(first)}</strong>. Restore it before then if it's still needed.`
    : `<strong>${soon.length} deleted requests</strong> will be removed permanently, the first on <strong>${fmtDay(first)}</strong>. Restore any that are still needed.`;
  const pending = soon.filter(r => !r.purgeReminderAt).length;
  show("#retentionEmail", pending > 0);
}

function emailNow() {
  const tokenReady = ensureGoogleToken(); // inside the click, so Google's window may open
  tokenReady.catch(() => {});
  const btn = $("#retentionEmail");
  btn.disabled = true;
  btn.textContent = "Sending…";
  tokenReady
    .then(() => sendReminder(false))
    .catch(err => toast(reportError(err, "reminder email"), "error"))
    .finally(() => { btn.disabled = false; btn.textContent = "Email admins"; });
}

async function sendReminder(quiet) {
  const pending = soon.filter(r => !r.purgeReminderAt);
  if (!pending.length) return;
  try {
    const to = await getAdminEmails();
    await sendEmail({
      to,
      subject: `[Image Request] ${plural(pending.length, "deleted request")} will be removed permanently soon`,
      html: reminderHtml(pending)
    });
    await markReminded(pending.map(r => r.id));
    pending.forEach(r => { r.purgeReminderAt = true; });
    renderBar();
    if (!quiet) toast("Reminder emailed to the admins.", "success");
  } catch (err) {
    if (!quiet) throw err;
    console.warn("[ImageRequests] reminder email", err);
  }
}

function reminderHtml(list) {
  const rows = list.map(r => `
    <tr>
      <td style="padding:8px 10px;border-bottom:1px solid #E2E8F0">${esc(r.name)}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #E2E8F0">${esc(r.createdBy?.name || r.createdBy?.email || "")}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #E2E8F0">${esc(formatDate(r.archivedAt))}<br><span style="color:#64748B">${esc(r.archivedBy || "")}</span></td>
      <td style="padding:8px 10px;border-bottom:1px solid #E2E8F0;color:#B91C1C;font-weight:600">${fmtDay(removalDate(r))}</td>
    </tr>`).join("");
  return `<!DOCTYPE html><html><body style="margin:0;background:#F8FAFC;font-family:Arial,sans-serif;color:#0F172A">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#F8FAFC;padding:24px 0"><tr><td align="center">
      <table width="640" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #E2E8F0;border-radius:10px">
        <tr><td style="padding:22px 24px 6px;font-size:18px;font-weight:bold">Deleted requests will be removed permanently</td></tr>
        <tr><td style="padding:0 24px 14px;font-size:14px;color:#475569;line-height:1.5">
          These requests were deleted almost ${DELETE_AFTER_DAYS} days ago. On the date shown, their details, SKU list and history
          will be removed from the app for good. Files in Google Drive are not touched.<br>
          If a request is still needed, open the app, go to <b>Deleted</b> and click <b>Restore</b> before that date.
        </td></tr>
        <tr><td style="padding:0 24px 18px">
          <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;border:1px solid #E2E8F0;border-radius:6px">
            <tr style="background:#F1F5F9;text-align:left">
              <th style="padding:8px 10px">Request</th><th style="padding:8px 10px">Raised by</th>
              <th style="padding:8px 10px">Deleted</th><th style="padding:8px 10px">Removed on</th>
            </tr>${rows}
          </table>
        </td></tr>
        <tr><td style="padding:0 24px 24px">
          <a href="${esc(location.origin)}" style="display:inline-block;background:#2563EB;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px">Open the app</a>
        </td></tr>
      </table>
    </td></tr></table></body></html>`;
}
