// Admin: who can use the app, their role, and bulk actions (change role, remove/give access, delete).
import {
  db, collection, doc, getDoc, setDoc, writeBatch, onSnapshot, query, orderBy, serverTimestamp
} from "./firebase.js";
import { getUser, ROLE_LABEL } from "./auth.js";
import { ALLOWED_DOMAIN } from "./config.js";
import { $, $$, esc, toast, show, formatDate, reportError, confirmDialog, plural, avatarHtml, ICONS, copyText, downloadText, modal, todayStr } from "./ui.js";
import { syncAdminEmails } from "./admins.js";

let unsub = null;
let bound = false;
let users = [];
let filter = "all";
let sortBy = "name";
const ROLE_ORDER = { admin: 0, contributor: 1, editor: 2 };
const lastMs = u => u.lastLogin?.toMillis?.() || 0;
function ago(u) {
  const ms = lastMs(u);
  if (!ms) return "";
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 2) return "Just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return d < 31 ? `${d} day${d === 1 ? "" : "s"} ago` : formatDate(u.lastLogin).replace(/,.*$/, "");
}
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
  const list = users.filter(u =>
    (filter === "all" || (filter === "inactive" ? !u.active : filter === "never" ? !lastMs(u) : u.active && u.role === filter)) &&
    (!s || u.email.includes(s) || String(u.name || "").toLowerCase().includes(s)));
  const name = u => String(u.name && u.name !== u.email ? u.name : u.email).toLowerCase();
  return list.sort((a, b) => sortBy === "recent" ? lastMs(b) - lastMs(a)
    : sortBy === "role" ? (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || name(a).localeCompare(name(b))
      : name(a).localeCompare(name(b)));
}

