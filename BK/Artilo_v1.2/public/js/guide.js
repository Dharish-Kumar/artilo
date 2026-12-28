// App guide: what each role can do, how a request moves, and useful tips.
// Opens from the account menu, and once automatically on a person's first sign-in.
import { modal, esc } from "./ui.js";
import { getUser, ROLE_LABEL } from "./auth.js";
import { DELETE_AFTER_DAYS } from "./requests.js";

const ROLES = [
  {
    key: "contributor",
    summary: "Raises requests and keeps them up to date.",
    can: [
      "Raise a request: add SKUs by hand, or from an Excel, CSV or Google Sheet",
      "Attach reference files for each SKU",
      "Edit your own requests while they're Open or On hold",
      "Put your own request on hold, and resume it",
      `Delete your own requests. If an editor has started work, put it on hold first (the app offers this), then delete it. An admin can restore it for ${DELETE_AFTER_DAYS} days`,
      "See every request, its history and its files",
      "Get an email at each step of your requests"
    ]
  },
  {
    key: "editor",
    summary: "Does the editing work and delivers the images.",
    can: [
      "See every request, its SKUs and reference files",
      "Click Start work on an Open request. It's assigned to you",
      "Upload the finished images: one folder, with a subfolder per SKU",
      "Upload some SKUs now and the rest later (the request goes On hold with your note)",
      "Put your work on hold with a reason, and resume it",
      "View and share the delivered files"
    ]
  },
  {
    key: "admin",
    summary: "Can do everything, and manages the app.",
    can: [
      "Everything a Contributor and an Editor can do",
      "Edit or delete any request",
      `Restore deleted requests within ${DELETE_AFTER_DAYS} days`,
      "Users page: add people, change roles, remove or give back access, delete people from the list (one at a time or several together)",
      "Answer and resolve everyone's tickets on the Help & support page"
    ]
  }
];

const STEPS = [
  ["open", "Open", "Raised and waiting for an editor"],
  ["in_progress", "In progress", "An editor started work"],
  ["on_hold", "On hold", "Paused, with a reason (for example, waiting for a reference)"],
  ["completed", "Completed", "Every SKU has been delivered"]
];

const SEEN_KEY = email => `ier.guideSeen.${email}`;

/** A small card in the bottom-right corner, once for each person: open the guide, or close it. */
export function showGuidePrompt() {
  const user = getUser();
  if (!user || document.querySelector(".guide-prompt")) return;
  try { if (localStorage.getItem(SEEN_KEY(user.email))) return; } catch { return; }
  const done = () => {
    try { localStorage.setItem(SEEN_KEY(user.email), "1"); } catch { /* ignore */ }
    hideGuidePrompt();
  };
  const el = document.createElement("div");
  el.className = "guide-prompt";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "App guide");
  el.innerHTML = `
    <button type="button" class="icon-btn gp-x" aria-label="Close">&times;</button>
    <h3>New here? 👋</h3>
    <p>Take a 1-minute look at the app guide: what you can do as ${esc(ROLE_LABEL[user.role] || user.role)}, and how a request moves.</p>
    <div class="gp-actions">
      <button type="button" class="btn btn-ghost btn-sm gp-later">Not now</button>
      <button type="button" class="btn btn-primary btn-sm gp-open">View app guide</button>
    </div>`;
  el.querySelector(".gp-x").addEventListener("click", done);
  el.querySelector(".gp-later").addEventListener("click", done);
  el.querySelector(".gp-open").addEventListener("click", () => { done(); openGuide(); });
  document.body.appendChild(el);
  document.body.classList.add("has-guide-prompt");
}

export function hideGuidePrompt() {
  document.querySelector(".guide-prompt")?.remove();
  document.body.classList.remove("has-guide-prompt");
}

export function openGuide() {
  const user = getUser();
  const mine = user?.role;
  const ordered = [...ROLES].sort((a, b) => (b.key === mine) - (a.key === mine)); // your role first
  modal({
    title: "App guide",
    subtitle: user ? `You're signed in as ${esc(ROLE_LABEL[mine] || mine)}.` : "",
    size: "lg",
    body: `
      <div class="guide">
        <h3 class="guide-h">Who can do what</h3>
        <div class="guide-roles">
          ${ordered.map(r => `
            <section class="guide-role ${r.key === mine ? "is-mine" : ""}">
              <div class="guide-role-head">
                <span class="role-pill role-${r.key}">${ROLE_LABEL[r.key]}</span>
                ${r.key === mine ? `<span class="guide-you">You</span>` : ""}
              </div>
              <p class="muted small">${r.summary}</p>
              <ul>${r.can.map(c => `<li>${esc(c)}</li>`).join("")}</ul>
            </section>`).join("")}
        </div>

        <h3 class="guide-h">How a request moves</h3>
        <ol class="guide-steps">
          ${STEPS.map(([k, label, text]) => `
            <li><span class="badge badge-${k}">${label}</span><span class="muted small">${text}</span></li>`).join("")}
        </ol>

        <h3 class="guide-h">Good to know</h3>
        <ul class="guide-tips">
          <li>Search by request name, subject or person. Type a SKU code and press <b>Enter</b> to find every request that has it.</li>
          <li>Click a request's name for its details and SKU list, and the clock icon for its full history.</li>
          <li>Keep the tab open while an upload runs. If your Google session expires, a <b>Reconnect</b> button lets the upload continue.</li>
          <li>Deleted requests are kept for ${DELETE_AFTER_DAYS} days. To get one back, ask an admin.</li>
          <li>You're signed out automatically after 2 hours without activity (never during an upload).</li>
          <li>The <b>bell</b> next to “Raise request” shows updates on your requests and tickets (started, on hold, uploaded, completed, replies). The number is how many you haven't read. Click one to open it.</li>
          <li>The <b>Dashboard</b> gives an overview: counts by status, what's overdue, your own work, and recent updates. Use the menu on the left to switch pages; the button at its bottom makes it smaller.</li>
          <li>Something not working, or an idea? Open <b>Help &amp; support</b> and click <b>New ticket</b>, or use the <b>Report</b> button on any error message. Replies appear in the ticket and in the bell.</li>
        </ul>
      </div>`,
    footer: `<button type="button" class="btn btn-primary" data-close>Close</button>`
  });
}
