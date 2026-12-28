// Notifications: the bell next to "Raise request", with the number of unread updates.
// After every action (raised, started, hold, upload, completed, edited, deleted…) and every support-ticket
// update, the person who acted sends a short notification to everyone it concerns.
// A pop-up appears for each new one; clicking it (or the item in the bell panel) opens the right page.
// Notifications older than 30 days are cleared automatically.
import {
  db, collection, doc, getDoc, getDocs, updateDoc, writeBatch, query, where, orderBy, limit,
  onSnapshot, serverTimestamp, Timestamp
} from "./firebase.js";
import { getUser } from "./auth.js";
import { $, esc, show, toast, formatDate, reportError, EVENT_LABEL } from "./ui.js";
import { getTeam } from "./admins.js";

const KEEP_DAYS = 30;
const SHOW = 50;
let unsub = null;
let items = [];
let firstLoad = true;
let bound = false;
let handlers = { openRequest: null, openTicket: null };

const VERB = {
  created: "raised", started: "started", partial_delivery: "uploaded part of", on_hold: "put on hold",
  resumed: "resumed", edited: "edited", revised: "uploaded new files for", completed: "completed", archived: "deleted", restored: "restored",
  ticket_new: "opened a ticket:", ticket_reply: "replied on", ticket_resolved: "resolved",
  ticket_reopened: "reopened", feedback_resolved: "replied to your feedback"
};
const EVENT_ICON = {
  created: "＋", started: "▶", partial_delivery: "↑", on_hold: "❚❚", resumed: "▶",
  edited: "✎", revised: "⇪", completed: "✓", archived: "🗑", restored: "↺",
  ticket_new: "?", ticket_reply: "✉", ticket_resolved: "✓", ticket_reopened: "↺", feedback_resolved: "✉"
};

/* ---------- Sending ---------- */
async function writeAll(to, data) {
  const me = getUser();
  const list = [...new Set(to.map(e => String(e || "").toLowerCase()).filter(Boolean))].filter(e => e !== me.email);
  if (!list.length) return;
  const batch = writeBatch(db);
  list.slice(0, 450).forEach(email => batch.set(doc(collection(db, "notifications")), {
    to: email, byEmail: me.email, byName: me.name, at: serverTimestamp(), read: false, ...data
  }));
  await batch.commit();
}

/** After a request action (called by the person who acted). */
export async function sendActivityMessages(requestId, historyId) {
  const me = getUser();
  if (!me || !historyId) return;
  try {
    const [reqSnap, histSnap] = await Promise.all([
      getDoc(doc(db, "requests", requestId)),
      getDoc(doc(db, "requests", requestId, "history", historyId))
    ]);
    const req = reqSnap.data();
    const hist = histSnap.data();
    if (!req || !hist) return;
    const team = await getTeam();
    // New request → editors and admins. Anything else → requester, assigned editor and admins.
    const people = hist.event === "created"
      ? [...team.editors, ...team.admins]
      : [req.createdBy?.email, req.assignedTo?.email, ...team.admins];
    await writeAll(people, {
      kind: "request", requestId, ticketId: "", requestName: String(req.name || "").slice(0, 200),
      // Hold / partial delivery: put the reason in the message, so people see what needs fixing
      event: hist.event, message: (hist.comment ? `${hist.message}: “${hist.comment}”` : String(hist.message || "")).slice(0, 600)
    });
  } catch (err) {
    console.warn("[ImageRequests] notifications", err); // the action itself already succeeded
  }
}

/** Support ticket update → the other side of the conversation. */
export async function sendTicketMessage(to, { ticketId, subject, event, message }) {
  try {
    await writeAll(to, {
      kind: "feedback", requestId: "", ticketId, requestName: String(subject || "").slice(0, 200),
      event, message: String(message || "").slice(0, 600)
    });
  } catch (err) {
    console.warn("[ImageRequests] ticket notification", err);
  }
}

/* ---------- Receiving ---------- */
export function startNotifications(h) {
  handlers = { ...handlers, ...h };
  const me = getUser();
  if (!me) return;
  bind();
  unsub?.();
  firstLoad = true;
  items = [];
  unsub = onSnapshot(
    query(collection(db, "notifications"), where("to", "==", me.email), orderBy("at", "desc"), limit(SHOW)),
    snap => {
      const before = new Set(items.map(i => i.id));
      items = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
      if (!firstLoad) {
        const fresh = items.filter(i => !i.read && !before.has(i.id));
        fresh.slice(0, 3).reverse().forEach(popup);
        if (fresh.length > 3) toast(`…and ${fresh.length - 3} more notifications. Open the bell to see them all.`, "info", 7000);
      }
      firstLoad = false;
      render();
    },
    err => {
      console.warn("[ImageRequests] notifications list", err);
      $("#notifList").innerHTML = `<div class="notif-empty">Notifications couldn't be loaded. ${esc(reportError(err, "notifications"))}</div>`;
    }
  );
  cleanOld();
}

export function stopNotifications() {
  unsub?.();
  unsub = null;
  items = [];
  render();
  closePanel();
  document.querySelectorAll(".toast-notif").forEach(el => el.remove());
}

/** Latest notifications, for the dashboard (which re-draws its list when they change). */
export const recentNotifications = (n = 6) => items.slice(0, n);
const listeners = new Set();
export const onNotificationsChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };

