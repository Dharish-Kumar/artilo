// Admin: who can use the app, their role, and bulk actions (change role, remove/give access, delete).
import {
  db, collection, doc, getDoc, setDoc, writeBatch, onSnapshot, query, orderBy, serverTimestamp
} from "./firebase.js";
import { getUser, ROLE_LABEL } from "./auth.js";
import { ALLOWED_DOMAIN } from "./config.js";
import { $, $$, esc, toast, show, formatDate, reportError, confirmDialog, plural } from "./ui.js";
import { syncAdminEmails } from "./admins.js";

let unsub = null;
let bound = false;
let users = [];
let filter = "all";
const selected = new Set();

const emailOk = email =>
  new RegExp(`^[a-z0-9._%+-]+@${ALLOWED_DOMAIN.toLowerCase().replace(/[.]/g, "\\.")}$`).test(email);

export function initUsers() {
  bind();
  unsub?.();
  show("#usersLoading", true);
  unsub = onSnapshot(query(collection(db, "users"), orderBy("email")), snap => {
    users = snap.docs.map(d => d.data());
    // Drop selections of people who are no longer in the list
    [...selected].forEach(e => { if (!users.some(u => u.email === e)) selected.delete(e); });
    show("#usersLoading", false);
    render();
    syncAdminEmails(users, getUser()?.email);
  }, err => {
    show("#usersLoading", false);
    $("#userBody").innerHTML = `<tr><td colspan="5"><div class="alert alert-error">The user list couldn't be loaded. ${esc(reportError(err, "users"))}</div></td></tr>`;
  });
}

export function stopUsers() {
  unsub?.();
  unsub = null;
  selected.clear();
}

/* ---------- list ---------- */
function visibleUsers() {
  const s = $("#userSearch").value.trim().toLowerCase();
  return users.filter(u =>
    (filter === "all" || (filter === "inactive" ? !u.active : u.active && u.role === filter)) &&
    (!s || u.email.includes(s) || String(u.name || "").toLowerCase().includes(s)));
}

function render() {
  const me = getUser();
  if (!me) return;

  const counts = {
    all: users.length,
    admin: users.filter(u => u.active && u.role === "admin").length,
    contributor: users.filter(u => u.active && u.role === "contributor").length,
    editor: users.filter(u => u.active && u.role === "editor").length,
    inactive: users.filter(u => !u.active).length
  };
  Object.entries(counts).forEach(([k, n]) => { const el = $(`[data-ucount="${k}"]`); if (el) el.textContent = n; });

  const list = visibleUsers();
  $("#userBody").innerHTML = list.length ? list.map(u => {
    const self = u.email === me.email;
    const dis = self ? "disabled" : "";
    const checked = selected.has(u.email) ? "checked" : "";
    const named = u.name && u.name !== u.email;
    return `
      <tr data-email="${esc(u.email)}" class="${u.active ? "" : "inactive"} ${checked ? "is-selected" : ""}">
        <td class="sel-cell"><input type="checkbox" class="sel-box u-sel" ${checked} ${dis}
          aria-label="Select ${esc(u.email)}" ${self ? `title="You can't select yourself."` : ""}></td>
        <td>
          ${named
            ? `<div>${esc(u.name)}${self ? ` <span class="muted small">(you)</span>` : ""}</div><div class="muted small">${esc(u.email)}</div>`
            : `<div>${esc(u.email)}${self ? ` <span class="muted small">(you)</span>` : ""}</div>`}
        </td>
        <td><select class="input slim u-role" aria-label="Role for ${esc(u.email)}" ${dis} ${self ? `title="You can't change your own role."` : ""}>
          ${["editor", "contributor", "admin"].map(r => `<option value="${r}" ${u.role === r ? "selected" : ""}>${ROLE_LABEL[r]}</option>`).join("")}
        </select></td>
        <td><label class="switch" ${self ? `title="You can't remove your own access."` : ""}>
          <input type="checkbox" class="u-active" ${u.active ? "checked" : ""} ${dis}>
          <span class="${u.active ? "" : "muted"}">${u.active ? "Active" : "No access"}</span>
        </label></td>
        <td class="nowrap">${u.lastLogin ? formatDate(u.lastLogin) : `<span class="muted">Not signed in yet</span>`}</td>
      </tr>`;
  }).join("") : `<tr><td colspan="5" class="muted center empty-row">${users.length ? "No one matches this filter or search." : "No users yet."}</td></tr>`;

  renderBulk();
}

