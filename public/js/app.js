// Entry point: login, sidebar menu, top bar, page switching.
import { firebaseConfig, ALLOWED_DOMAIN } from "./config.js";
import { $, $$, show, initials, toast, reportError, busyOverlay, setTheme, getThemeChoice, onThemeChange, isDark } from "./ui.js";
import { watchAuth, login, logout, initReconnectBar, ROLE_LABEL, getUser } from "./auth.js";
import { initDashboard, stopDashboard, showFilter, act } from "./dashboard.js";
import { initUsers, stopUsers } from "./users.js";
import { openRequestForm } from "./request-form.js";
import {
  openNewTicket, openTicket, initSupportPage, stopSupportPage, watchSupportCount, stopSupport, setTicketRequestOpener
} from "./support.js";
import { openGuide, showGuidePrompt, hideGuidePrompt } from "./guide.js";
import { startRetention, stopRetention } from "./retention.js";
import { initVersion } from "./version.js";
import { startNotifications, stopNotifications } from "./notifications.js";
import { startIdle, stopIdle, markActive } from "./idle.js";
import { initOverview, stopOverview } from "./overview.js";
import { db, doc, getDoc } from "./firebase.js";

window.__appStarted = true; // index.html shows a "couldn't load" screen if this never happens
show("#startFailed", false);

initReconnectBar();
initVersion();
// Error messages get a "Report" button that opens a new support ticket with the message filled in
toast.onReport = message => { if (!$("#appView").classList.contains("hidden")) openNewTicket({ type: "problem", prefill: message }); };
$("#loginDomain").textContent = ALLOWED_DOMAIN;
$("#newUserEmail").placeholder = `name@${ALLOWED_DOMAIN}`;

// Safety net: anything not handled elsewhere gets a plain message, never a technical one.
window.addEventListener("unhandledrejection", e => {
  e.preventDefault();
  toast(reportError(e.reason, "unhandled"), "error");
});

// Signing in / out: a pencil sketches while Google answers
let authBusy = null;
const setLoginBusy = busy => {
  const btn = $("#loginBtn");
  btn.disabled = busy;
  btn.querySelector(".btn-label").textContent = busy ? "Signing in…" : "Sign in with Google";
  if (busy && !authBusy) authBusy = busyOverlay({ tool: "pencil", title: "Signing you in", text: "Checking your access…" });
  if (!busy && authBusy) { authBusy.close(); authBusy = null; }
};

// Open a request from a notification, an email link or the dashboard: go to Requests, then show its details
async function openRequest(id, { page = true } = {}) {
  try {
    const snap = await getDoc(doc(db, "requests", id));
    if (!snap.exists()) { toast("This request no longer exists. It may have been removed.", "error"); return; }
    if (page) goTo("requests");
    act("details", { id: snap.id, ...snap.data() });
  } catch (err) {
    toast(reportError(err, "open request"), "error");
  }
}
export { openRequest };
setTicketRequestOpener(id => openRequest(id));

if (!firebaseConfig?.apiKey || String(firebaseConfig.apiKey).startsWith("PASTE")) {
  console.error("[ImageRequests] Setup needed: fill in js/config.js with the Firebase, Google and Drive details.");
  show("#loadingView", false);
  show("#loginView", true);
  $("#loginError").textContent = "The app isn't set up yet. Please contact your admin.";
  $("#loginBtn").disabled = true;
} else {
  watchAuth(state => {
    setLoginBusy(false);
    show("#loadingView", false);
    show("#loginView", state.status !== "ready");
    show("#appView", state.status === "ready");
    show("#loginForm", state.status === "signedOut");
    show("#noAccess", state.status === "noAccess");

    if (state.status === "ready") {
      const u = state.user;
      setProfile(u);
      show("#addRequestBtn", u.canRequest);
      show("#navUsers", u.isAdmin);
      $("#navRequestsText").textContent = u.isAdmin ? "Requests" : u.canRequest ? "My requests" : "Requests";
      initDashboard({ openRequest });
      goTo("dashboard");
      watchSupportCount();
      startIdle();
      startNotifications({ openRequest, openTicket: id => { goTo("support"); if (id) openTicket(id); } });
      showGuidePrompt();
      startRetention({ onReview: () => { goTo("requests"); showFilter("archived"); } });
    } else {
      stopDashboard();
      stopUsers();
      stopSupport();
      stopOverview();
      stopRetention();
      stopIdle();
      stopNotifications();
      hideGuidePrompt();
      document.querySelectorAll(".modal").forEach(el => el.remove());
      document.body.classList.remove("no-scroll");
      $("#loginError").textContent = state.error || "";
      if (state.status === "noAccess") $("#noAccessEmail").textContent = state.user.email;
    }
  });
}

$("#loginBtn").addEventListener("click", async () => {
  $("#loginError").textContent = "";
  setLoginBusy(true);
  markActive();
  try {
    await login();
  } catch (err) {
    setLoginBusy(false);
    if (["auth/popup-closed-by-user", "auth/cancelled-popup-request", "auth/user-cancelled"].includes(err.code)) return;
    if (err.code === "auth/unauthorized-domain") {
      console.error("[ImageRequests] Add this web address in Firebase → Authentication → Settings → Authorized domains:", location.hostname);
    }
    $("#loginError").textContent = reportError(err, "login");
  }
});
$("#otherAccountBtn").addEventListener("click", () => logout().catch(err => toast(reportError(err, "logout"), "error")));

