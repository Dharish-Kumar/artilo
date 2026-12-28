// Request lifecycle: every change is written together with a history entry.
// firestore.rules checks each change (role, status, who is assigned).
import {
  db, collection, doc, getDocs, query, limit, runTransaction, writeBatch, serverTimestamp, deleteField, Timestamp
} from "./firebase.js";
import { MAX_SKUS, MAX_SKUS_PER_UPLOAD, MAX_IMAGES_PER_SKU } from "./config.js";
import { normSku, AppError, plural, FIELD_LABEL, WORK_TYPES } from "./ui.js";

export const PRIORITIES = ["low", "normal", "high", "urgent"];

/* Deleted requests are kept DELETE_AFTER_DAYS days (only an admin can restore them),
   admins are reminded from REMIND_AFTER_DAYS, then the request, SKUs and history are removed
   for good. Drive files are never touched. Same numbers in firestore.rules. */
export const DELETE_AFTER_DAYS = 30;
export const REMIND_AFTER_DAYS = DELETE_AFTER_DAYS - 3;
const DAY = 864e5;
export const deletedAtMs = req => req.archivedAt?.toMillis?.() || 0;
export const removalDate = req => new Date(deletedAtMs(req) + DELETE_AFTER_DAYS * DAY);
export const daysSinceDeleted = req => (Date.now() - deletedAtMs(req)) / DAY;
const now = serverTimestamp;
const historyCol = id => collection(db, "requests", id, "history");
export const skuDocId = code => normSku(code).replace(/\//g, "_").slice(0, 400) || "_";

const entry = (user, event, message, extra = {}) => ({
  event, message, byEmail: user.email, byName: user.name, at: now(), ...extra
});

/* ---------- validation ---------- */
export function cleanFields(f) {
  const name = String(f.name || "").trim();
  const subject = String(f.subject || "").trim();
  const instructions = String(f.instructions || "").trim();
  if (!name) throw new AppError("Enter a request name (SKU code or brand name).");
  if (!subject) throw new AppError("Enter a subject.");
    const workTypes = WORK_TYPES.filter(t => (f.workTypes || []).includes(t));
  if (!workTypes.length) throw new AppError("Choose at least one type of work.");
  if (f.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(f.dueDate)) throw new AppError("Enter a valid due date.");
  return {
    name: name.slice(0, 120),
    nameLower: name.slice(0, 120).toLowerCase(),
    subject: subject.slice(0, 200),
      workTypes,
    instructions: instructions.slice(0, 5000),
    priority: PRIORITIES.includes(f.priority) ? f.priority : "normal",
    dueDate: f.dueDate || null
  };
}

export function cleanSkus(rows) {
  if (!rows?.length) throw new AppError("Add at least one SKU.");
  if (rows.length > MAX_SKUS) throw new AppError(`A request can have at most ${MAX_SKUS} SKUs. Split it into more than one request.`);
  const seen = new Set();
  return rows.map(r => {
    const skuCode = normSku(r.skuCode);
    if (!skuCode) throw new AppError("Every SKU row needs a SKU code.");
    if (seen.has(skuCode)) throw new AppError(`SKU ${skuCode} is listed twice. Remove the duplicate.`);
    seen.add(skuCode);
    const n = Number(r.expectedImages);
    if (!Number.isInteger(n) || n < 1 || n > MAX_IMAGES_PER_SKU) throw new AppError(`Image count for ${skuCode} must be a whole number from 1 to ${MAX_IMAGES_PER_SKU}.`);
    return {
      skuCode,
      expectedImages: n,
      notes: String(r.notes || "").trim().slice(0, 1000),
      referenceLink: String(r.referenceLink || "").trim().slice(0, 500),
      attachments: (r.attachments || []).filter(a => a.link).map(a => ({ id: a.id || "", name: a.name || "", link: a.link, size: Number(a.size) || 0 }))
    };
  });
}

async function commitChunks(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach(op => op(batch));
    await batch.commit();
  }
}

/* ---------- Admin: raise ---------- */
/* ---------- Request files: versions ----------
   Files the requester uploads are kept per version, never mixed:
   <Request folder>/<Request folder>_v1/<SKU>/files, then _v2, _v3… each time they send revised files.
   The request keeps the list (fileVersions); the newest is what the editor works from. */