function renderBulk() {
  const me = getUser();
  const selectable = visibleUsers().filter(u => u.email !== me?.email);
  const n = selected.size;
  show("#userBulkBar", n > 0);
  $("#userBulkCount").textContent = `${plural(n, "person", "people")} selected`;
  const all = $("#userSelectAll");
  const shownSelected = selectable.filter(u => selected.has(u.email)).length;
  all.checked = selectable.length > 0 && shownSelected === selectable.length;
  all.indeterminate = shownSelected > 0 && shownSelected < selectable.length;
  all.disabled = selectable.length === 0;
  $("#userBulkRole").value = "";
}

/* ---------- saving ---------- */
async function save(email, role, active) {
  const me = getUser();
  const ref = doc(db, "users", email);
  const snap = await getDoc(ref);
  await setDoc(ref, {
    email, role, active,
    updatedAt: serverTimestamp(), updatedBy: me.email,
    ...(snap.exists() ? {} : { name: email, photo: "", createdAt: serverTimestamp() })
  }, { merge: true });
}

// Keeps at least one admin who can sign in
function leavesNoAdmin(changes) {
  const after = users.map(u => ({ ...u, ...(changes.get(u.email) || {}) })).filter(u => !u.deleted);
  return !after.some(u => u.active && u.role === "admin");
}

async function bulkWrite(emails, change, doneMsg) {
  const me = getUser();
  const list = emails.filter(e => e !== me.email);
  if (!list.length) return;
  const changes = new Map(list.map(e => [e, change === "delete" ? { deleted: true } : change]));
  if (leavesNoAdmin(changes)) {
    toast("At least one person must stay an Admin with access.", "error");
    return;
  }
  setBulkBusy(true);
  try {
    for (let i = 0; i < list.length; i += 400) {
      const batch = writeBatch(db);
      list.slice(i, i + 400).forEach(email => {
        const ref = doc(db, "users", email);
        if (change === "delete") batch.delete(ref);
        else batch.update(ref, { ...change, updatedAt: serverTimestamp(), updatedBy: me.email });
      });
      await batch.commit();
    }
    selected.clear();
    toast(doneMsg(list.length), "success");
  } catch (err) {
    toast(reportError(err, "bulk users"), "error");
  } finally {
    setBulkBusy(false);
    render();
  }
}

function setBulkBusy(busy) {
  $$("#userBulkBar button, #userBulkBar select").forEach(el => { el.disabled = busy; });
}

const namesHtml = emails => {
  const shown = emails.slice(0, 8).map(e => `<li>${esc(e)}</li>`).join("");
  return `<ul class="confirm-list">${shown}${emails.length > 8 ? `<li class="muted">…and ${emails.length - 8} more</li>` : ""}</ul>`;
};