/* ---------- navigation ---------- */
const TITLES = { dashboard: "Dashboard", requests: "Requests", support: "Help & support", users: "Users" };
export function goTo(page) {
  Object.keys(TITLES).forEach(key => show(`#${key}Page`, key === page));
  $$(".sb-link[data-page]").forEach(b => {
    b.classList.toggle("active", b.dataset.page === page);
    b.setAttribute("aria-current", b.dataset.page === page ? "page" : "false");
  });
  const u = getUser();
  $("#pageTitle").textContent = page === "requests" && u && !u.isAdmin && u.canRequest ? "My requests" : TITLES[page];
  if (page === "users") initUsers(); else stopUsers();
  if (page === "support") initSupportPage(); else stopSupportPage();
  if (page === "dashboard") initOverview({ goTo, showFilter, openRequest }); else stopOverview();
  closeDrawer();
  $(".main-col").scrollIntoView?.({ block: "start" });
}
$$(".sb-link[data-page]").forEach(b => b.addEventListener("click", () => goTo(b.dataset.page)));
$("#addRequestBtn").addEventListener("click", () => { goTo("requests"); openRequestForm(); });

/* ---------- sidebar: collapse (computer) / drawer (phone) ---------- */
const SB_KEY = "ier.sidebarCollapsed";
const shell = $("#appView");
function setCollapsed(collapsed, remember = true) {
  shell.classList.toggle("sb-collapsed", collapsed);
  const t = $("#sidebarToggle");
  t.setAttribute("aria-expanded", String(!collapsed));
  t.title = collapsed ? "Expand menu" : "Collapse menu";
  t.setAttribute("aria-label", t.title);
  t.querySelector(".sb-text").textContent = collapsed ? "Expand" : "Collapse";
  if (remember) try { localStorage.setItem(SB_KEY, collapsed ? "1" : "0"); } catch { /* ignore */ }
}
(() => {
  let saved = null;
  try { saved = localStorage.getItem(SB_KEY); } catch { /* ignore */ }
  // First visit: collapsed on smaller laptop screens so the requests table has room
  setCollapsed(saved === null ? window.innerWidth < 1600 : saved === "1", false);
})();
$("#sidebarToggle").addEventListener("click", () => setCollapsed(!shell.classList.contains("sb-collapsed")));

function openDrawer() { shell.classList.add("sb-open"); show("#sidebarBackdrop", true); }
function closeDrawer() { shell.classList.remove("sb-open"); show("#sidebarBackdrop", false); }
$("#menuBtn").addEventListener("click", openDrawer);
$("#sidebarBackdrop").addEventListener("click", closeDrawer);
document.addEventListener("keydown", e => { if (e.key === "Escape") closeDrawer(); });
$("#guideBtnSide").addEventListener("click", () => { closeDrawer(); openGuide(); });

/* ---------- profile ---------- */
function setProfile(user) {
  $("#profileName").textContent = user.name;
  $("#profileEmail").textContent = user.email;
  $("#profileRole").textContent = ROLE_LABEL[user.role] || user.role;
  $("#profileRole").className = `role-pill role-${user.role}`;
  $("#profileInitials").textContent = initials(user.name);
  $("#profileBtn").title = `${user.name} (${user.email})`;
  const img = $("#profileImg");
  show(img, false);
  show("#profileInitials", true);
  img.onload = null;
  img.removeAttribute("src");
  if (user.photo) {
    img.onload = () => { show(img, true); show("#profileInitials", false); };
    img.onerror = () => { show(img, false); show("#profileInitials", true); };
    img.src = user.photo;
  }
}
const toggleMenu = open => {
  show("#profileMenu", open);
  $("#profileBtn").setAttribute("aria-expanded", String(open));
};
$("#profileBtn").addEventListener("click", e => { e.stopPropagation(); toggleMenu($("#profileMenu").classList.contains("hidden")); });
document.addEventListener("click", e => { if (!e.target.closest(".profile")) toggleMenu(false); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#profileMenu").classList.contains("hidden")) toggleMenu(false); });
$("#helpBtn").addEventListener("click", () => { toggleMenu(false); goTo("support"); });
$("#guideBtn").addEventListener("click", () => { toggleMenu(false); openGuide(); });
$("#logoutBtn").addEventListener("click", () => {
  toggleMenu(false);
  const busy = busyOverlay({ tool: "brush", title: "Signing you out", text: "See you soon." });
  const started = Date.now();
  logout()
    .catch(err => toast(reportError(err, "logout"), "error"))
    .finally(() => setTimeout(() => busy.close(), Math.max(0, 700 - (Date.now() - started))));
});

/* ---------- theme ---------- */
function syncTheme() {
  const choice = getThemeChoice();
  const dark = isDark();
  const t = $("#themeBtn");
  t.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  t.title = t.getAttribute("aria-label");
  $$("#themeSeg [data-theme-set]").forEach(b => {
    b.classList.toggle("active", b.dataset.themeSet === choice);
    b.setAttribute("aria-checked", String(b.dataset.themeSet === choice));
  });
}
$("#themeBtn").addEventListener("click", () => setTheme(isDark() ? "light" : "dark"));
$("#themeSeg").addEventListener("click", e => {
  const b = e.target.closest("[data-theme-set]");
  if (b) { e.stopPropagation(); setTheme(b.dataset.themeSet); }
});
onThemeChange(syncTheme);
syncTheme();
$("#notifHelp").addEventListener("click", () => goTo("support"));