export function nextFileVersion(req) {
  const list = Array.isArray(req?.fileVersions) ? req.fileVersions : [];
  if (list.length) return Math.max(...list.map(v => Number(v.v) || 0)) + 1;
  return req?.requestFolder ? 2 : 1; // older requests: their first files count as v1
}
export function fileVersionEntry(user, v, folder, { fileCount = 0, skuCodes = [], note = "" } = {}) {
  return {
    v, id: folder.id, name: folder.name, link: folder.link,
    at: Timestamp.now(), by: { email: user.email, name: user.name },
    fileCount, skuCodes: skuCodes.slice(0, 50), note: String(note || "").slice(0, 300)
  };
}

export async function createRequest(user, fields, skuRows, { excel = null, requestFolder = null, fileVersion = null } = {}) {
  const f = cleanFields(fields);
  const skus = cleanSkus(skuRows);
  const imageCount = skus.reduce((s, r) => s + r.expectedImages, 0);
  const ref = doc(collection(db, "requests"));
  const hRef = doc(historyCol(ref.id));

  await commitChunks([
    b => b.set(ref, {
      ...f,
      status: "open", holdReason: "", archived: false,
      skuCount: skus.length, imageCount, skusDelivered: 0, imagesDelivered: 0,
      skuCodes: skus.map(s => s.skuCode),
      excel, requestFolder,
      fileVersions: fileVersion ? [fileVersion] : [], currentVersion: fileVersion ? fileVersion.v : 0,
      createdBy: { email: user.email, name: user.name },
      assignedTo: null, output: null, emailThread: null,
      createdAt: now(), updatedAt: now()
    }),
    ...skus.map(s => b => b.set(doc(db, "requests", ref.id, "skus", skuDocId(s.skuCode)), {
      ...s, deliveredImages: 0, status: "pending", deliveredBy: null, deliveredAt: null, outputFolderId: null
    })),
    b => b.set(hRef, entry(user, "created",
      `Raised the request with ${plural(skus.length, "SKU")} and ${plural(imageCount, "image")}`,
      { details: { skuCount: skus.length, imageCount } }))
  ]);
  return { id: ref.id, historyId: hRef.id };
}

