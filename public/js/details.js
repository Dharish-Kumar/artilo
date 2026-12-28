// Request details: everything about one request in one place, with the actions the person can take.
import { db, collection, getDocs, query, orderBy } from "./firebase.js";
import {
  modal, esc, badge, formatDate, formatDay, isOverdue, safeUrl, plural, priorityLabel, reportError,
  avatarHtml, ICONS, loaderHtml
} from "./ui.js";
import { getUser } from "./auth.js";

// What this person can do with the request right now (same rules as the requests list)
function actionsFor(req, user) {
  if (!user || req.archived) return [];
  const mine = req.assignedTo?.email === user.email;
  const owns = req.createdBy?.email === user.email;
  const manage = user.isAdmin || (user.role === "contributor" && owns);
  const pause = user.isAdmin || mine || owns;
  const a = [];
  if (req.status === "open") {
    if (manage) a.push(["edit", "Edit request", false]);
    if (user.canWork) a.push(["start", "Start work", true]);
  } else if (req.status === "in_progress") {
    if (pause) a.push(["hold", "Put on hold", false]);
    if (user.canWork && mine) a.push(["upload", "Upload", true]);
  } else if (req.status === "on_hold") {
    // Fix first (instructions, SKUs, new files as the next version), then resume
    if (manage) a.push(["edit", "Fix request & upload new files", !mine]);
    if (pause) a.push(["resume", "Resume work", mine]);
  }
  return a;
}

const link = (href, label, svg, extra = "", cls = "") => {
  const url = safeUrl(href);
  return url ? `<a class="d-file ${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${svg}<span class="grow">${esc(label)}</span>${extra}${ICONS.ext}</a>` : "";
};

function filesHtml(req) {
  const versions = Array.isArray(req.fileVersions) ? [...req.fileVersions].reverse() : [];
  const out = [];
  if (req.excel) out.push(link(req.excel.link, req.excel.name === "Google Sheet" ? "Google Sheet" : `Sheet · ${req.excel.name || "Excel"}`, ICONS.sheet));
  if (versions.length) {
    versions.forEach((v, i) => out.push(link(v.link,
      `${i === 0 ? "Request files (latest)" : "Earlier files"}${v.at ? ` · ${formatDate(v.at)}` : ""}`,
      ICONS.folderSm, `<span class="ver-tag">v${esc(v.v)}</span>`, i === 0 ? "" : "old")));
  } else if (req.requestFolder) {
    out.push(link(req.requestFolder.link, "Request files", ICONS.folderSm));
  }
  if (req.output) {
    out.push(`<button type="button" class="d-file js-output">${ICONS.output}<span class="grow">Edited images · ${plural(req.output.fileCount, "file")}</span>${ICONS.eye}</button>`);
  }
  return out.join("") || `<span class="muted">No files yet</span>`;
}