function render() {
  const me = getUser();
  if (!me) return;

  const counts = {
    all: users.length,
    admin: users.filter(u => u.active && u.role === "admin").length,
    contributor: users.filter(u => u.active && u.role === "contributor").length,
    editor: users.filter(u => u.active && u.role === "editor").length,
    inactive: users.filter(u => !u.active).length,
    never: users.filter(u => !lastMs(u)).length
  };
  Object.entries(counts).forEach(([k, n]) => { const el = $(`[data-ucount="${k}"]`); if (el) el.textContent = n; });
  const week = users.filter(u => u.active && Date.now() - lastMs(u) < 7 * 864e5).length;
  $("#usersStats").innerHTML = [
    ["all", "People", counts.all], ["admin", "Admins", counts.admin], ["contributor", "Contributors", counts.contributor],
    ["editor", "Editors", counts.editor], ["", "Active this week", week]
  ].map(([f, k, v]) => `<button type="button" class="u-stat ${f ? "" : "is-static"}" ${f ? `data-ustat="${f}"` : "disabled"}><span class="k">${k}</span><span class="v">${v}</span></button>`).join("");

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
          <div class="u-person">${avatarHtml(named ? u.name : "", u.email)}
            <div class="min0">
              <div class="strong ellipsis">${esc(named ? u.name : u.email.split("@")[0])}${self ? ` <span class="muted small">(you)</span>` : ""}</div>
              <div class="copy-wrap"><span class="muted xsmall clip">${esc(u.email)}</span>
                <button type="button" class="copy-btn" data-copy-user="${esc(u.email)}" title="Copy email" aria-label="Copy ${esc(u.email)}">${ICONS.copy}</button></div>
            </div>
          </div>
        </td>
        <td><select class="input slim u-role" aria-label="Role for ${esc(u.email)}" ${dis} ${self ? `title="You can't change your own role."` : ""}>
          ${["editor", "contributor", "admin"].map(r => `<option value="${r}" ${u.role === r ? "selected" : ""}>${ROLE_LABEL[r]}</option>`).join("")}
        </select></td>
        <td><label class="switch" ${self ? `title="You can't remove your own access."` : ""}>
          <input type="checkbox" class="u-active" ${u.active ? "checked" : ""} ${dis}>
          <span class="${u.active ? "" : "muted"}">${u.active ? "Active" : "No access"}</span>
        </label></td>
        <td class="nowrap">${lastMs(u) ? `<span title="${esc(formatDate(u.lastLogin))}">${esc(ago(u))}</span>` : `<span class="muted">Never signed in</span>`}</td>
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

  // Filters, sort, search, totals
  const setFilter = f => {
    filter = f;
    $$("#userFilters .chip").forEach(c => {
      c.classList.toggle("active", c.dataset.uf === f);
      c.setAttribute("aria-selected", String(c.dataset.uf === f));
    });
    render();
  };
  $("#userFilters").addEventListener("click", e => {
    const chip = e.target.closest("[data-uf]");
    if (chip && chip.dataset.uf !== filter) setFilter(chip.dataset.uf);
  });
  $("#usersStats").addEventListener("click", e => { const b = e.target.closest("[data-ustat]"); if (b) setFilter(b.dataset.ustat); });
  $("#userSearch").addEventListener("input", render);
  $("#userSort").addEventListener("change", e => { sortBy = e.target.value; render(); });
  $("#userBody").addEventListener("click", async e => {
    const c = e.target.closest("[data-copy-user]");
    if (!c) return;
    await copyText(c.dataset.copyUser);
    toast(`Copied ${c.dataset.copyUser}`, "success", 2500);
  });
  $("#userExport").addEventListener("click", () => {
    const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = visibleUsers().map(u => [u.name && u.name !== u.email ? u.name : "", u.email, ROLE_LABEL[u.role] || u.role,
      u.active ? "Active" : "No access", lastMs(u) ? new Date(lastMs(u)).toISOString().slice(0, 16).replace("T", " ") : ""].map(q).join(","));
    downloadText(`artilo-users-${todayStr()}.csv`, ["Name,Email,Role,Access,Last sign-in", ...rows].join("\n"));
  });
  $("#addManyBtn").addEventListener("click", openAddMany);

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

/* ---------- Add several people at once ---------- */
function openAddMany() {
  const m = modal({
    title: "Add several people",
    size: "md",
    body: `
      <div class="form">
        <label><span>Email addresses <span class="label-opt">(one per line, or separated by commas)</span></span>
          <textarea class="input am-emails" rows="7" placeholder="name.one@${esc(ALLOWED_DOMAIN)}\nname.two@${esc(ALLOWED_DOMAIN)}"></textarea></label>
        <label>Role for everyone
          <select class="input am-role">
            <option value="editor">Editor (start + upload work)</option>
            <option value="contributor">Contributor (raise requests)</option>
            <option value="admin">Admin (everything)</option>
          </select></label>
        <div class="am-check small muted"></div>
      </div>`,
    footer: `<button type="button" class="btn btn-ghost" data-close>Cancel</button>
             <button type="button" class="btn btn-primary am-add" disabled>Add people</button>`
  });
  const parse = () => {
    const all = [...new Set(m.$(".am-emails").value.split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean))];
    const bad = all.filter(e => !emailOk(e));
    const ok = all.filter(e => emailOk(e));
    const already = ok.filter(e => users.some(u => u.email === e && u.active));
    const toAdd = ok.filter(e => !already.includes(e));
    return { bad, already, toAdd };
  };
  const check = () => {
    const { bad, already, toAdd } = parse();
    m.$(".am-check").innerHTML = [
      toAdd.length && `<span class="ok-inline">${plural(toAdd.length, "person", "people")} will be added.</span>`,
      already.length && `${plural(already.length, "person", "people")} already ${already.length === 1 ? "has" : "have"} access (skipped).`,
      bad.length && `<span class="error-inline">Not a valid @${esc(ALLOWED_DOMAIN)} address: ${esc(bad.slice(0, 5).join(", "))}${bad.length > 5 ? "…" : ""}</span>`
    ].filter(Boolean).join("<br>");
    m.$(".am-add").disabled = !toAdd.length;
  };
  m.$(".am-emails").addEventListener("input", check);
  m.$(".am-add").addEventListener("click", async () => {
    const { toAdd } = parse();
    const role = m.$(".am-role").value;
    const me = getUser();
    const btn = m.$(".am-add");
    btn.disabled = true;
    btn.textContent = "Adding…";
    m.lock(true);
    try {
      for (let i = 0; i < toAdd.length; i += 400) {
        const batch = writeBatch(db);
        toAdd.slice(i, i + 400).forEach(email => {
          const existing = users.find(u => u.email === email);
          batch.set(doc(db, "users", email), {
            email, role, active: true, updatedAt: serverTimestamp(), updatedBy: me.email,
            ...(existing ? {} : { name: email, photo: "", createdAt: serverTimestamp() })
          }, { merge: true });
        });
        await batch.commit();
      }
      m.lock(false);
      m.close(true);
      toast(`${plural(toAdd.length, "person", "people")} added as ${ROLE_LABEL[role]}. They can sign in now.`, "success");
    } catch (err) {
      m.lock(false);
      btn.disabled = false;
      btn.textContent = "Add people";
      toast(reportError(err, "add several users"), "error");
    }
  });
}