/* ---------- Admin: edit (Open or On hold) ---------- */
export async function updateRequest(user, req, fields, skuRows, { requestFolder, fileVersion = null } = {}) {
  if (req.archived) throw new AppError("Restore the request before editing it.");
  if (!["open", "on_hold"].includes(req.status)) throw new AppError(req.status === "in_progress"
    ? "Someone is working on this request. Put it on hold before editing."
    : "Completed requests can't be edited.");
  const f = cleanFields(fields);
  const next = cleanSkus(skuRows);
  const ref = doc(db, "requests", req.id);

  const before = {}, after = {};
  const same = (a, b) => Array.isArray(a) || Array.isArray(b) ? (a || []).join("|") === (b || []).join("|") : a === b;
  for (const k of ["name", "subject", "workTypes", "instructions", "priority", "dueDate"]) {
    if (!same(f[k] ?? null, req[k] ?? null)) { before[k] = req[k] ?? null; after[k] = f[k] ?? null; }
  }

  const existingSnap = await getDocs(collection(db, "requests", req.id, "skus"));
  const existing = new Map(existingSnap.docs.map(d => [d.data().skuCode, { ref: d.ref, ...d.data() }]));
  const nextCodes = new Set(next.map(s => s.skuCode));
  const ops = [];
  const changes = { added: [], removed: [], changed: [] };

  for (const [code, old] of existing) {
    if (nextCodes.has(code)) continue;
    if (old.status === "delivered") throw new AppError(`SKU ${code} is already delivered and can't be removed.`);
    changes.removed.push(code);
    ops.push(b => b.delete(old.ref));
  }
  for (const s of next) {
    const old = existing.get(s.skuCode);
    if (!old) {
      changes.added.push(s.skuCode);
      ops.push(b => b.set(doc(db, "requests", req.id, "skus", skuDocId(s.skuCode)), {
        ...s, deliveredImages: 0, status: "pending", deliveredBy: null, deliveredAt: null, outputFolderId: null
      }));
    } else if (old.status !== "delivered" && (
      old.expectedImages !== s.expectedImages || (old.notes || "") !== s.notes ||
      (old.referenceLink || "") !== s.referenceLink ||
      JSON.stringify(old.attachments || []) !== JSON.stringify(s.attachments)
    )) {
      changes.changed.push(s.skuCode);
      ops.push(b => b.update(old.ref, {
        expectedImages: s.expectedImages, notes: s.notes, referenceLink: s.referenceLink, attachments: s.attachments
      }));
    }
  }

  const skuSummary = [
    changes.added.length && `${plural(changes.added.length, "SKU")} added`,
    changes.removed.length && `${plural(changes.removed.length, "SKU")} removed`,
    changes.changed.length && `${plural(changes.changed.length, "SKU")} changed`
  ].filter(Boolean).join(", ");
  const changedFields = Object.keys(after);
  if (!changedFields.length && !skuSummary && !requestFolder && !fileVersion) return null;

  // New files → next version, listed after the earlier ones (older requests: their first folder becomes v1)
  let versions = Array.isArray(req.fileVersions) ? [...req.fileVersions] : [];
  if (fileVersion) {
    if (!versions.length && req.requestFolder && fileVersion.v > 1) {
      versions.push({ v: 1, id: req.requestFolder.id || "", name: req.requestFolder.name || "", link: req.requestFolder.link || "",
        at: req.createdAt || Timestamp.now(), by: req.createdBy || null, fileCount: 0, skuCodes: [], note: "First files" });
    }
    versions.push(fileVersion);
  }

  const imageCount = next.reduce((sum, s) => {
    const old = existing.get(s.skuCode);
    return sum + (old?.status === "delivered" ? old.expectedImages : s.expectedImages);
  }, 0);
  ops.push(b => b.update(ref, {
    ...f,
    skuCount: next.length,
    imageCount,
    skuCodes: next.map(s => s.skuCode),
    ...(requestFolder ? { requestFolder } : {}),
    ...(fileVersion ? { fileVersions: versions, currentVersion: fileVersion.v } : {}),
    updatedAt: now()
  }));
  const hRef = doc(historyCol(req.id));
  const parts = [
    fileVersion && `uploaded new files as v${fileVersion.v} (${plural(fileVersion.fileCount, "file")}${fileVersion.skuCodes.length ? ` for ${plural(fileVersion.skuCodes.length, "SKU")}` : ""})`,
    changedFields.length && `changed ${changedFields.map(k => (FIELD_LABEL[k] || k).toLowerCase()).join(", ")}`,
    skuSummary
  ].filter(Boolean);
  const msg = parts.join("; ");
  ops.push(b => b.set(hRef, entry(user, fileVersion ? "revised" : "edited",
    fileVersion ? msg.charAt(0).toUpperCase() + msg.slice(1) : `Edited the request: ${msg || "attachments added"}`,
    { before, after, details: changes, ...(fileVersion ? { folderLink: fileVersion.link, version: fileVersion.v } : {}) })));
  await commitChunks(ops);
  return { historyId: hRef.id };
}

/* ---------- Status changes (transactions: safe when two people click at once) ---------- */
async function transition(id, check, update, historyFn) {
  const ref = doc(db, "requests", id);
  const hRef = doc(historyCol(id));
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new AppError("This request no longer exists. Refresh the page.");
    const req = snap.data();
    check(req);
    tx.update(ref, { ...update(req), updatedAt: now() });
    tx.set(hRef, historyFn(req));
  });
  return { historyId: hRef.id };
}

const assigned = (req, user) => req.assignedTo?.email === user.email;

export const startWork = (user, id) => transition(id,
  req => {
    if (req.archived) throw new AppError("This request was deleted.");
    if (req.status !== "open") throw new AppError(req.assignedTo?.name
      ? `${req.assignedTo.name} has already started this request.` : "Someone has already started this request.");
  },
  () => ({ status: "in_progress", assignedTo: { email: user.email, name: user.name }, startedAt: now() }),
  () => entry(user, "started", "Started work on the request"));

