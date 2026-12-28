// Team list readable by everyone: admin emails (feedback/reminder emails, messages) and editor emails
// (told about new requests). Kept in settings/admins; updated when an admin opens the app or the Users page.
import { db, doc, getDoc, setDoc, serverTimestamp } from "./firebase.js";
import { BOOTSTRAP_ADMINS } from "./config.js";

const ref = () => doc(db, "settings", "admins");
let cache = null;
let cacheAt = 0;

/** { admins: [...emails], editors: [...emails] } of active people. Cached for 5 minutes. */
export async function getTeam() {
  if (cache && Date.now() - cacheAt < 5 * 60 * 1000) return cache;
  let data = {};
  try {
    const snap = await getDoc(ref());
    data = snap.exists() ? snap.data() : {};
  } catch (err) {
    console.warn("[ImageRequests] team list", err);
  }
  cache = {
    admins: data.emails?.length ? data.emails : BOOTSTRAP_ADMINS.map(e => e.toLowerCase()),
    editors: data.editors || []
  };
  cacheAt = Date.now();
  return cache;
}

export const getAdminEmails = async () => (await getTeam()).admins;

let lastSynced = "";
/** Called by admins with the full user list. Writes only when something changed. */
export async function syncAdminEmails(users, byEmail) {
  const pick = role => users.filter(u => u.active && u.role === role).map(u => u.email).sort();
  const emails = pick("admin");
  const editors = pick("editor");
  const key = emails.join(",") + "|" + editors.join(",");
  if (!emails.length || key === lastSynced) return;
  try {
    const snap = await getDoc(ref());
    const d = snap.data() || {};
    if ((d.emails || []).slice().sort().join(",") + "|" + (d.editors || []).slice().sort().join(",") !== key) {
      await setDoc(ref(), { emails, editors, updatedAt: serverTimestamp(), updatedBy: byEmail });
      cache = null;
    }
    lastSynced = key;
  } catch (err) {
    console.warn("[ImageRequests] team list sync", err);
  }
}