export async function openDetails(req, act) {
  const user = getUser();
  const overdue = isOverdue(req.dueDate, req.status);
  const actions = actionsFor(req, user);
  const total = Number(req.skuCount) || 0;
  const done = Number(req.skusDelivered) || 0;
  const pct = total ? Math.round(done / total * 100) : 0;
  const person = (p, role) => p?.email
    ? `<div class="d-person">${avatarHtml(p.name, p.email)}<div class="min0"><div class="strong ellipsis">${esc(p.name)}</div><div class="muted ellipsis">${esc(role)} · ${esc(p.email)}</div></div></div>`
    : `<div class="d-person"><span class="avatar" aria-hidden="true">–</span><div class="muted">${esc(role)}: not started yet</div></div>`;
  const instr = String(req.instructions || "").trim();

  const m = modal({
    title: req.name,
    subtitle: esc(req.subject),
    size: "lg",
    body: `
      <div class="d-head">
        ${badge(req.status)}
        ${req.priority && !["normal", "medium"].includes(req.priority) ? `<span class="prio-pill prio-${esc(req.priority)}">${esc(priorityLabel(req.priority))}</span>` : ""}
        ${req.archived ? `<span class="badge badge-open">Deleted</span>` : ""}
        ${(req.fileVersions?.length || 0) > 1 ? `<span class="muted small">Files revised · now v${esc(req.fileVersions[req.fileVersions.length - 1].v)}</span>` : ""}
      </div>
      ${holdBox(req, user)}
      <div class="d-stats">
        <div class="d-stat"><span class="k">Delivered</span><span class="v">${done} / ${total} SKUs</span><div class="mini-progress"><span style="width:${req.status === "completed" ? 100 : pct}%"></span></div></div>
        <div class="d-stat"><span class="k">Images</span><span class="v">${req.imagesDelivered || 0} / ${Number(req.imageCount) || 0}</span></div>
        <div class="d-stat"><span class="k">Due</span><span class="v ${overdue ? "overdue" : ""}">${formatDay(req.dueDate)}${overdue ? " · Overdue" : ""}</span></div>
        <div class="d-stat"><span class="k">Raised</span><span class="v" title="${esc(formatDate(req.createdAt))}">${formatDate(req.createdAt).replace(/,.*$/, "")}</span></div>
      </div>
      <div class="d-cols">
        <div>
          <div class="d-block">
            <p class="d-label">Type of work</p>
            <div class="wt-cell">${req.workTypes?.length ? req.workTypes.map(t => `<span class="wt-tag">${esc(t)}</span>`).join("") : `<span class="muted">Not set</span>`}</div>
          </div>
          <div class="d-block">
            <p class="d-label">Instructions</p>
            ${instr ? `<div class="d-instr">${esc(instr)}</div>` : `<p class="muted small" style="margin:0">No instructions were added.</p>`}
          </div>
        </div>
        <div>
          <div class="d-block">
            <p class="d-label">People</p>
            <div class="d-people">${person(req.createdBy, "Requested by")}${person(req.assignedTo, "Editor")}</div>
          </div>
          <div class="d-block">
            <p class="d-label">Files</p>
            <div class="d-files">${filesHtml(req)}</div>
          </div>
        </div>
      </div>
      <p class="d-label">SKUs</p>
      <div class="d-skus">${loaderHtml("brush")}</div>`,
    footer: `<button type="button" class="btn btn-ghost btn-sm d-report" title="Raise a support ticket about this request">Report a problem</button>
             <button type="button" class="btn btn-ghost d-history">History</button>
             <span class="d-actions">${actions.map(([key, label, primary]) =>
               `<button type="button" class="btn ${primary ? "btn-primary" : "btn-outline"}" data-d-act="${key}">${esc(label)}</button>`).join("")}</span>
             ${actions.length ? "" : `<button type="button" class="btn btn-primary" data-close>Close</button>`}`
  });
  m.$(".d-history").addEventListener("click", () => { m.close(); act("history", req); });
  m.$(".d-report").addEventListener("click", () => { m.close(); act("report", req); });
  m.el.addEventListener("click", e => {
    const b = e.target.closest("[data-d-act]");
    if (!b) return;
    m.close();
    act(b.dataset.dAct, req);
  });
  m.$(".js-output")?.addEventListener("click", () => { m.close(); act("files", req); });

  try {
    const snap = await getDocs(query(collection(db, "requests", req.id, "skus"), orderBy("skuCode")));
    const skus = snap.docs.map(d => d.data());
    if (!skus.length) { m.$(".d-skus").innerHTML = `<p class="muted">No SKUs.</p>`; return; }
    const a = (href, label) => { const u = safeUrl(href); return u ? `<a class="att-link" href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(label)}">${esc(label)}</a>` : ""; };
    m.$(".d-skus").innerHTML = `
      <div class="table-wrap bordered"><table class="table compact">
        <thead><tr><th>SKU code</th><th>Images</th><th>Status</th><th>Files</th><th>Notes</th></tr></thead>
        <tbody>${skus.map(s => {
          const atts = (s.attachments || []).filter(x => safeUrl(x.link));
          return `
          <tr>
            <td class="mono">${esc(s.skuCode)}</td>
            <td class="nowrap">${s.deliveredImages || 0} / ${s.expectedImages}</td>
            <td>${s.status === "delivered" ? badge("completed").replace("Completed", "Delivered") : badge("open").replace("Open", "Pending")}</td>
            <td class="nowrap">
              ${atts.slice(0, 2).map(x => a(x.link, x.name || "File")).join("")}
              ${atts.length > 2 ? `<span class="muted small"> +${atts.length - 2}</span>` : ""}
              ${a(s.referenceLink, "Folder")}
              ${!atts.length && !safeUrl(s.referenceLink) ? `<span class="muted">—</span>` : ""}
            </td>
            <td>${s.notes ? `<span class="clip" data-pop="${esc(s.notes)}" data-pop-title="Notes">${esc(s.notes)}</span>` : `<span class="muted">—</span>`}</td>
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
    ? "Click <b>Fix request &amp; upload new files</b>: change the instructions or SKUs, or upload better images (saved as the next version, e.g. v2). Then click <b>Resume work</b>."
    : mine ? "When the requester has fixed it, click <b>Resume work</b> and upload the rest. New files from the requester appear under Files as the latest version."
      : "The requester or an admin can fix it and resume the request.";
  return `<div class="alert alert-warn hold-box">
      <strong>On hold${req.heldAt ? ` since ${esc(formatDate(req.heldAt))}` : ""}</strong>
      ${req.holdReason ? `<div class="pre hold-reason">${esc(req.holdReason)}</div>` : ""}
      <div class="small">${next}</div>
    </div>`;
}
