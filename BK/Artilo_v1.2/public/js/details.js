// Request details: all fields + the SKU list with attachments and delivery status.
import { db, collection, getDocs, query, orderBy } from "./firebase.js";
import { modal, esc, badge, formatDate, formatDay, isOverdue, safeUrl, plural, priorityLabel, reportError } from "./ui.js";
import { getUser } from "./auth.js";

// What this person can do with the request right now (same rules as the requests table)
function actionsFor(req, user) {
  if (!user || req.archived) return [];
  const mine = req.assignedTo?.email === user.email;
  const owns = req.createdBy?.email === user.email;
  const manage = user.isAdmin || (user.role === "contributor" && owns);
  const pause = user.isAdmin || mine || owns;
  const a = [];
  if (req.status === "open") {
    if (user.canWork) a.push(["start", "Start work", true]);
    if (manage) a.push(["edit", "Edit request", false]);
  } else if (req.status === "in_progress") {
    if (user.canWork && mine) a.push(["upload", "Upload", true]);
    if (pause) a.push(["hold", "Put on hold", false]);
  } else if (req.status === "on_hold") {
    // Fix first (edit: instructions, SKUs, files), then resume
    if (manage) a.push(["edit", "Edit request to fix", !mine]);
    if (pause) a.push(["resume", "Resume work", mine]);
  }
  return a;
}

export async function openDetails(req, act) {
  const link = (href, label, cls = "") => {
    const url = safeUrl(href);
    return url ? `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(label)}">${esc(label)}</a>` : "";
  };
  const overdue = isOverdue(req.dueDate, req.status);
  const actions = actionsFor(req, getUser());
  const m = modal({
    title: req.name,
    subtitle: esc(req.subject),
    size: "lg",
    body: `
      ${holdBox(req, getUser())}
      <dl class="detail-grid">
        <dt>Status</dt><dd>${badge(req.status)}${req.archived ? ` <span class="muted small">· Deleted</span>` : ""}</dd>
        <dt>Progress</dt><dd>${req.skusDelivered || 0} of ${plural(req.skuCount, "SKU")} · ${req.imagesDelivered || 0} of ${plural(req.imageCount, "image")}</dd>
        <dt>Priority</dt><dd class="prio prio-${esc(req.priority || "normal")}">${esc(priorityLabel(req.priority))}</dd>
        <dt>Due date</dt><dd class="${overdue ? "overdue" : ""}">${formatDay(req.dueDate)}${overdue ? " · Overdue" : ""}</dd>
        <dt>Raised by</dt><dd>${esc(req.createdBy?.name)} <span class="muted">(${esc(req.createdBy?.email)})</span> · ${formatDate(req.createdAt)}</dd>
        <dt>Editor</dt><dd>${req.assignedTo ? `${esc(req.assignedTo.name)} <span class="muted">(${esc(req.assignedTo.email)})</span>` : "—"}</dd>
        <dt>Files</dt><dd class="link-list">
          ${req.excel ? link(req.excel.link, req.excel.name === "Google Sheet" ? "Google Sheet" : "Excel sheet") : ""}
          ${req.requestFolder ? link(req.requestFolder.link, "Request files") : ""}
          ${req.output ? link(req.output.folderLink, "Output folder") : ""}
          ${req.output ? `<button type="button" class="link-btn d-files">View output files</button>` : ""}
          ${!req.excel && !req.requestFolder && !req.output ? "—" : ""}
        </dd>
        <dt>Type of work</dt><dd>${req.workTypes?.length ? req.workTypes.map(t => `<span class="wt-tag">${esc(t)}</span>`).join(" ") : "—"}</dd>
        <dt>Instructions</dt><dd class="pre">${esc(req.instructions)}</dd>
      </dl>
      <h3 class="section-title">SKUs</h3>
      <div class="d-skus"><div class="spinner"></div></div>`,
    footer: `<button type="button" class="btn btn-ghost d-history">View history</button>
             <span class="d-actions">${actions.map(([key, label, primary]) =>
               `<button type="button" class="btn ${primary ? "btn-primary" : "btn-outline"}" data-d-act="${key}">${esc(label)}</button>`).join("")}</span>
             <button type="button" class="btn ${actions.length ? "btn-ghost" : "btn-primary"}" data-close>Close</button>`
  });
  m.$(".d-history").addEventListener("click", () => { m.close(); act("history", req); });
  m.el.addEventListener("click", e => {
    const b = e.target.closest("[data-d-act]");
    if (!b) return;
    m.close();
    act(b.dataset.dAct, req);
  });
  m.$(".d-files")?.addEventListener("click", () => { m.close(); act("files", req); });

  try {
    const snap = await getDocs(query(collection(db, "requests", req.id, "skus"), orderBy("skuCode")));
    const skus = snap.docs.map(d => d.data());
    if (!skus.length) { m.$(".d-skus").innerHTML = `<p class="muted">No SKUs.</p>`; return; }
    m.$(".d-skus").innerHTML = `
      <div class="table-wrap bordered"><table class="table compact">
        <thead><tr><th>SKU code</th><th>Expected</th><th>Delivered</th><th>Status</th><th>Attachments</th><th>Notes</th></tr></thead>
        <tbody>${skus.map(s => {
          const atts = (s.attachments || []).filter(a => safeUrl(a.link));
          return `
          <tr>
            <td class="mono">${esc(s.skuCode)}</td>
            <td>${s.expectedImages}</td>
            <td>${s.deliveredImages || 0}</td>
            <td>${s.status === "delivered" ? `<span class="badge badge-completed">Delivered</span>` : `<span class="badge badge-open">Pending</span>`}</td>
            <td class="nowrap">
              ${atts.slice(0, 3).map(a => link(a.link, a.name || "File", "att-link")).join("")}
              ${atts.length > 3 ? `<span class="muted small"> +${atts.length - 3} more</span>` : ""}
              ${link(s.referenceLink, "Reference", "att-link")}
              ${!atts.length && !safeUrl(s.referenceLink) ? `<span class="muted">—</span>` : ""}
            </td>
            <td><div class="clip" title="${esc(s.notes)}">${esc(s.notes || "—")}</div></td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>`;
  } catch (err) {
    m.$(".d-skus").innerHTML = `<div class="alert alert-error">The SKU list couldn't be loaded. ${esc(reportError(err, "details"))}</div>`;
  }
}

// On hold: show why, first, and what to do about it
function holdBox(req, user) {
  if (req.status !== "on_hold" || req.archived) return "";
  const mine = req.assignedTo?.email === user?.email;
  const owns = req.createdBy?.email === user?.email;
  const manage = user?.isAdmin || (user?.role === "contributor" && owns);
  const next = manage
    ? "Fix what's needed with <b>Edit request to fix</b> (instructions, SKUs, reference files), then click <b>Resume work</b>."
    : mine ? "When the problem is sorted out, click <b>Resume work</b> and upload the rest."
      : "The requester or an admin can fix it and resume the request.";
  return `<div class="alert alert-warn hold-box">
      <strong>On hold${req.heldAt ? ` since ${esc(formatDate(req.heldAt))}` : ""}</strong>
      ${req.holdReason ? `<div class="pre hold-reason">${esc(req.holdReason)}</div>` : ""}
      <div class="small">${next}</div>
    </div>`;
}