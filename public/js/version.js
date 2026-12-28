// App version and "new version available" check.
// public/version.json is the only place the version is written (scripts/release.sh updates it).
import { $, show } from "./ui.js";

let loaded = null;   // version this tab started with
let timer = 0;

async function fetchVersion() {
  const res = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`version.json ${res.status}`);
  return res.json();
}

export const appVersion = () => loaded?.version || "";

/** Read the version once, then check every 10 minutes and when the tab comes back into view. */
export async function initVersion() {
  try {
    loaded = await fetchVersion();
    $("#appVersion").textContent = `Artilo version ${loaded.version}`;
    const sb = $("#sbVersion");
    if (sb) { sb.innerHTML = `<span class="sb-text">Artilo</span> v${String(loaded.version).replace(/[^0-9a-z.\-]/gi, "")}`; }
  } catch (err) {
    console.warn("[ImageRequests] version", err);
    return; // not critical
  }
  const check = async () => {
    try {
      const live = await fetchVersion();
      if (live.version && live.version !== loaded.version) {
        $("#updateBarText").textContent = `A new version of the app (${live.version}) is available.`;
        show("#updateBar", true);
        clearInterval(timer);
      }
    } catch { /* offline: try again later */ }
  };
  timer = setInterval(check, 10 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
}

$("#updateBtn")?.addEventListener("click", () => location.reload());
$("#updateLater")?.addEventListener("click", () => show("#updateBar", false));