export const holdRequest = (user, id, reason) => transition(id,
  req => {
    if (!reason?.trim()) throw new AppError("Write why the request is on hold.");
    if (req.status !== "in_progress") throw new AppError("Only an In progress request can be put on hold.");
    if (!user.isAdmin && !assigned(req, user) && req.createdBy?.email !== user.email) throw new AppError("Only the assigned editor, the requester or an admin can do this.");
  },
  () => ({ status: "on_hold", holdReason: reason.trim().slice(0, 1000), heldAt: now() }),
  () => entry(user, "on_hold", "Put the request on hold", { comment: reason.trim().slice(0, 1000) }));

export const resumeRequest = (user, id) => transition(id,
  req => {
    if (req.archived) throw new AppError("Restore the request first.");
    if (req.status !== "on_hold") throw new AppError("Only an On hold request can be resumed.");
    if (!user.isAdmin && !assigned(req, user) && req.createdBy?.email !== user.email) throw new AppError("Only the assigned editor, the requester or an admin can do this.");
  },
  () => ({ status: "in_progress", holdReason: "" }),
  () => entry(user, "resumed", "Resumed work on the request"));

export const archiveRequest = (user, id) => transition(id,
  req => {
    if (req.archived) throw new AppError("This request is already deleted.");
    if (req.status === "in_progress") throw new AppError(`${req.assignedTo?.name || "An editor"} has started work on this request, so it can't be deleted now. Put it on hold first, then delete it.`);
  },
  () => ({ archived: true, archivedAt: now(), archivedBy: user.email }),
  () => entry(user, "archived", "Deleted the request. Drive files are kept"));

export const restoreRequest = (user, id) => transition(id,
  req => {
    if (!user.isAdmin) throw new AppError("Only an admin can restore a deleted request. Ask an admin through Help & feedback.");
    if (!req.archived) throw new AppError("This request isn't deleted.");
    if (daysSinceDeleted(req) >= DELETE_AFTER_DAYS) throw new AppError(`This request was deleted more than ${DELETE_AFTER_DAYS} days ago and can't be restored.`);
  },
  () => ({ archived: false, archivedAt: deleteField(), archivedBy: deleteField(), purgeReminderAt: deleteField() }),
  () => entry(user, "restored", "Restored the request"));

