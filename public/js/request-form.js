// Raise or edit a request.
// Tab "SKU list":    toggle → Add manually (max 10 SKUs, each with its files)
//                            → Excel / CSV / Google Sheet (one row per SKU + a Drive link to its files)
// Tab "Bulk upload": Excel / CSV / Google Sheet with one row per IMAGE (one SKU can have many images)
import { db, collection, getDocs, query, orderBy } from "./firebase.js";
import { getUser, ensureGoogleToken } from "./auth.js";
import {
  DRIVE_REQUESTS_FOLDER_ID, MAX_MANUAL_SKUS, MAX_IMAGES_PER_SKU, ATTACHMENT_EXTENSIONS, ATTACHMENT_ACCEPT, IGNORED_FILES
} from "./config.js";
import { modal, toast, esc, normSku, slugify, todayStr, runPool, plural, safeUrl, reportError, confirmDialog, AppError, WORK_TYPES, busyOverlay } from "./ui.js";
import { createUniqueFolder, findOrCreateFolder, uploadFile, exportGoogleSheetCsv } from "./drive.js";
import { downloadTemplate, readSheetFile, readSheetCsv, googleSheetId } from "./excel.js";
import { createRequest, updateRequest, cleanFields, cleanSkus, nextFileVersion, fileVersionEntry } from "./requests.js";
import { emailAfter } from "./email.js";

let seq = 0;
const newRow = (r = {}) => ({
  key: ++seq, skuCode: "", expectedImages: "", notes: "", referenceLink: "", files: [], attachments: [], locked: false, ...r
});

const extOf = name => (name.toLowerCase().includes(".") ? name.toLowerCase().split(".").pop() : "");
const badFiles = files => files.filter(f => !ATTACHMENT_EXTENSIONS.includes(extOf(f.name))).map(f => f.name);

// Bulk "Upload files": a folder with one subfolder per SKU (name = SKU code),
// or loose files for the single SKU typed in the box.
// SKU-like: letters/digits/-/_ only, at least 5 characters (a folder named "Name brand" is not a SKU)
const looksLikeSku = name => /^[A-Za-z0-9_-]{5,}$/.test(String(name || "").trim());

function groupBulkFiles(files, fallbackSku, { knownSkus = null } = {}) {
  const groups = new Map();
  const errors = [];
  const bad = [];
  const loose = new Map(); // picked folder → files lying directly in it
  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (IGNORED_FILES.includes(lower) || lower.startsWith(".")) continue;
    if (!ATTACHMENT_EXTENSIONS.includes(extOf(f.name))) { bad.push(f.name); continue; }
    const all = (f.webkitRelativePath || "").split("/");
    const root = all.length > 1 ? all[0] : "";
    const parts = all.slice(1);
    const code = normSku(parts.length >= 2 ? parts[0] : fallbackSku);
    if (!code) { loose.set(root, [...(loose.get(root) || []), f]); continue; }
    groups.set(code, [...(groups.get(code) || []), f]);
  }
  // Only loose files, and the picked folder is named like a SKU: the person picked one SKU folder itself
  if (loose.size === 1 && !groups.size) {
    const [root, list] = [...loose.entries()][0];
    const asSku = normSku(root);
    if (root && ((knownSkus && knownSkus.has(asSku)) || (!knownSkus && looksLikeSku(root)))) {
      groups.set(asSku, list);
      loose.clear();
    }
  }
  if (loose.size) {
    const [root, list] = [...loose.entries()][0];
    const names = list.map(f => f.name);
    const n = [...loose.values()].reduce((t, l) => t + l.length, 0);
    errors.push(root
      ? `${plural(n, "file")} (e.g. ${names[0]}) ${n === 1 ? "is" : "are"} directly inside “${root}”, not inside a SKU folder, so the app can't tell which SKU ${n === 1 ? "it belongs" : "they belong"} to. ` +
        `Either pick the master folder that holds one folder per SKU (each named with the SKU code), move these files into their SKU folder, or type the SKU code in the box for them.`
      : `Type the SKU code for these ${plural(n, "file")} (e.g. ${names[0]}): they aren't inside a SKU folder.`);
  }
  if (bad.length) errors.push(`These file types aren't allowed (only ${ATTACHMENT_EXTENSIONS.join(", ")}): ${bad.slice(0, 6).join(", ")}${bad.length > 6 ? ` and ${bad.length - 6} more` : ""}`);
  const rows = [...groups.entries()].map(([skuCode, list]) => ({
    skuCode, expectedImages: list.length, notes: "", referenceLink: "", attachments: [], files: list
  }));
  rows.filter(r => r.expectedImages > MAX_IMAGES_PER_SKU)
    .forEach(r => errors.push(`SKU ${r.skuCode} has ${r.expectedImages} files. The limit is ${MAX_IMAGES_PER_SKU} per SKU.`));
  if (!rows.length && !errors.length) errors.push("No usable files were found in what you picked.");
  return { rows, errors };
}

