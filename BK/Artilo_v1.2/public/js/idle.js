// Automatic sign-out after 2 hours without activity, with a warning 2 minutes before.
// Activity in any tab of the app counts (shared through localStorage).
// Never signs out while an upload or save is running.
import { modal } from "./ui.js";
import { logout } from "./auth.js";

const IDLE_MS = 2 * 60 * 60 * 1000;  // 2 hours
const WARN_MS = 2 * 60 * 1000;       // warn 2 minutes before
const KEY = "ier.lastActivity";
const EVENTS = ["pointerdown", "keydown", "wheel", "touchstart", "mousemove", "scroll"];

let last = Date.now();
let timer = 0;
let warning = null;
let running = false;

const read = () => { try { return Number(localStorage.getItem(KEY)) || 0; } catch { return 0; } };
const write = t => { try { localStorage.setItem(KEY, String(t)); } catch { /* private mode: this tab only */ } };
const lastActivity = () => Math.max(last, read());
// An upload or save is running when a popup is locked (its × is disabled)
const busy = () => Boolean(document.querySelector(".modal .m-x:disabled"));

let lastWrite = 0;
function onActivity() {
  if (warning) return; // while warning, only the button counts
  last = Date.now();
  if (last - lastWrite > 30000) { lastWrite = last; write(last); } // at most every 30 s
}

function stayActive() {
  last = Date.now();
  lastWrite = last;
  write(last);
  warning?.close(true);
  warning = null;
}

async function signOutNow() {
  stopIdle();
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  await logout("You were signed out after 2 hours without activity. Sign in again to continue.").catch(() => {});
}

function check() {
  if (!running) return;
  if (busy()) { last = Date.now(); return; }
  const idle = Date.now() - lastActivity();
  if (idle >= IDLE_MS) { signOutNow(); return; }
  if (idle >= IDLE_MS - WARN_MS) {
    if (!warning) showWarning();
  } else if (warning) {
    // Activity in another tab
    warning.close(true);
    warning = null;
  }
}

function showWarning() {
  warning = modal({
    title: "Are you still there?",
    body: `<p class="idle-text">For security, you'll be signed out in <strong class="idle-left">2:00</strong> because the app hasn't been used for a while.</p>`,
    footer: `<button type="button" class="btn btn-ghost idle-out">Sign out now</button>
             <button type="button" class="btn btn-primary idle-stay">Stay signed in</button>`
  });
  warning.setBeforeClose(() => { stayActive(); return true; }); // ×, Esc, or clicking outside = stay
  warning.$(".idle-stay").addEventListener("click", stayActive);
  warning.$(".idle-out").addEventListener("click", signOutNow);
  requestAnimationFrame(() => warning?.$(".idle-stay")?.focus());
  const tick = () => {
    if (!warning) return;
    const left = Math.max(0, IDLE_MS - (Date.now() - lastActivity()));
    const el = warning.$(".idle-left");
    if (el) el.textContent = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, "0")}`;
    setTimeout(tick, 1000);
  };
  tick();
}

/** A fresh sign-in counts as activity (so an old timestamp can't sign the person straight out). */
export function markActive() { last = Date.now(); write(last); }

export function startIdle() {
  if (running) return;
  running = true;
  // Coming back to a saved session (tab closed and reopened later): idle too long → sign out
  if (read() && Date.now() - read() >= IDLE_MS) { signOutNow(); return; }
  last = Date.now();
  write(last);
  EVENTS.forEach(ev => window.addEventListener(ev, onActivity, { passive: true }));
  document.addEventListener("visibilitychange", check);
  timer = setInterval(check, 15000);
}

export function stopIdle() {
  running = false;
  clearInterval(timer);
  EVENTS.forEach(ev => window.removeEventListener(ev, onActivity));
  document.removeEventListener("visibilitychange", check);
  warning?.close(true);
  warning = null;
}