/* ---------- Admin: remove a deleted request for good (after DELETE_AFTER_DAYS) ---------- */
export async function purgeRequest(user, req) {
  if (!user.isAdmin) throw new AppError("Only admins can remove requests permanently.");
  if (!req.archived || daysSinceDeleted(req) < DELETE_AFTER_DAYS) {
    throw new AppError(`Requests are removed only ${DELETE_AFTER_DAYS} days after they were deleted.`);
  }
  const reqRef = doc(db, "requests", req.id);
  // Children first, the request last: if something fails, running it again finishes the job.
  for (const sub of ["skus", "history"]) {
    for (let round = 0; ; round++) {
      if (round > 60) throw new AppError("This request has too much data to remove at once. It will be retried later.");
      const snap = await getDocs(query(collection(reqRef, sub), limit(400)));
      if (snap.empty) break;
      const batch = writeBatch(db);
      snap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
  }
  const batch = writeBatch(db);
  batch.delete(reqRef);
  batch.set(doc(collection(db, "purgeLog")), {
    requestId: req.id, name: req.name || "", skuCount: req.skuCount || 0, imageCount: req.imageCount || 0,
    createdByEmail: req.createdBy?.email || "", deletedAt: req.archivedAt || null, deletedBy: req.archivedBy || "",
    byEmail: user.email, byName: user.name, at: now(), automatic: true
  });
  await batch.commit();
}

/** Remember that admins were emailed about the coming removal (so it's sent once). */
export async function markReminded(ids) {
  for (let i = 0; i < ids.length; i += 400) {
    const batch = writeBatch(db);
    ids.slice(i, i + 400).forEach(id => batch.update(doc(db, "requests", id), { purgeReminderAt: now() }));
    await batch.commit();
  }
}

/* ---------- Editor: record an upload (all SKUs → Completed, some → On hold) ---------- */
// Firestore allows 20 rule checks per save; each SKU uses one (see firestore.rules), plus the request and history.
export const SKUS_PER_UPLOAD = Math.min(Number(MAX_SKUS_PER_UPLOAD) || 18, 18);

export async function recordUpload(user, id, { folder, delivered, comment }) {
  if (!delivered.length) throw new AppError("Nothing was uploaded.");
  if (delivered.length > SKUS_PER_UPLOAD) throw new AppError(`Upload at most ${SKUS_PER_UPLOAD} SKUs at a time.`);
  const ref = doc(db, "requests", id);
  const hRef = doc(historyCol(id));
  const note = String(comment || "").trim().slice(0, 2000);

  const result = await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const req = snap.data();
    if (!req) throw new AppError("This request no longer exists. Refresh the page.");
    if (req.archived) throw new AppError("This request was deleted.");
    const skuRefs = delivered.map(d => doc(db, "requests", id, "skus", skuDocId(d.skuCode)));
    const skuSnaps = await Promise.all(skuRefs.map(r => tx.get(r)));

    // Retry after a save that actually went through (e.g. the connection dropped before the reply came back)
    const alreadySaved = req.status !== "in_progress" && req.output?.folderId === folder.id &&
      skuSnaps.every(s => s.exists() && s.data().status === "delivered" && s.data().deliveredBy?.email === user.email);
    if (alreadySaved) return { status: req.status, remaining: Math.max(0, req.skuCount - (req.skusDelivered || 0)), alreadySaved: true };

    if (req.status !== "in_progress") throw new AppError("Resume the request before uploading.");
    if (!assigned(req, user)) throw new AppError(req.assignedTo?.name
      ? `This request is now assigned to ${req.assignedTo.name}, so only they can upload. Your files are in Drive.`
      : "Only the assigned editor can upload.");
    skuSnaps.forEach((s, i) => {
      if (!s.exists()) throw new AppError(`SKU ${delivered[i].skuCode} isn't part of this request.`);
      if (s.data().status === "delivered") throw new AppError(`SKU ${delivered[i].skuCode} is already delivered.`);
    });

    const files = delivered.reduce((s, d) => s + d.files, 0);
    const bytes = delivered.reduce((s, d) => s + d.bytes, 0);
    const skusDelivered = (req.skusDelivered || 0) + delivered.length;
    const imagesDelivered = (req.imagesDelivered || 0) + files;
    const remaining = req.skuCount - skusDelivered;
    const done = remaining <= 0;
    if (!done && !note) throw new AppError("Some SKUs are still pending. Add a comment explaining the hold.");
    const mismatches = delivered
      .map((d, i) => ({ code: d.skuCode, got: d.files, expected: skuSnaps[i].data().expectedImages }))
      .filter(m => m.got !== m.expected)
      .map(m => `${m.code}: ${m.got} of ${m.expected}`);

    skuRefs.forEach((r, i) => tx.update(r, {
      status: "delivered",
      deliveredImages: delivered[i].files,
      deliveredBy: { email: user.email, name: user.name },
      deliveredAt: now(),
      outputFolderId: delivered[i].folderId
    }));

    tx.update(ref, {
      status: done ? "completed" : "on_hold",
      holdReason: done ? "" : note,
      skusDelivered,
      imagesDelivered,
      output: {
        folderId: folder.id,
        folderName: folder.name,
        folderLink: folder.link,
        fileCount: (req.output?.fileCount || 0) + files,
        totalBytes: (req.output?.totalBytes || 0) + bytes,
        uploads: (req.output?.uploads || 0) + 1,
        lastUploadAt: now(),
        lastUploadBy: { email: user.email, name: user.name }
      },
      updatedAt: now(),
      ...(done ? { completedAt: now() } : { heldAt: now() })
    });

    const progress = `${skusDelivered} of ${req.skuCount} SKUs, ${imagesDelivered} of ${req.imageCount} images`;
    tx.set(hRef, entry(user, done ? "completed" : "partial_delivery",
      done
        ? `Uploaded the last ${plural(delivered.length, "SKU")} (${plural(files, "image")}). The request is Completed: ${progress}`
        : `Uploaded ${plural(delivered.length, "SKU")} (${plural(files, "image")}) and put the request on hold: ${progress}`,
      { comment: note, folderLink: folder.link, details: { skus: delivered.map(d => d.skuCode), files, bytes, remaining, mismatches } }));
    return { status: done ? "completed" : "on_hold", remaining };
  });
  return { ...result, historyId: result.alreadySaved ? null : hRef.id };
}