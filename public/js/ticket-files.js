// Screenshots and files on support tickets and replies.
// Pick, paste (Ctrl/Cmd+V) or drop images; they go to the shared drive in
// "<Requests folder>/Support tickets" and the ticket stores their links.
import { DRIVE_REQUESTS_FOLDER_ID } from "./config.js";
import { findOrCreateFolder, uploadFile } from "./drive.js";
import { esc, formatBytes, safeUrl, AppError } from "./ui.js";

export const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPT = "image/*,.pdf,.txt,.log";
const OK_TYPE = f => /^image\//.test(f.type) || /\.(pdf|txt|log|png|jpe?g|gif|webp|heic)$/i.test(f.name);
const FOLDER_NAME = "Support tickets";
const CLIP = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 11-8.6 8.6a5 5 0 0 1-7-7l8.5-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/></svg>`;

/**
 * Attach box under a text area.
 *   const picker = attachPicker(containerEl, { pasteTarget: textareaEl, dropTarget: el, onError })
 *   picker.files → File[] · picker.clear() · picker.setDisabled(bool)
 */
export function attachPicker(container, { pasteTarget = null, dropTarget = null, onError = () => {} } = {}) {
  let files = [];
  const urls = new Map();
  container.classList.add("att-picker");
  container.innerHTML = `
    <div class="att-bar">
      <button type="button" class="btn btn-ghost btn-sm att-add">${CLIP}<span>Attach screenshot</span></button>
      <span class="muted small att-hint">or paste (Ctrl+V) or drop an image here · up to ${MAX_FILES} files, 10 MB each</span>
      <input type="file" class="att-input" accept="${ACCEPT}" multiple hidden>
    </div>
    <div class="att-list"></div>`;
  const input = container.querySelector(".att-input");
  const list = container.querySelector(".att-list");

  function add(newFiles) {
    for (const f of newFiles) {
      if (files.length >= MAX_FILES) { onError(`You can attach up to ${MAX_FILES} files.`); break; }
      if (!OK_TYPE(f)) { onError(`“${f.name}” isn't a screenshot or PDF.`); continue; }
      if (f.size > MAX_BYTES) { onError(`“${f.name}” is larger than 10 MB.`); continue; }
      // Pasted screenshots are all called "image.png": give each its own name
      const named = f.name && f.name !== "image.png" ? f
        : new File([f], `screenshot-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}-${files.length + 1}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type });
      files.push(named);
    }
    paint();
  }

  function paint() {
    urls.forEach(u => URL.revokeObjectURL(u));
    urls.clear();
    list.innerHTML = files.map((f, i) => {
      let thumb = "";
      if (/^image\//.test(f.type)) {
        const u = URL.createObjectURL(f);
        urls.set(i, u);
        thumb = `<img src="${u}" alt="">`;
      }
      return `<span class="att-chip">${thumb}<span class="att-name" title="${esc(f.name)}">${esc(f.name)}</span>
        <span class="muted small">${formatBytes(f.size)}</span>
        <button type="button" class="att-x" data-i="${i}" aria-label="Remove ${esc(f.name)}">&times;</button></span>`;
    }).join("");
  }

  container.querySelector(".att-add").addEventListener("click", () => input.click());
  input.addEventListener("change", () => { add([...input.files]); input.value = ""; });
  list.addEventListener("click", e => {
    const x = e.target.closest(".att-x");
    if (!x || x.disabled) return;
    files.splice(Number(x.dataset.i), 1);
    paint();
  });
  pasteTarget?.addEventListener("paste", e => {
    const pasted = [...(e.clipboardData?.files || [])];
    if (!pasted.length) return; // plain text: normal paste
    e.preventDefault();
    add(pasted);
  });
  const zone = dropTarget || container;
  zone.addEventListener("dragover", e => {
    if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); zone.classList.add("att-drag"); }
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("att-drag"));
  zone.addEventListener("drop", e => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    zone.classList.remove("att-drag");
    add([...e.dataTransfer.files]);
  });

  return {
    get files() { return files; },
    clear() { files = []; paint(); },
    setDisabled(v) { container.querySelectorAll("button").forEach(b => { b.disabled = v; }); }
  };
}

let folderId = null;
/** Upload to the shared drive. onProgress(done, total). Returns [{ id, name, link, size, type }]. */
export async function uploadTicketFiles(files, user, onProgress = () => {}) {
  if (!files.length) return [];
  if (!DRIVE_REQUESTS_FOLDER_ID) throw new AppError("Attachments aren't set up (no Requests folder in the settings). Send the ticket without them.");
  if (!folderId) folderId = (await findOrCreateFolder(FOLDER_NAME, DRIVE_REQUESTS_FOLDER_ID)).id;
  const out = [];
  const stamp = new Date().toISOString().slice(0, 10);
  const who = String(user.email || "").split("@")[0];
  for (const f of files) {
    onProgress(out.length, files.length);
    const up = await uploadFile(f, folderId, `${stamp}_${who}_${f.name}`.slice(0, 200));
    out.push({ id: up.id, name: f.name.slice(0, 150), link: up.link, size: f.size, type: (f.type || "").slice(0, 60) });
  }
  onProgress(out.length, files.length);
  return out;
}

/** Thumbnails (images) and chips (other files), opening the file in Drive. */
export function attachmentsHtml(list) {
  const items = (list || []).filter(a => safeUrl(a.link));
  if (!items.length) return "";
  return `<div class="att-view">${items.map(a => {
    const url = esc(safeUrl(a.link));
    const isImg = /^image\//.test(a.type || "") || /\.(png|jpe?g|gif|webp|heic)$/i.test(a.name || "");
    // Drive thumbnail works for people with access to the shared drive; falls back to a chip if not
    return isImg && a.id
      ? `<a class="att-thumb" href="${url}" target="_blank" rel="noopener noreferrer" title="${esc(a.name)}">
           <img src="https://drive.google.com/thumbnail?id=${encodeURIComponent(a.id)}&sz=w480" alt="${esc(a.name)}" loading="lazy"
             onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'att-thumb-fallback',textContent:'🖼 ' + this.alt}))">
         </a>`
      : `<a class="att-file" href="${url}" target="_blank" rel="noopener noreferrer">${CLIP}<span>${esc(a.name || "File")}</span></a>`;
  }).join("")}</div>`;
}

/** Plain links, for emails. */
export const attachmentsEmailHtml = list => (list || []).filter(a => safeUrl(a.link))
  .map(a => `<a href="${esc(safeUrl(a.link))}">${esc(a.name || "Attachment")}</a>`).join("<br>");