async function cleanOld() {
  const me = getUser();
  try {
    const cutoff = Timestamp.fromMillis(Date.now() - KEEP_DAYS * 864e5);
    const snap = await getDocs(query(collection(db, "notifications"),
      where("to", "==", me.email), where("at", "<", cutoff), orderBy("at", "desc"), limit(200)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  } catch (err) {
    console.warn("[ImageRequests] clean notifications", err);
  }
}

/* ---------- Text ---------- */
export function titleHtml(i) {
  if (i.event === "feedback_resolved") return `<b>${esc(i.byName)}</b> replied to your feedback`;
  return `<b>${esc(i.byName)}</b> ${esc(VERB[i.event] || (EVENT_LABEL[i.event] || i.event).toLowerCase())} <b>${esc(i.requestName)}</b>`;
}
const openLabel = i => ["on_hold", "partial_delivery"].includes(i.event) ? "Open request to fix →" : "Open →";
const iconHtml = i => `<span class="notif-icon ev-${esc(i.event)}" aria-hidden="true">${EVENT_ICON[i.event] || "•"}</span>`;

/* ---------- Opening the right page ---------- */
export function openItem(n) {
  if (!n.read) updateDoc(doc(db, "notifications", n.id), { read: true }).catch(() => {});
  n.read = true;
  render();
  if (n.kind === "feedback") handlers.openTicket?.(n.ticketId || "");
  else if (n.requestId) handlers.openRequest?.(n.requestId);
}

/* ---------- Pop-up for each new notification ---------- */
function popup(n) {
  let stack = document.querySelector(".toast-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.className = "toast-stack";
    stack.setAttribute("role", "status");
    stack.setAttribute("aria-live", "polite");
    document.body.appendChild(stack);
  }
  while (stack.children.length >= 4) stack.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = "toast toast-notif";
  el.innerHTML = `
    <button type="button" class="tn-body" title="Open">
      ${iconHtml(n)}
      <span class="tn-text">
        <span class="notif-title">${titleHtml(n)}</span>
        <span class="notif-msg">${esc(n.message)}</span>
        <span class="tn-open">${openLabel(n)}</span>
      </span>
    </button>
    <button type="button" class="toast-x" aria-label="Dismiss">&times;</button>`;
  el.querySelector(".tn-body").addEventListener("click", () => { el.remove(); openItem(n); });
  el.querySelector(".toast-x").addEventListener("click", () => el.remove());
  stack.appendChild(el);
  setTimeout(() => el.remove(), 12000);
}

/* ---------- Bell + panel ---------- */
const unreadCount = () => items.filter(i => !i.read).length;

function render() {
  listeners.forEach(fn => { try { fn(); } catch (err) { console.warn(err); } });
  const n = unreadCount();
  const badge = $("#notifBadge");
  if (!badge) return;
  badge.textContent = n > 99 ? "99+" : String(n);
  show(badge, n > 0);
  $("#notifBtn").setAttribute("aria-label", n ? `Notifications, ${n} unread` : "Notifications");
  document.title = (n ? `(${n}) ` : "") + "Artilo";
  show("#notifMarkAll", n > 0);

  $("#notifList").innerHTML = items.length ? items.map(i => `
    <button type="button" class="notif-item ${i.read ? "" : "unread"}" data-id="${esc(i.id)}">
      ${iconHtml(i)}
      <span class="notif-body">
        <span class="notif-title">${titleHtml(i)}</span>
        <span class="notif-msg">${esc(i.message)}</span>
        <span class="notif-time">${formatDate(i.at)}${i.kind === "request" && ["on_hold", "partial_delivery"].includes(i.event) ? ` · <span class="notif-cta">${openLabel(i)}</span>` : ""}</span>
      </span>
      ${i.read ? "" : `<span class="notif-dot" aria-label="Unread"></span>`}
    </button>`).join("")
    : `<div class="notif-empty"><p class="strong">No notifications yet</p>
       <p class="muted small">You'll see an update here when one of your requests is started, put on hold, uploaded or completed, or when someone replies to your ticket.</p></div>`;
}

const openPanel = () => { show("#notifPanel", true); $("#notifBtn").setAttribute("aria-expanded", "true"); };
function closePanel() { show("#notifPanel", false); $("#notifBtn")?.setAttribute("aria-expanded", "false"); }

function bind() {
  if (bound) return;
  bound = true;
  $("#notifBtn").addEventListener("click", e => {
    e.stopPropagation();
    if ($("#notifPanel").classList.contains("hidden")) openPanel(); else closePanel();
  });
  document.addEventListener("click", e => { if (!e.target.closest(".notif")) closePanel(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") closePanel(); });
  $("#notifHelp").addEventListener("click", closePanel);

  $("#notifMarkAll").addEventListener("click", async () => {
    const unread = items.filter(i => !i.read);
    try {
      const batch = writeBatch(db);
      unread.forEach(i => batch.update(doc(db, "notifications", i.id), { read: true }));
      await batch.commit();
    } catch (err) {
      toast(reportError(err, "mark read"), "error");
    }
  });

  $("#notifList").addEventListener("click", e => {
    const el = e.target.closest(".notif-item");
    if (!el) return;
    const n = items.find(i => i.id === el.dataset.id);
    if (!n) return;
    closePanel();
    openItem(n);
  });
}
