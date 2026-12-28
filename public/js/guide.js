// App guide: a PDF per role. A small card offers it once, on a person's first sign-in.
import { esc } from "./ui.js";
import { getUser, ROLE_LABEL } from "./auth.js";

const SEEN_KEY = email => `ier.guideSeen.${email}`;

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
    <h3>New to Artilo?</h3>
    <p>Read the ${esc(ROLE_LABEL[user.role] || user.role)} guide (PDF, 3–4 pages): what you do in Artilo, how a request moves, and how you work with the other roles.</p>
    <div class="gp-actions">
      <button type="button" class="btn btn-ghost btn-sm gp-later">Not now</button>
      <button type="button" class="btn btn-primary btn-sm gp-open">Open my guide</button>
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

// The App guide is a PDF for your role (Contributor, Editor or Admin), opened in a new tab.
export const GUIDE_PDF = {
  contributor: "guides/artilo-contributor-guide.pdf",
  editor: "guides/artilo-editor-guide.pdf",
  admin: "guides/artilo-admin-guide.pdf"
};
export function openGuide(role = getUser()?.role) {
  const url = GUIDE_PDF[role] || GUIDE_PDF.contributor;
  const w = window.open(url, "_blank", "noopener");
  if (!w) location.href = url; // pop-ups blocked: open it here
}