/* ---------- events ---------- */
function bind() {
  if (bound) return;
  bound = true;

  $("#addUserForm").addEventListener("submit", async e => {
    e.preventDefault();
    const input = $("#newUserEmail");
    const btn = $("#addUserBtn");
    const email = input.value.trim().toLowerCase();
    const role = $("#newUserRole").value;
    if (!email) { toast("Enter the person's email address.", "error"); input.focus(); return; }
    if (!emailOk(email)) { toast(`Enter a valid @${ALLOWED_DOMAIN} email address.`, "error"); input.focus(); return; }
    const existing = users.find(u => u.email === email);
    if (existing?.active) {
      toast(`${email} is already in the list as ${ROLE_LABEL[existing.role] || existing.role}. Change their role in the table.`, "error");
      return;
    }
    btn.disabled = true;
    btn.textContent = "Adding…";
    try {
      await save(email, role, true);
      input.value = "";
      toast(existing ? `${email} has access again as ${ROLE_LABEL[role]}.` : `${email} added as ${ROLE_LABEL[role]}. They can sign in now.`, "success");
    } catch (err) {
      toast(reportError(err, "add user"), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Add person";
    }
  });

  // Filters and search
  $("#userFilters").addEventListener("click", e => {
    const chip = e.target.closest("[data-uf]");
    if (!chip || chip.dataset.uf === filter) return;
    filter = chip.dataset.uf;
    $$("#userFilters .chip").forEach(c => {
      c.classList.toggle("active", c === chip);
      c.setAttribute("aria-selected", String(c === chip));
    });
    render();
  });
  $("#userSearch").addEventListener("input", render);

  // Selection
  $("#userSelectAll").addEventListener("change", e => {
    const me = getUser();
    visibleUsers().filter(u => u.email !== me.email).forEach(u => {
      if (e.target.checked) selected.add(u.email); else selected.delete(u.email);
    });
    render();
  });
  $("#userBulkClear").addEventListener("click", () => { selected.clear(); render(); });

  // One row: select, role, access
  $("#userBody").addEventListener("change", e => {
    const tr = e.target.closest("tr[data-email]");
    if (!tr) return;
    const email = tr.dataset.email;

    if (e.target.classList.contains("u-sel")) {
      if (e.target.checked) selected.add(email); else selected.delete(email);
      tr.classList.toggle("is-selected", e.target.checked);
      renderBulk();
      return;
    }

    const role = tr.querySelector(".u-role").value;
    const active = tr.querySelector(".u-active").checked;
    if (leavesNoAdmin(new Map([[email, { role, active }]]))) {
      toast("At least one person must stay an Admin with access.", "error");
      render();
      return;
    }
    const apply = async () => {
      tr.querySelectorAll("select, input").forEach(el => { el.disabled = true; });
      try {
        await save(email, role, active);
        toast(!active ? `${email} can no longer sign in.` : `Saved. ${email} is now ${ROLE_LABEL[role]}.`, "success");
      } catch (err) {
        toast(reportError(err, "save user"), "error");
        render(); // put the row back as it was
      }
    };
    if (e.target.classList.contains("u-active") && !active) {
      const dlg = confirmDialog({
        title: "Remove access?",
        message: `<p><strong>${esc(email)}</strong> won't be able to sign in. Their requests and history are kept, and you can give access back at any time.</p>`,
        confirmLabel: "Remove access",
        danger: true,
        onConfirm: apply
      });
      dlg.onClose(() => { if (!dlg.confirmed) render(); });
      return;
    }
    apply();
  });

  // Bulk actions
  $("#userBulkRole").addEventListener("change", e => {
    const role = e.target.value;
    if (!role) return;
    const emails = [...selected];
    const dlg = confirmDialog({
      title: `Make ${plural(emails.length, "person", "people")} ${ROLE_LABEL[role]}?`,
      message: `<p>These people will become <b>${ROLE_LABEL[role]}</b>:</p>${namesHtml(emails)}`,
      confirmLabel: `Change to ${ROLE_LABEL[role]}`,
      onConfirm: () => bulkWrite(emails, { role }, n => `${plural(n, "person", "people")} changed to ${ROLE_LABEL[role]}.`)
    });
    dlg.onClose(() => { if (!dlg.confirmed) $("#userBulkRole").value = ""; });
  });

  $("#userBulkEnable").addEventListener("click", () => {
    const emails = [...selected];
    bulkWrite(emails, { active: true }, n => `${plural(n, "person", "people")} can sign in again.`);
  });

  $("#userBulkDisable").addEventListener("click", () => {
    const emails = [...selected];
    confirmDialog({
      title: `Remove access for ${plural(emails.length, "person", "people")}?`,
      message: `<p>They won't be able to sign in. Their requests and history are kept, and you can give access back at any time.</p>${namesHtml(emails)}`,
      confirmLabel: "Remove access",
      danger: true,
      onConfirm: () => bulkWrite(emails, { active: false }, n => `${plural(n, "person", "people")} can no longer sign in.`)
    });
  });

  $("#userBulkDelete").addEventListener("click", () => {
    const emails = [...selected];
    confirmDialog({
      title: `Delete ${plural(emails.length, "person", "people")} from the list?`,
      message: `<p>They're removed from the Users list and can't sign in. Their names stay on the requests and history they worked on.</p>
        <p>To let them back in later, add them again with <b>Add person</b>.</p>${namesHtml(emails)}`,
      confirmLabel: "Delete from list",
      danger: true,
      typeToConfirm: "DELETE",
      onConfirm: () => bulkWrite(emails, "delete", n => `${plural(n, "person", "people")} deleted from the list.`)
    });
  });
}