const sourceBox = (kind, hint) => `
  <div class="excel-box src" data-kind="${kind}">
    <p class="hint">${hint}</p>
    <div class="row-between">
      <label class="file-pick big"><input type="file" class="src-file" accept=".xlsx,.xls,.csv"><span class="src-file-name ellipsis">Choose Excel or CSV file</span></label>
      <button type="button" class="btn btn-ghost btn-sm src-template">Download template</button>
    </div>
    <div class="src-or">or paste a Google Sheet link</div>
    <div class="src-link-row">
      <input class="input src-link" placeholder="https://docs.google.com/spreadsheets/d/…">
      <button type="button" class="btn btn-ghost btn-sm src-load">Load sheet</button>
    </div>
    <div class="src-preview"></div>
  </div>`;

export async function openRequestForm(existing = null) {
  const editing = Boolean(existing);
  const s = {
    tab: "list",          // list | bulk
    mode: "manual",       // manual | sheet   (inside the SKU list tab)
    bulkMode: "sheet",    // sheet | files    (inside the Bulk upload tab)
    bulk: { files: [], rows: [], errors: [] },
    rev: { files: [], rows: [], errors: [] },  // editing: new files → next version (v2, v3…)
    rows: editing ? [] : [newRow()],
    src: { sku: { file: null, sheetId: null, url: "", preview: null }, bulk: { file: null, sheetId: null, url: "", preview: null } },
    busy: false
  };

  const nextV = editing ? nextFileVersion(existing) : 1;
  const m = modal({
    title: editing ? `${existing.status === "on_hold" ? "Fix request" : "Edit request"} · ${existing.name}` : "Raise an image editing request",
    size: "lg",
    backdropClose: false,
    body: `
      <form class="form" novalidate>
        <div class="form-row two">
          <label>Request name (SKU code or brand) *
            <input class="input" name="reqName" maxlength="120" placeholder="8901234567890 or Brand name"></label>
          <label>Priority
            <select class="input" name="priority">
              <option value="low">Low</option><option value="normal" selected>Normal</option>
              <option value="high">High</option><option value="urgent">Urgent</option>
            </select></label>
        </div>
        <label>Subject *<input class="input" name="subject" maxlength="200" placeholder="Background removal for festive catalogue"></label>
        <fieldset class="checks work-types" aria-required="true">
          <legend>Type of work *</legend>
          ${WORK_TYPES.map(t => `<label class="check"><input type="checkbox" name="workTypes" value="${esc(t)}"> ${esc(t)}</label>`).join("")}
        </fieldset>
        <label><span>Instructions <span class="label-opt">(optional)</span></span><textarea class="input" name="instructions" rows="4" maxlength="5000" placeholder="White background, 2000×2000 px, keep natural shadows, export JPG 90%."></textarea></label>
        <div class="form-row two">
          <label>Due date<input class="input" type="date" name="dueDate" ${editing ? "" : `min="${todayStr()}"`}></label>
          <div class="stat-box"><span class="muted small">Total</span><strong class="f-total">0 SKUs · 0 images</strong></div>
        </div>

        ${editing ? "" : `
          <div class="tabs">
            <button type="button" class="tab active" data-tab="list">SKU list</button>
            <button type="button" class="tab" data-tab="bulk">Bulk upload</button>
          </div>`}

        <div class="f-tab-list">
          ${editing ? "" : `
            <div class="segmented">
              <button type="button" class="active" data-mode="manual">Add manually (max ${MAX_MANUAL_SKUS})</button>
              <button type="button" data-mode="sheet">Excel / CSV / Google Sheet</button>
            </div>`}
          <div class="f-manual sku-table-wrap">
            <div class="sku-scroll"><table class="sku-table">
              <thead><tr><th>SKU code *</th><th>Images *</th><th>Notes</th><th>Files</th><th></th></tr></thead>
              <tbody class="f-rows"></tbody>
            </table></div>
            <button type="button" class="btn btn-ghost btn-sm f-add">+ Add SKU</button>
            <p class="hint f-limit"></p>
          </div>
          ${editing ? "" : `<div class="f-sheet hidden">${sourceBox("sku",
            "One row per SKU: <b>SKU code</b>, <b>Image count</b>, <b>Files link</b> (a Drive folder or file link with that SKU's files) and optional <b>Notes</b>.")}</div>`}
        </div>

        ${editing ? `
          <div class="rev-box">
            <h4>Upload new files <span class="rev-tag">saved as v${nextV}</span></h4>
            <p class="hint">${existing.status === "on_hold" ? "The editor asked for changes? " : ""}Pick your master folder (one subfolder per SKU, named with the SKU code), or files for one SKU. They're saved in a new folder ending in <b>_v${nextV}</b>, so the editor always knows which files are newest and earlier files stay as they were.</p>
            <div class="src-link-row"><input class="input rv-sku" placeholder="SKU code (for files not inside a SKU folder)"></div>
            <div class="pick-row">
              <label class="file-pick big"><input type="file" class="rv-folder" webkitdirectory directory multiple><span>Choose folder</span></label>
              <label class="file-pick big"><input type="file" class="rv-files" multiple accept="${ATTACHMENT_ACCEPT}"><span>Choose files</span></label>
              <button type="button" class="btn btn-ghost btn-sm rv-clear hidden">Remove new files</button>
            </div>
            <div class="rv-preview"></div>
          </div>` : ""}

        ${editing ? "" : `<div class="f-tab-bulk hidden">
          <div class="segmented">
            <button type="button" class="active" data-bulk="sheet">Excel / CSV / Google Sheet</button>
            <button type="button" data-bulk="files">Upload files</button>
          </div>
          <div class="f-bulk-sheet">${sourceBox("bulk",
            "One row per image: <b>SKU code</b> and <b>Image link</b> (optional <b>Notes</b>). Rows with the same SKU code become one SKU, so one SKU can have hundreds of images.")}</div>
          <div class="f-bulk-files excel-box hidden">
            <p class="hint">Pick a folder with <b>one subfolder per SKU</b> (folder name = SKU code), or pick files for <b>one SKU</b> and type its code. Allowed: ${ATTACHMENT_EXTENSIONS.join(", ")}.</p>
            <div class="src-link-row"><input class="input bf-sku" placeholder="SKU code (for files not inside a SKU folder)"></div>
            <div class="pick-row">
              <label class="file-pick big"><input type="file" class="bf-folder" webkitdirectory directory multiple><span>Choose folder</span></label>
              <label class="file-pick big"><input type="file" class="bf-files" multiple accept="${ATTACHMENT_ACCEPT}"><span>Choose files</span></label>
            </div>
            <div class="bf-preview"></div>
          </div>
        </div>`}

        <p class="error-text f-error" role="alert"></p>
      </form>`,
    footer: `
      <span class="muted small grow f-progress"></span>
      <button type="button" class="btn btn-ghost" data-close>Cancel</button>
      <button type="button" class="btn btn-primary f-submit">${editing ? "Save changes" : "Submit"}</button>`
  });
  const form = m.$("form");
  form.addEventListener("submit", e => e.preventDefault());
  const setError = msg => {
    const el = m.$(".f-error");
    el.textContent = msg;
    if (msg) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  // Ask before throwing away typed work (Esc, ×, Cancel)
  let dirty = false;
  form.addEventListener("input", e => {
    dirty = true;
    if (e.target.getAttribute("aria-invalid") === "true" && e.target.value.trim()) e.target.removeAttribute("aria-invalid");
  });
  form.addEventListener("change", () => { dirty = true; });
  m.setBeforeClose(() => {
    if (!dirty || s.busy) return true;
    confirmDialog({
      title: editing ? "Discard your changes?" : "Discard this request?",
      message: `<p>${editing ? "Your changes" : "What you've entered"} will be lost.</p>`,
      confirmLabel: "Discard",
      cancelLabel: "Keep editing",
      danger: true,
      onConfirm: () => m.close(true)
    });
    return false;
  });
  let busy = null;
  const setProgress = msg => { m.$(".f-progress").textContent = msg; busy?.set(msg); };

  /* ---------- edit: load existing SKUs ---------- */
  if (editing) {
    form.reqName.value = existing.name || "";
    form.priority.value = ["low", "normal", "high", "urgent"].includes(existing.priority) ? existing.priority : "normal";
    form.subject.value = existing.subject || "";
    form.instructions.value = existing.instructions || "";
    const had = new Set(existing.workTypes || []);
    form.querySelectorAll('input[name="workTypes"]').forEach(c => { c.checked = had.has(c.value); });
    form.dueDate.value = existing.dueDate || "";
    m.$(".f-rows").innerHTML = `<tr><td colspan="5"><div class="spinner"></div></td></tr>`;
    m.$(".f-submit").disabled = true;
    let snap;
    try {
      snap = await getDocs(query(collection(db, "requests", existing.id, "skus"), orderBy("skuCode")));
    } catch (err) {
      m.$(".f-rows").innerHTML = `<tr><td colspan="5"><div class="alert alert-error">The SKU list couldn't be loaded. ${esc(reportError(err, "edit load"))}</div></td></tr>`;
      return;
    }
    m.$(".f-submit").disabled = false;
    s.rows = snap.docs.map(d => {
      const x = d.data();
      return newRow({
        skuCode: x.skuCode, expectedImages: String(x.expectedImages), notes: x.notes || "",
        referenceLink: x.referenceLink || "", attachments: x.attachments || [], locked: x.status === "delivered"
      });
    });
  }

  /* ---------- which rows count right now ---------- */
  const bulkFiles = () => !editing && s.tab === "bulk" && s.bulkMode === "files";
  const activeKind = () => (editing || bulkFiles() ? null : s.tab === "bulk" ? "bulk" : s.mode === "sheet" ? "sku" : null);
  const activeRows = () => {
    if (bulkFiles()) return s.bulk.rows;
    const kind = activeKind();
    return kind ? s.src[kind].preview?.rows || [] : s.rows;
  };
  const updateTotal = () => {
    const rows = activeRows();
    const imgs = rows.reduce((t, r) => t + (Number(r.expectedImages) || 0), 0);
    m.$(".f-total").textContent = `${plural(rows.length, "SKU")} · ${plural(imgs, "image")}`;
    if (!editing && !form.reqName.dataset.touched && rows.length === 1 && rows[0].skuCode) {
      form.reqName.value = normSku(rows[0].skuCode);
    }
  };

  /* ---------- tab + toggle ---------- */
  const showSections = () => {
    m.$$("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === s.tab));
    m.$$("[data-mode]").forEach(b => b.classList.toggle("active", b.dataset.mode === s.mode));
    m.$(".f-tab-list").classList.toggle("hidden", s.tab !== "list");
    m.$(".f-tab-bulk")?.classList.toggle("hidden", s.tab !== "bulk");
    m.$(".f-manual").classList.toggle("hidden", s.mode !== "manual");
    m.$(".f-sheet")?.classList.toggle("hidden", s.mode !== "sheet");
    m.$$("[data-bulk]").forEach(b => b.classList.toggle("active", b.dataset.bulk === s.bulkMode));
    m.$(".f-bulk-sheet")?.classList.toggle("hidden", s.bulkMode !== "sheet");
    m.$(".f-bulk-files")?.classList.toggle("hidden", s.bulkMode !== "files");
    updateTotal();
  };
  m.$$("[data-bulk]").forEach(b => b.addEventListener("click", () => { s.bulkMode = b.dataset.bulk; showSections(); }));

  /* ---------- bulk: upload files ---------- */
  const renderBulkFiles = () => {
    const { rows, errors } = s.bulk;
    const imgs = rows.reduce((t, r) => t + r.expectedImages, 0);
    m.$(".bf-preview").innerHTML =
      (errors.length ? `<div class="alert alert-error"><ul>${errors.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "") +
      (rows.length ? `
        <div class="alert alert-info"><strong>${plural(rows.length, "SKU")} · ${plural(imgs, "file")}</strong></div>
        <table class="sku-table compact">
          <thead><tr><th>SKU code</th><th>Files</th></tr></thead>
          <tbody>${rows.slice(0, 8).map(r => `<tr><td class="mono">${esc(r.skuCode)}</td><td>${r.expectedImages}</td></tr>`).join("")}</tbody>
        </table>${rows.length > 8 ? `<p class="hint">…and ${rows.length - 8} more SKUs</p>` : ""}` : "");
    updateTotal();
  };
  const pickBulk = input => {
    s.bulk.files = [...input.files];
    input.value = "";
    s.bulk = { files: s.bulk.files, ...groupBulkFiles(s.bulk.files, m.$(".bf-sku").value) };
    renderBulkFiles();
  };
  m.$(".bf-folder")?.addEventListener("change", e => pickBulk(e.target));
  m.$(".bf-files")?.addEventListener("change", e => pickBulk(e.target));
  m.$(".bf-sku")?.addEventListener("input", () => {
    if (!s.bulk.files.length) return;
    s.bulk = { files: s.bulk.files, ...groupBulkFiles(s.bulk.files, m.$(".bf-sku").value) };
    renderBulkFiles();
  });
  /* ---------- editing: new files as the next version ---------- */
  const regroupRev = () => {
    const known = new Set(s.rows.map(r => normSku(r.skuCode)));
    const g = groupBulkFiles(s.rev.files, m.$(".rv-sku")?.value || "", { knownSkus: known });
    const unknown = g.rows.map(r => r.skuCode).filter(c => !known.has(c));
    if (unknown.length) g.errors.push(`${unknown.length === 1 ? "This SKU isn't" : "These SKUs aren't"} in the request: ${unknown.slice(0, 6).join(", ")}${unknown.length > 6 ? "…" : ""}. Check the folder names, or add the SKU in the list above first.`);
    s.rev = { files: s.rev.files, ...g };
    if (!s.rev.files.length) s.rev = { files: [], rows: [], errors: [] };
    const out = m.$(".rv-preview");
    const files = s.rev.rows.reduce((t, r) => t + r.expectedImages, 0);
    out.innerHTML = !s.rev.files.length ? "" :
      (s.rev.errors.length ? `<div class="alert alert-error"><ul>${s.rev.errors.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "") +
      (s.rev.rows.length ? `<div class="alert alert-info"><strong>v${nextV}: ${plural(files, "file")} for ${plural(s.rev.rows.length, "SKU")}</strong> · ${s.rev.rows.slice(0, 6).map(r => `${esc(r.skuCode)} (${r.expectedImages})`).join(", ")}${s.rev.rows.length > 6 ? "…" : ""}</div>` : "");
    m.$(".rv-clear")?.classList.toggle("hidden", !s.rev.files.length);
  };
  const pickRev = input => { s.rev.files = [...input.files]; input.value = ""; regroupRev(); dirty = true; };
  m.$(".rv-folder")?.addEventListener("change", e => pickRev(e.target));
  m.$(".rv-files")?.addEventListener("change", e => pickRev(e.target));
  m.$(".rv-sku")?.addEventListener("input", () => { if (s.rev.files.length) regroupRev(); });
  m.$(".rv-clear")?.addEventListener("click", () => { s.rev.files = []; regroupRev(); });

  m.$$("[data-tab]").forEach(b => b.addEventListener("click", () => { s.tab = b.dataset.tab; showSections(); }));
  m.$$("[data-mode]").forEach(b => b.addEventListener("click", () => { s.mode = b.dataset.mode; showSections(); }));

  /* ---------- manual rows (max 10 when raising) ---------- */
  const limit = editing ? Infinity : MAX_MANUAL_SKUS;
  const renderRows = () => {
    m.$(".f-rows").innerHTML = s.rows.map(r => `
      <tr data-key="${r.key}" class="${r.locked ? "locked" : ""}">
        <td><input class="input" data-f="skuCode" value="${esc(r.skuCode)}" placeholder="SKU code" aria-label="SKU code" ${r.locked || (editing && r.attachments.length) ? "disabled" : ""}></td>
        <td><input class="input num" data-f="expectedImages" type="number" min="1" max="${MAX_IMAGES_PER_SKU}" value="${esc(r.expectedImages)}" placeholder="6" aria-label="Number of images" ${r.locked ? "disabled" : ""}></td>
        <td><input class="input" data-f="notes" value="${esc(r.notes)}" placeholder="Optional" aria-label="Notes" ${r.locked ? "disabled" : ""}></td>
        <td class="nowrap">
          ${r.locked ? `<span class="muted small">Delivered</span>` : `
            <label class="file-pick"><input type="file" multiple data-f="files" accept="${ATTACHMENT_ACCEPT}"><span>${r.files.length ? `${plural(r.files.length, "file")} added` : "Add files"}</span></label>`}
          ${r.attachments.length ? `<span class="muted small"> · ${r.attachments.length} saved</span>` : ""}
        </td>
        <td>${!r.locked && s.rows.length > 1 ? `<button type="button" class="icon-btn f-remove" aria-label="Remove SKU">&times;</button>` : ""}</td>
      </tr>`).join("");
    const full = s.rows.length >= limit;
    m.$(".f-add").disabled = full;
    m.$(".f-limit").textContent = editing ? "" : full
      ? `${MAX_MANUAL_SKUS} of ${MAX_MANUAL_SKUS} SKUs. For more, use Excel / CSV / Google Sheet.`
      : `${s.rows.length} of ${MAX_MANUAL_SKUS} SKUs`;
    updateTotal();
  };
  renderRows();

  m.$(".f-rows").addEventListener("input", e => {
    const tr = e.target.closest("tr[data-key]");
    const f = e.target.dataset.f;
    if (!tr || !f || f === "files") return;
    s.rows.find(r => r.key === Number(tr.dataset.key))[f] = e.target.value;
    updateTotal();
  });
  m.$(".f-rows").addEventListener("change", e => {
    if (e.target.dataset.f !== "files") return;
    const row = s.rows.find(r => r.key === Number(e.target.closest("tr").dataset.key));
    row.files = [...e.target.files];
    e.target.nextElementSibling.textContent = row.files.length ? `${plural(row.files.length, "file")} added` : "Add files";
  });
  m.$(".f-rows").addEventListener("click", e => {
    if (!e.target.closest(".f-remove")) return;
    const key = Number(e.target.closest("tr").dataset.key);
    s.rows = s.rows.filter(r => r.key !== key);
    renderRows();
  });
  m.$(".f-add").addEventListener("click", () => {
    if (s.rows.length >= limit) return;
    s.rows.push(newRow());
    renderRows();
  });
  form.reqName.addEventListener("input", () => { form.reqName.dataset.touched = "1"; });

  /* ---------- Excel / CSV / Google Sheet (both kinds) ---------- */
  m.$$(".src").forEach(box => {
    const kind = box.dataset.kind;
    const st = s.src[kind];

    box.querySelector(".src-template").addEventListener("click", async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try { await downloadTemplate(kind); }
      catch (err) { toast(reportError(err, "template"), "error"); }
      finally { btn.disabled = false; }
    });

    box.querySelector(".src-file").addEventListener("change", async e => {
      st.file = e.target.files[0] || null;
      st.sheetId = null;
      st.url = "";
      box.querySelector(".src-link").value = "";
      box.querySelector(".src-file-name").textContent = st.file ? st.file.name : "Choose Excel or CSV file";
      st.preview = null;
      if (st.file) {
        box.querySelector(".src-preview").innerHTML = `<div class="spinner"></div>`;
        try { st.preview = await readSheetFile(st.file, kind); }
        catch (err) { st.preview = { rows: [], errors: [reportError(err, "sheet file")] }; }
      }
      renderPreview(box, st, kind);
    });

    box.querySelector(".src-load").addEventListener("click", async () => {
      const url = box.querySelector(".src-link").value.trim();
      const id = googleSheetId(url);
      if (!url) { st.preview = { rows: [], errors: ["Paste a Google Sheet link first."] }; return renderPreview(box, st, kind); }
      if (!id) { st.preview = { rows: [], errors: ["That isn't a Google Sheet link. It should look like https://docs.google.com/spreadsheets/d/…"] }; return renderPreview(box, st, kind); }
      const tokenReady = ensureGoogleToken(); // inside the click
      const btn = box.querySelector(".src-load");
      btn.disabled = true;
      btn.textContent = "Loading…";
      try {
        await tokenReady;
        const csv = await exportGoogleSheetCsv(id);
        st.preview = await readSheetCsv(csv, kind);
        st.sheetId = id;
        st.url = `https://docs.google.com/spreadsheets/d/${id}/edit`; // stored link is always a clean Google link
        st.file = null;
        box.querySelector(".src-file").value = "";
        box.querySelector(".src-file-name").textContent = "Choose Excel or CSV file";
      } catch (err) {
        st.preview = { rows: [], errors: [`Couldn't open the sheet. ${reportError(err, "google sheet")} Check the link, and that your account can open the sheet.`] };
      } finally {
        btn.disabled = false;
        btn.textContent = "Load sheet";
      }
      renderPreview(box, st, kind);
    });
  });

  function renderPreview(box, st, kind) {
    const p = st.preview;
    const out = box.querySelector(".src-preview");
    if (!p) { out.innerHTML = ""; updateTotal(); return; }
    const imgs = p.rows.reduce((t, r) => t + r.expectedImages, 0);
    const errors = p.errors.length ? `
      <div class="alert alert-error"><strong>Fix these and load again:</strong>
        <ul>${p.errors.slice(0, 12).map(x => `<li>${esc(x)}</li>`).join("")}</ul>
        ${p.errors.length > 12 ? `<div>…and ${p.errors.length - 12} more</div>` : ""}</div>` : "";
    const source = st.sheetId ? "Google Sheet" : st.file?.name || "";
    const table = p.rows.length ? `
      <div class="alert alert-info">${esc(source)}: <strong>${plural(p.rows.length, "SKU")} · ${plural(imgs, "image")}</strong></div>
      <table class="sku-table compact">
        <thead><tr><th>SKU code</th><th>Images</th><th>${kind === "bulk" ? "Image links" : "Files link"}</th><th>Notes</th></tr></thead>
        <tbody>${p.rows.slice(0, 8).map(r => `
          <tr>
            <td class="mono">${esc(r.skuCode)}</td>
            <td>${r.expectedImages}</td>
            <td>${kind === "bulk"
              ? plural(r.attachments.length, "link")
              : safeUrl(r.referenceLink) ? `<a href="${esc(safeUrl(r.referenceLink))}" target="_blank" rel="noopener noreferrer">Open</a>` : `<span class="muted">—</span>`}</td>
            <td class="clip">${esc(r.notes)}</td>
          </tr>`).join("")}</tbody>
      </table>
      ${p.rows.length > 8 ? `<p class="hint">…and ${p.rows.length - 8} more SKUs</p>` : ""}` : "";
    out.innerHTML = errors + table;
    updateTotal();
  }

  showSections();

  /* ---------- submit ---------- */
  m.$(".f-submit").addEventListener("click", async () => {
    if (s.busy) return;
    setError("");
    const user = getUser();
    const fields = {
      name: form.reqName.value, subject: form.subject.value, instructions: form.instructions.value,
      workTypes: [...form.querySelectorAll('input[name="workTypes"]:checked')].map(c => c.value),
      priority: form.priority.value, dueDate: form.dueDate.value
    };
    const kind = editing ? null : activeKind();
    const src = kind ? s.src[kind] : null;
    // Mark empty required fields and jump to the first one
    const empty = ["reqName", "subject"].filter(n => !form[n].value.trim());
    ["reqName", "subject"].forEach(n => form[n].setAttribute("aria-invalid", String(empty.includes(n))));
    const noType = !fields.workTypes.length;
    m.$(".work-types").setAttribute("aria-invalid", String(noType));
    if (empty.length) form[empty[0]].focus();
    else if (noType) m.$(".work-types input").focus();
    try {
      cleanFields(fields);
      if (!editing && fields.dueDate && fields.dueDate < todayStr()) throw new AppError("The due date can't be in the past.");
      if (editing && fields.dueDate && fields.dueDate !== (existing.dueDate || "") && fields.dueDate < todayStr()) throw new AppError("The due date can't be in the past.");
      if (src) {
        if (!src.preview) throw new AppError(kind === "bulk" ? "Choose a file or load a Google Sheet for the bulk upload." : "Choose a file or load a Google Sheet.");
        if (src.preview.errors.length) throw new AppError("Fix the errors in the sheet first.");
      }
      if (!editing && !kind && !bulkFiles() && s.rows.length > MAX_MANUAL_SKUS) throw new AppError(`Add at most ${MAX_MANUAL_SKUS} SKUs manually. Use a sheet for more.`);
      if (bulkFiles()) {
        if (!s.bulk.files.length) throw new AppError("Choose a folder or files for the bulk upload.");
        if (s.bulk.errors.length) throw new AppError(s.bulk.errors[0]);
      }
      if (editing && s.rev.errors.length) throw new AppError(s.rev.errors[0]);
      const wrong = !kind && !bulkFiles() ? badFiles(s.rows.flatMap(r => r.files)) : [];
      if (wrong.length) throw new AppError(`These file types aren't allowed (only ${ATTACHMENT_EXTENSIONS.join(", ")}): ${wrong.slice(0, 5).join(", ")}`);
      cleanSkus(activeRows());
    } catch (err) {
      setError(reportError(err, "form check"));
      return;
    }

    const rowFiles = [
      ...(bulkFiles() ? s.bulk.rows : !kind ? s.rows.filter(r => r.files.length) : []),
      ...(editing ? s.rev.rows : [])
    ];
    const needsDrive = Boolean(src?.file || rowFiles.length);
    const tokenReady = ensureGoogleToken(); // inside the click: uploads + the email
    tokenReady.catch(() => {});
    s.busy = true;
    m.lock(true);
    m.$(".f-submit").disabled = true;
    busy = busyOverlay({
      within: m.el.querySelector(".modal-box"),
      tool: rowFiles.length ? "brush" : "pen",
      title: editing ? (rowFiles.length ? `Saving new files as v${nextV}` : "Saving your changes") : "Raising your request",
      text: "Getting things ready…"
    });

    try {
      if (needsDrive) {
        setProgress("Connecting to Google…");
        await tokenReady;
      }
      let requestFolder = existing?.requestFolder || null;
      let newFolder = null;
      if (needsDrive && !requestFolder?.id) {
        setProgress("Creating the request folder…");
        newFolder = await createUniqueFolder(`${slugify(fields.name)}_${todayStr()}`, DRIVE_REQUESTS_FOLDER_ID);
        requestFolder = { id: newFolder.id, name: newFolder.name, link: newFolder.link };
      }
      // Files go into a version folder inside the request folder: <request folder>_v1, _v2…
      let versionFolder = null;
      const base = requestFolder?.name || `${slugify(fields.name)}_${todayStr()}`;

      // The sheet itself: an uploaded file is saved in the request folder; a Google Sheet is linked
      let excel = null;
      if (src?.file) {
        setProgress("Uploading the sheet…");
        const f = await uploadFile(src.file, requestFolder.id);
        excel = { id: f.id, name: f.name, link: f.link };
      } else if (src?.sheetId) {
        excel = { id: src.sheetId, name: "Google Sheet", link: src.url };
      }

      // Manual rows: each SKU's files go into a subfolder named by its SKU code
      const added = {};
      const folderLinks = {};
      const jobs = [];
      rowFiles.forEach(r => r.files.forEach(file => jobs.push({ code: normSku(r.skuCode), file })));
      if (jobs.length) {
        setProgress(`Creating folder ${base}_v${nextV}…`);
        versionFolder = await createUniqueFolder(`${base}_v${nextV}`, requestFolder.id);
        const folders = new Map();
        for (const code of new Set(jobs.map(j => j.code))) {
          setProgress(`Preparing folder ${code}…`);
          const folder = await findOrCreateFolder(code, versionFolder.id);
          folders.set(code, folder.id);
          folderLinks[code] = folder.link;
        }
        let done = 0;
        await runPool(jobs, 4, async job => {
          const f = await uploadFile(job.file, folders.get(job.code));
          (added[job.code] = added[job.code] || []).push(f);
          setProgress(`Uploading files: ${++done} / ${jobs.length}`);
        });
      }
      // New files replace a SKU's file links (the earlier ones stay in their version folder);
      // only the first 20 links are kept (a SKU can have thousands), the SKU folder link has them all.
      const rows = activeRows().map(r => {
        const code = normSku(r.skuCode);
        const fresh = added[code];
        if (!fresh) return { ...r, files: undefined };
        return { ...r, files: undefined, referenceLink: folderLinks[code] || r.referenceLink || "", attachments: fresh.slice(0, 20) };
      });
      const fileVersion = versionFolder
        ? fileVersionEntry(user, nextV, versionFolder, { fileCount: jobs.length, skuCodes: Object.keys(added) })
        : null;

      setProgress("Saving…");
      let result;
      if (editing) {
        result = await updateRequest(user, existing, fields, rows, { requestFolder: newFolder ? requestFolder : undefined, fileVersion });
        const msg = !result ? "Nothing changed." : fileVersion ? `Saved. New files are in v${nextV}.` : "Request updated.";
        // Fixed a request on hold: offer to resume straight away
        const resume = result && existing.status === "on_hold" ? {
          label: "Resume work now",
          onClick: async () => { const d = await import("./dashboard.js"); d.act("resume", existing); }
        } : null;
        toast(resume ? `${msg} Resume work when you're ready.` : msg, result ? "success" : "info", resume ? 15000 : 5000, resume);
      } else {
        result = await createRequest(user, fields, rows, { excel, requestFolder, fileVersion });
        toast(`Request "${fields.name.trim()}" raised with ${plural(rows.length, "SKU")}.`, "success");
      }
      busy?.close();
      m.lock(false);
      m.close(true);
      if (result) emailAfter(result.id || existing.id, result.historyId, tokenReady);
    } catch (err) {
      busy?.close();
      busy = null;
      setError(reportError(err, editing ? "edit request" : "raise request"));
      s.busy = false;
      m.lock(false);
      m.$(".f-submit").disabled = false;
      setProgress("");
    }
  });
}