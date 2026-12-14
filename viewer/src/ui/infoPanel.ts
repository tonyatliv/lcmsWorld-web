import type { LcmsFile } from "../format/open.ts";
import { intensityStorageText } from "../format/meta.ts";
import type { PickResult } from "../pick/nearest.ts";
import { fmtIntensity, fmtMz, fmtRtMin, fmtRtSec } from "./format.ts";
import { stretchScale } from "../coords.ts";

/**
 * F3: the right-hand information panel (C++ gui_lcms.cpp:805-880 right panel,
 * Input2.cpp:781-812 cursor read-out). Values come straight from the decoded
 * Float64/Float32 tables and the pick result — nothing is re-derived from
 * screen positions.
 */

export interface InfoPanelCtx {
  getFile(): LcmsFile | null;
  getLabel(): string;
  getPick(): PickResult | null;
  getView(): { sx: number; sz: number; sy: number; detail: number; mode: number };
  getDiagnostics(): string;
  getAnnotations(): { count: number; format: string } | null;
  /** MS2 view 1.1: the selected-spectrum block; null = no MS2 selection */
  getMs2(): { heading: string; fields: [string, string][] } | null;
  /** the close button was pressed */
  onClose(): void;
}

const TRANSFORM_NAMES = ["Linear", "Square root", "Log"];

/** the Cursor section's fixed row count (see refresh) */
const CURSOR_ROWS = 5;

/** `single`: one line, cut with an ellipsis; the full text is the tooltip */
function line(parent: HTMLElement, key: string, value: string, single = false): void {
  const row = document.createElement("div");
  row.className = "ip-row";
  const k = document.createElement("span");
  k.className = "ip-key";
  k.textContent = key;
  const v = document.createElement("span");
  v.className = "ip-val";
  v.textContent = value;
  if (single) {
    row.classList.add("ip-single");
    if (value.trim()) v.title = value;
  }
  row.append(k, v);
  parent.append(row);
}

export function buildInfoPanel(root: HTMLElement, ctx: InfoPanelCtx): () => void {
  root.textContent = "";

  const closeBtn = document.createElement("button");
  closeBtn.id = "ip-close";
  closeBtn.type = "button";
  closeBtn.textContent = "\u00d7";
  closeBtn.title = "Close (View > Show > Information panel brings it back)";
  closeBtn.setAttribute("aria-label", "Close information panel");
  closeBtn.addEventListener("click", () => ctx.onClose());
  root.append(closeBtn);

  const sections: Record<string, HTMLElement> = {};
  const makeSection = (title: string, id: string, collapsible = false): HTMLElement => {
    const host = document.createElement("div");
    host.id = id;
    let outer: HTMLElement;
    if (collapsible) {
      const det = document.createElement("details");
      det.className = "ip-sec";
      const sum = document.createElement("summary");
      sum.textContent = title;
      det.append(sum);
      det.append(host);
      outer = det;
    } else {
      const sec = document.createElement("div");
      sec.className = "ip-sec";
      const h = document.createElement("h3");
      h.textContent = title;
      sec.append(h);
      sec.append(host);
      outer = sec;
    }
    root.append(outer);
    return host;
  };

  sections.file = makeSection("File", "ip-file");
  sections.cursor = makeSection("Cursor", "ip-cursor");
  sections.ms2 = makeSection("MS2", "ip-ms2");
  sections.view = makeSection("View", "ip-view");
  sections.diag = makeSection("Diagnostics", "ip-diag-body", true);
  const diagPre = document.createElement("pre");
  diagPre.className = "ip-diag";
  sections.diag.append(diagPre);

  return function refresh(): void {
    const f = ctx.getFile();
    sections.file.textContent = "";
    if (f) {
      line(sections.file, "name", ctx.getLabel());
      line(sections.file, "spectrum mode", f.meta.spectrum_mode);
      line(sections.file, "scans", String(f.meta.scan_count));
      line(sections.file, "points", String(f.meta.point_count));
      line(sections.file, "m/z", `${fmtMz(f.meta.mz_min)} – ${fmtMz(f.meta.mz_max)}`);
      line(sections.file, "time", `${fmtRtMin(f.meta.rt_min)} – ${fmtRtMin(f.meta.rt_max)} min`);
      line(sections.file, "intensity", intensityStorageText(f.meta.storage));
      const ann = ctx.getAnnotations();
      line(sections.file, "annotations", ann ? `${ann.count} (${ann.format})` : "—");
    } else {
      line(sections.file, "name", "—");
    }

    // Always five single-line rows, so the panel below never jumps as the
    // pointer moves (user: the cursor view keeps a fixed size). Rows that do
    // not apply are blank rather than labelled (a grid pick must not show an
    // "intensity" label: it has no real intensity).
    sections.cursor.textContent = "";
    const p = ctx.getPick();
    const rows: [string, string][] = [];
    if (!p) {
      rows.push(["m/z", "—"]);
    } else if (p.exact) {
      rows.push(["m/z", fmtMz(p.mz)]);
      rows.push(["time", `${fmtRtMin(p.rt)} min (${fmtRtSec(p.rt)} s)`]);
      rows.push(["intensity", fmtIntensity(p.intensity)]);
      rows.push(["scan", `${p.scanId} (spectrum_index ${p.spectrumIndex})`]);
      rows.push(["", "exact"]);
    } else {
      rows.push(["m/z", fmtMz(p.mz)]);
      rows.push(["time", `${fmtRtMin(p.rt)} min`]);
      rows.push(["", ""], ["", ""]);
      rows.push(["", "approximate (zoom in)"]);
    }
    while (rows.length < CURSOR_ROWS) rows.push(["", ""]);
    for (const [k, v] of rows) line(sections.cursor, k || "\u00a0", v || "\u00a0", true);

    sections.ms2.textContent = "";
    const ms2 = ctx.getMs2();
    const ms2Outer = sections.ms2.parentElement ?? sections.ms2;
    ms2Outer.hidden = ms2 === null;
    if (ms2) {
      const h = document.createElement("div");
      h.className = "ip-val";
      h.textContent = ms2.heading;
      sections.ms2.append(h);
      for (const [k, v] of ms2.fields) line(sections.ms2, k, v);
    }

    sections.view.textContent = "";
    const v = ctx.getView();
    line(sections.view, "m/z stretch", `x${stretchScale(v.sx).toFixed(2)}`);
    line(sections.view, "time stretch", `x${stretchScale(v.sz).toFixed(2)}`);
    line(sections.view, "intensity stretch", `x${stretchScale(v.sy).toFixed(2)}`);
    line(sections.view, "detail", String(v.detail));
    line(sections.view, "transform", TRANSFORM_NAMES[v.mode] ?? String(v.mode));

    diagPre.textContent = ctx.getDiagnostics();
  };
}
