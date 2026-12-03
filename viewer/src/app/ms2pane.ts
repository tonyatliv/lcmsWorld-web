// The MS2 spectrum pane, app side (PLAN_MS2_VIEW; PLAN_ORGANIZE O3d): the pane's state,
// selecting spectra (click, box, step, annotation), merging neighbours, the information
// panel line, and the per-frame MS2 overlays on the 3D view (selection boxes, precursor
// markers, DIA window edges). The pane widget is ui/spectrumPane.ts; the maths is in ms2/.
// All MS2 state is private to this module.

import { fragTolSetting, saveSettings, settings, subscribe } from "../ui/settings.ts";
import { attachSpectrumPane, type PaneFragRow, type PaneHandle, type PaneIonLabel, type PaneMode, type PaneStripIon, type MergeInfo } from "../ui/spectrumPane.ts";
import { resolveTolerance } from "../annotations/fragments.ts";
import { MassMatcher } from "../annotations/matchSpectra.ts";
import type { Annotation } from "../annotations/parse.ts";
import { AMBIGUOUS_TEXT, borrowedFragments, buildFragmentLabels, findIdentification, selectionIdentification } from "../ms2/fragLabels.ts";
import { fragListFor, type FragListEntry, windowContains } from "../ms2/fragList.ts";
import { MS2_FLAG_PEAKS } from "../format/ms2.ts";
import { boxSelect, clickableSpectrum, MERGE_MAX, mergeNeighbours, nearestSpectrum, reachFor, stepSpectrum } from "../ms2/select.ts";
import { commonMzRange, mergeSpectra } from "../ms2/average.ts";
import type { PaneSpectrum } from "../ui/spectrumPane.ts";
import { HIGHLIGHT } from "../ui/theme.ts";
import { visibleRegion } from "../ui/axes.ts";
import { uncrowded, visibleMs2Count, type GroundProjection, buildPrecursorTree, type PrecursorTree, thinToTarget } from "../ms2/dots.ts";
import type { Ms2Data } from "../format/open.ts";
import { parseHex } from "../ui/theme.ts";
import { mzToWorld, rtToWorld, worldToMz, worldToRt, type WorldTransform } from "../coords.ts";
import { fmtMz, fmtRtMin } from "../ui/format.ts";
import { type LcmsFile } from "../format/open.ts";
import type { Meta } from "../format/meta.ts";
import { GridLinesRenderer } from "../render/gridlines.ts";
import { projectData } from "./pick.ts";
import { embed, requestRender, showBanner, state, viewMeta } from "./state.ts";
import { clearRecentPicks, noteRecentPick, recentPickLabels } from "./recents.ts";

function infoPanelSuppressed(): boolean {
  // portrait screens: while the spectrum pane is open the info panel hides,
  // so the pane gets the room (user, 2026-11-19); restored when it closes
  const paneOn = document.querySelector<HTMLElement>("#ms2pane")?.classList.contains("on") ?? false;
  return paneOn && window.matchMedia("(orientation: portrait)").matches;
}

export function applyPanelVisibility(): void {
  const infoEl = document.querySelector<HTMLElement>("#infopanel");
  if (infoEl) infoEl.hidden = !settings().showInfoPanel || infoPanelSuppressed();
}

// ---- MS2 spectrum pane (PLAN_MS2_VIEW 1.1 / 1.7) ----
let paneHandle: PaneHandle | null = null;
let ms2Data: Ms2Data | null = null;
let lastT: WorldTransform | null = null;
let lastVp: Float32Array | null = null;
let ms2SelEpoch = 0;
let lastMs2DotCount = 0;
let lastMs2ThinMs = 0;
let lastMs2TreeMs = 0;
let ms2ThinRows: number[] = [];
let ms2ThinIndex: unknown = null;
let ms2Tree: PrecursorTree | null = null;
let ms2TreeIndex: unknown = null;
/** precursor markers: hidden while the view moves, back after it is still this long */
const MS2_DOT_SETTLE_MS = 150;
/** fade in / out time */
const MS2_DOT_FADE_MS = 200;
let ms2DotAlpha = 0;
/** markers shown (not crowded: uncrowded), decided with the thinning when the view settles */
let ms2Shown = false;
let ms2FadeT = 0;
let ms2Moved = true;
let ms2LastMoveAt = 0;
let ms2LastShift = 0;
let ms2PrevPr: GroundProjection | null = null;
let ms2PrevW = 0;
let ms2PrevH = 0;

/** Ground (m/z, RT) under CSS pixel (X, Y), or null when that pixel does not see the ground. */
function unprojectGround(p: GroundProjection, X: number, Y: number): [number, number] | null {
  // X*W = xm*m + xr*r + x0 and Y*W = ym*m + yr*r + y0, W = wm*m + wr*r + w0
  const a = p.xm - X * p.wm, b = p.xr - X * p.wr, e = X * p.w0 - p.x0;
  const c = p.ym - Y * p.wm, d = p.yr - Y * p.wr, f = Y * p.w0 - p.y0;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-30) return null;
  const mz = (e * d - b * f) / det;
  const rt = (a * f - e * c) / det;
  if (!(p.wm * mz + p.wr * rt + p.w0 > 0)) return null;
  return [mz, rt];
}

/** Largest on-screen movement (CSS px) of the reference ground points between two projections. */
function viewShiftPx(a: GroundProjection, b: GroundProjection, pts: [number, number][]): number {
  let worst = 0;
  for (const [mz, rt] of pts) {
    const wa = a.wm * mz + a.wr * rt + a.w0;
    const wb = b.wm * mz + b.wr * rt + b.w0;
    if (!(wa > 0) || !(wb > 0)) continue; // behind the camera: not a usable reference
    const dx = (a.xm * mz + a.xr * rt + a.x0) / wa - (b.xm * mz + b.xr * rt + b.x0) / wb;
    const dy = (a.ym * mz + a.yr * rt + a.y0) / wa - (b.ym * mz + b.yr * rt + b.y0) / wb;
    worst = Math.max(worst, Math.hypot(dx, dy));
  }
  return worst;
}
let ms2SettleTimer: ReturnType<typeof setTimeout> | null = null;

/** The y = 0 ground plane's (m/z, RT) -> CSS pixel projection as linear forms
 * (see GroundProjection), from the frame's view-projection matrix. */
function groundProjection(vp: Float32Array, t: WorldTransform, target: { mz: number; rt: number }, cw: number, ch: number): GroundProjection {
  const kx = t.kx * t.sx;
  const kz = t.kz * t.sz;
  // clip = M * (x, 0, z, 1) with x = kx*(mz - tmz), z = kz*(rt - trt)
  const lin = (a: number, c: number, d: number): [number, number, number] => [
    a * kx,
    c * kz,
    d - a * kx * target.mz - c * kz * target.rt,
  ];
  const [cxm, cxr, cx0] = lin(vp[0], vp[8], vp[12]);
  const [cym, cyr, cy0] = lin(vp[1], vp[9], vp[13]);
  const [wm, wr, w0] = lin(vp[3], vp[11], vp[15]);
  // X = (cx/w * 0.5 + 0.5) * cw ; Y = (0.5 - cy/w * 0.5) * ch
  return {
    xm: 0.5 * cw * (cxm + wm), xr: 0.5 * cw * (cxr + wr), x0: 0.5 * cw * (cx0 + w0),
    ym: 0.5 * ch * (wm - cym), yr: 0.5 * ch * (wr - cyr), y0: 0.5 * ch * (w0 - cy0),
    wm, wr, w0,
  };
}
let ms2SelNote = "";
const ms2IdBySpecIdx = new Map<number, string>();

// ---- fragment labels (PLAN_FRAGMENTS 3.6-3.9) ----
/** rule c's index over the loaded identifications; rebuilt when the set changes */
let fragMatcher: MassMatcher | null = null;
let fragMatcherSet: unknown = null;

function fragmentView(row: number, spec: PaneSpectrum): { ions: PaneIonLabel[] | null; text: string } | null {
  const rec = state.annotations;
  if (!settings().ms2FragLabels || !ms2Data || rec === null) return null;
  // 3.6 answers DDA (and unknown) files only; DIA spectra are labelled for the
  // peptide the user picked (3.11, diaFragment) - never automatically
  if (state.file?.meta.ms2?.acquisition === "dia") return null;
  if (fragMatcherSet !== rec.set || fragMatcher === null) {
    fragMatcher = new MassMatcher(rec.set.list);
    fragMatcherSet = rec.set;
  }
  const ans = findIdentification(row, rec.set.list, ms2Data.index, fragMatcher);
  if (ans === null) return null; // no identification for this spectrum: today's pane
  if ("ambiguous" in ans) return { ions: null, text: AMBIGUOUS_TEXT }; // 3.6c: no ions, no dimming
  const tol = resolveTolerance(fragTolSetting(settings().ms2FragTol), rec.fragTolerance);
  const r = buildFragmentLabels(ans.ann, spec, tol, settings().ms2FragA, ans.how, undefined, rec.fragIons);
  // no matched peak (or no ions at all): the line explains why, nothing is dimmed
  return { ions: r.labels.length > 0 ? r.labels : null, text: r.text };
}

/** repaint the pane after a setting or annotation-set change (menus, load, clear) */
export function refreshMs2Pane(): void {
  if (state.ms2Sel.length > 0) void paintSelection();
}

/**
 * The borrowed identification of a multi-spectrum view (3.9 amendment): drawn as an
 * ion strip with a warning when it was synthesized, never claiming the plotted peaks.
 * null when the switch is off or nothing applies.
 */
function borrowedFor(rows: number[]): { strip: PaneStripIon[] | undefined; text: string; warning: string | undefined } | null {
  const rec = state.annotations;
  if (!settings().ms2FragLabels || !settings().ms2FragBorrowed || !ms2Data || rec === null) return null;
  if (state.file?.meta.ms2?.acquisition === "dia") return null; // R6 gives DIA its own source
  if (fragMatcherSet !== rec.set || fragMatcher === null) {
    fragMatcher = new MassMatcher(rec.set.list);
    fragMatcherSet = rec.set;
  }
  const ans = selectionIdentification(rows, rec.set.list, ms2Data.index, fragMatcher);
  if (ans === null) return { strip: undefined, text: "no identification fits the selection", warning: undefined };
  if ("ambiguous" in ans) return { strip: undefined, text: AMBIGUOUS_TEXT, warning: undefined };
  const r = borrowedFragments(ans.ann, settings().ms2FragA, ans.how, rec.fragIons);
  return { strip: r.ions.length > 0 ? r.ions : undefined, text: r.text, warning: r.warning ?? undefined };
}

/** the entries behind the pane's DIA peptide list, so a list click can resolve its
 * index to the identification (3.11); rewritten by every diaFragment() */
let lastFragList: FragListEntry[] = [];

/**
 * A DIA single spectrum or widget merge (3.11): the peptide list for this window and
 * time, and - when the user has picked one (label or list click) and the shown window
 * still carries its m/z - that peptide's ion labels with the time from its apex.
 * A fragActive the window no longer contains is cleared here (3.11's clear rule).
 */
function diaFragment(anchor: number, shown: PaneSpectrum): { text?: string; ions?: PaneIonLabel[]; fragList?: { rows: PaneFragRow[] } } {
  const rec = state.annotations;
  if (!settings().ms2FragLabels || !ms2Data || rec === null) {
    lastFragList = [];
    return {};
  }
  const ix = ms2Data.index;
  const lo = ix.isoLo[anchor];
  const hi = ix.isoHi[anchor];
  if (Number.isNaN(lo) || Number.isNaN(hi)) {
    lastFragList = [];
    return {};
  }
  const rt = ix.rt[anchor];
  if (state.fragActive !== null && !windowContains(state.fragActive.ann, lo, hi)) state.fragActive = null;
  const tol = resolveTolerance(fragTolSetting(settings().ms2FragTol), rec.fragTolerance);
  const fa = state.fragActive;
  const list = fragListFor(rec.set.list, lo, hi, rt, shown, tol, settings().ms2FragA, rec.fragIons, fa?.ann ?? null);
  lastFragList = list;
  const out: { text?: string; ions?: PaneIonLabel[]; fragList: { rows: PaneFragRow[] } } = {
    fragList: {
      rows: list.map((e) => ({
        label: e.ann.label,
        charge: e.ann.charge ?? 0,
        ions: e.ions,
        active: fa !== null && fa.ann === e.ann,
      })),
    },
  };
  if (fa !== null) {
    const r = buildFragmentLabels(fa.ann, shown, tol, settings().ms2FragA, fa.how, rt - fa.ann.rt, rec.fragIons);
    out.text = r.text;
    if (r.labels.length > 0) out.ions = r.labels;
  }
  return out;
}

/**
 * 3.11: the DIA spectrum to show for a clicked identification - nearestSpectrum's
 * window-contains-m/z, nearest-RT rule (10 s reach). With no such window the pane's
 * message is shown as a banner; the selection stays as it was.
 */
export function selectDiaSpectrum(a: Annotation): void {
  if (!ms2Data) return;
  const row = nearestSpectrum(ms2Data.index, a.mz, a.rt, { acquisition: "dia", rtReach: 10, mzReach: 0 });
  if (row < 0) {
    showBanner(`No MS2 window contains m/z ${fmtMz(a.mz)} near RT ${fmtRtMin(a.rt)} min`);
    return;
  }
  void selectAnnotationSpectrum(row);
}

export function attachMs2Pane(): void {
  const el = document.querySelector<HTMLElement>("#ms2pane");
  if (!el) return;
  paneHandle = attachSpectrumPane(el, {
    mode: settings().ms2Overlay ? "overlay" : "average",
    onMode: (m: PaneMode) => {
      saveSettings({ ...settings(), ms2Overlay: m === "overlay" });
      void paintSelection();
    },
    onMerge: (side, delta) => changeMerge(side, delta),
    onMergeReset: () => {
      if (!ms2Merge) return;
      ms2Merge = { anchor: ms2Merge.anchor, before: 0, after: 0 };
      applyMerge();
    },
    onFragPick: (i: number) => {
      // 3.11: a peptide list entry becomes the labelling identification;
      // -1 is the drop-down's placeholder: no peptide labels the spectrum
      if (i < 0) {
        state.fragActive = null;
        void paintSelection().then(() => requestRender());
        return;
      }
      const e = lastFragList[i];
      if (!e) return;
      state.fragActive = { ann: e.ann, how: "list" };
      noteRecentPick(e.ann); // the main view keeps a list of picked IDs (user 2026-12-02)
      void paintSelection().then(() => requestRender());
    },
    onClose: () => closeSpectrumPane(),
  });
  const divider = document.querySelector<HTMLElement>("#ms2divider");
  if (divider) {
    let dragging = false;
    let startY = 0;
    let startFrac = 0;
    divider.addEventListener("pointerdown", (ev) => {
      if (!state.ms2Avail) return;
      dragging = true;
      startY = ev.clientY;
      startFrac = settings().ms2PaneFrac;
      divider.setPointerCapture(ev.pointerId);
    });
    divider.addEventListener("pointermove", (ev) => {
      if (!dragging) return;
      const stage = document.querySelector<HTMLElement>("#stage");
      if (!stage || stage.clientHeight === 0) return;
      const frac = Math.min(0.7, Math.max(0.15, startFrac - (ev.clientY - startY) / stage.clientHeight));
      if (el) el.style.height = `${frac * 100}%`;
      paneHandle?.resize(); // the canvas bitmap must follow the CSS box (user, 2026-12-01):
      // a stale bitmap gets scaled non-uniformly by the browser, stretching the drawn text
    });
    divider.addEventListener("pointerup", () => {
      if (!dragging) return;
      dragging = false;
      const stage = document.querySelector<HTMLElement>("#stage");
      if (stage && stage.clientHeight > 0) {
        saveSettings({ ...settings(), ms2PaneFrac: el.offsetHeight / stage.clientHeight });
      }
      paneHandle?.resize();
      requestRender();
    });
  }
  window.matchMedia("(orientation: portrait)").addEventListener("change", applyPanelVisibility);
  // the fragment menu items (3.7/3.4, incl. the 3.9 amendment switch) repaint the pane when they change
  const fragCfg = (): string =>
    `${settings().ms2FragLabels}|${settings().ms2FragA}|${settings().ms2FragTol}|${settings().ms2FragBorrowed}`;
  let lastFragCfg = fragCfg();
  subscribe(() => {
    const cfg = fragCfg();
    if (cfg === lastFragCfg) return;
    lastFragCfg = cfg;
    refreshMs2Pane();
  });
  applyMs2Pane();
}

export function applyMs2Pane(): void {
  const el = document.querySelector<HTMLElement>("#ms2pane");
  const divider = document.querySelector<HTMLElement>("#ms2divider");
  // hidden until something is selected (user, 2026-11-18)
  const on = state.ms2Avail && settings().ms2Pane && state.ms2Sel.length > 0;
  if (el) {
    el.classList.toggle("on", on);
    el.style.height = `${settings().ms2PaneFrac * 100}%`;
  }
  if (divider) divider.classList.toggle("on", on);
  const stage = document.querySelector<HTMLElement>("#stage");
  if (stage) {
    // the recent-picks panel floats above the pane: pane height (same % of the stage)
    // + the 7 px divider + a 10 px gap (user, 2026-12-02)
    stage.style.setProperty("--recents-bottom", on ? `calc(${(settings().ms2PaneFrac * 100).toFixed(2)}% + 17px)` : "10px");
  }
  applyPanelVisibility();
  paneHandle?.resize();
  requestRender();
}

function closeSpectrumPane(): void {
  state.ms2Sel = [];
  ms2Merge = null;
  ms2MergeNb = null;
  ms2SelNote = "";
  void paintSelection().then(() => requestRender());
}

export async function setupMs2Pane(file: LcmsFile): Promise<void> {
  // F12: during a build the MS2 sections live in the provisional tail, which the
  // next strip's payloads overwrite (D5): a main-thread read can catch a torn or
  // not-yet-written block and fail to inflate. Treat that as "no MS2 yet"; the
  // swap to the finished file runs this again, and there real errors surface.
  let m: Ms2Data | null;
  let ids: Map<string, number> | null;
  try {
    m = await file.ms2();
    ids = await file.ids();
  } catch (e) {
    if (!file.provisional) throw e;
    m = null;
    ids = null;
  }
  // publish the index only once everything is ready, so nothing can select a
  // spectrum before the selection is reset below
  ms2Data = m;
  ms2IdBySpecIdx.clear();
  if (ids) for (const [id, si] of ids) ms2IdBySpecIdx.set(si, id);
  state.ms2Avail =
    m !== null && m.index.count > 0 && m.index.flags.some((f) => (f & MS2_FLAG_PEAKS) !== 0);
  state.ms2Sel = [];
  state.fragActive = null; // 3.11: another file opened
  clearRecentPicks(); // the recent picks named rows of the previous file's set
  ms2Merge = null;
  ms2MergeNb = null;
  if (!state.ms2Avail) paneHandle?.clear();
  applyMs2Pane();
}

function ms2TitleFor(i: number): string {
  const m = ms2Data;
  if (!m) return "";
  const ix = m.index;
  const id = ms2IdBySpecIdx.get(ix.spectrumIndex[i]) ?? `MS2 #${i}`;
  const parts = [id, `RT ${(ix.rt[i] / 60).toFixed(2)} min`];
  const pm = ix.precursorMz[i];
  if (!Number.isNaN(pm)) parts.push(`precursor ${pm.toFixed(2)}`);
  if (ix.charge[i] > 0) parts.push(`z ${ix.charge[i]}`);
  if (!Number.isNaN(ix.isoLo[i]) && !Number.isNaN(ix.isoHi[i])) {
    parts.push(`window ${ix.isoLo[i].toFixed(1)}-${ix.isoHi[i].toFixed(1)}`);
  }
  if (ix.collisionEnergy[i] > 0) parts.push(`CE ${ix.collisionEnergy[i].toFixed(0)}`);
  const ms = state.file?.meta.ms2;
  if (ms) parts.push(ms.peaks === "top" ? `top ${ms.top_n} per ${ms.window_mz} m/z` : `peaks ${ms.peaks}`);
  return parts.join("  \u00b7  ");
}

/** MS2 view 1.1 item 7: the info-panel block for the selection. */
export function ms2PanelInfo(): { heading: string; fields: [string, string][] } | null {
  const m = ms2Data;
  const f = state.file;
  if (!m || !f || !state.ms2Avail || state.ms2Sel.length === 0) return null;
  if (state.ms2Sel.length > 1) {
    return {
      heading: `${state.ms2Sel.length} spectra ${ms2Merge ? "merged" : "selected"}${ms2SelNote ? ` (${ms2SelNote})` : ""}`,
      fields: [],
    };
  }
  const ix = m.index;
  const i = state.ms2Sel[0];
  const fields: [string, string][] = [];
  const id = ms2IdBySpecIdx.get(ix.spectrumIndex[i]);
  if (id) fields.push(["id", id]);
  const pm = ix.precursorMz[i];
  if (Number.isFinite(pm)) fields.push(["precursor", fmtMz(pm)]);
  if (ix.charge[i] > 0) fields.push(["charge", String(ix.charge[i])]);
  if (Number.isFinite(ix.isoLo[i]) && Number.isFinite(ix.isoHi[i])) {
    fields.push(["isolation", `${ix.isoLo[i].toFixed(1)}–${ix.isoHi[i].toFixed(1)} m/z`]);
  }
  if (ix.collisionEnergy[i] > 0) fields.push(["CE", ix.collisionEnergy[i].toFixed(0)]);
  const p = ix.parentIndex[i];
  if (p >= 0 && p < f.scans.scanCount) {
    fields.push(["parent MS1", `RT ${fmtRtMin(f.scans.rt[p])} min`]);
  }
  return { heading: `spectrum ${i}`, fields };
}

/**
 * Merge widget (user, 2026-11-18): a single selected spectrum is the anchor;
 * the arrows add the neighbouring spectra of the same DIA window (adjacent
 * cycles) or of the same DDA precursor (10 ppm, same charge, +-60 s) before
 * and after it. The merged set is the selection (ground boxes, info panel).
 */
let ms2Merge: { anchor: number; before: number; after: number } | null = null;
let ms2MergeNb: { anchor: number; before: number[]; after: number[] } | null = null;

function mergeNb(anchor: number): { before: number[]; after: number[] } {
  if (!ms2Data) return { before: [], after: [] };
  if (!ms2MergeNb || ms2MergeNb.anchor !== anchor) {
    const acq = state.file?.meta.ms2?.acquisition ?? "unknown";
    ms2MergeNb = { anchor, ...mergeNeighbours(ms2Data.index, anchor, acq) };
  }
  return ms2MergeNb;
}

function setMergeAnchor(i: number): void {
  ms2Merge = i >= 0 ? { anchor: i, before: 0, after: 0 } : null;
}

export function changeMerge(side: "before" | "after", delta: number): void {
  if (!ms2Merge) return;
  const nb = mergeNb(ms2Merge.anchor);
  const cur = { ...ms2Merge };
  const room = MERGE_MAX - 1 - cur.before - cur.after;
  const d = delta > 0 ? Math.min(delta, room) : delta;
  if (side === "before") cur.before = Math.max(0, Math.min(nb.before.length, cur.before + d));
  else cur.after = Math.max(0, Math.min(nb.after.length, cur.after + d));
  ms2Merge = cur;
  applyMerge();
}

function applyMerge(): void {
  if (!ms2Merge) return;
  const nb = mergeNb(ms2Merge.anchor);
  ms2Merge.before = Math.min(ms2Merge.before, nb.before.length);
  ms2Merge.after = Math.min(ms2Merge.after, nb.after.length);
  state.ms2Sel = [...nb.before.slice(0, ms2Merge.before), ms2Merge.anchor, ...nb.after.slice(0, ms2Merge.after)].sort(
    (a, b) => a - b,
  );
  ms2SelNote = "";
  void paintSelection().then(() => requestRender());
}

const CLOSE_ONLY_MERGE_INFO: MergeInfo = {
  before: 0,
  after: 0,
  moreBefore: 0,
  moreAfter: 0,
  label: "",
};

function mergeInfo(): MergeInfo | null {
  if (!ms2Merge || !ms2Data) return null;
  const nb = mergeNb(ms2Merge.anchor);
  const ix = ms2Data.index;
  const room = MERGE_MAX - 1 - ms2Merge.before - ms2Merge.after;
  const n = 1 + ms2Merge.before + ms2Merge.after;
  const acq = state.file?.meta.ms2?.acquisition ?? "unknown";
  const t0 = ms2Merge.before > 0 ? ix.rt[nb.before[ms2Merge.before - 1]] : ix.rt[ms2Merge.anchor];
  const t1 = ms2Merge.after > 0 ? ix.rt[nb.after[ms2Merge.after - 1]] : ix.rt[ms2Merge.anchor];
  const what = acq === "dia" ? "cycles of this window" : "spectra of this precursor";
  const avail = nb.before.length + nb.after.length + 1;
  const label =
    n === 1
      ? `merge: 1 spectrum (${avail - 1} more ${what} available)`
      : `merged ${n} ${what} (${ms2Merge.before} earlier, ${ms2Merge.after} later) \u00b7 ${(t0 / 60).toFixed(2)}\u2013${(t1 / 60).toFixed(2)} min`;
  return {
    before: ms2Merge.before,
    after: ms2Merge.after,
    moreBefore: Math.min(room, nb.before.length - ms2Merge.before),
    moreAfter: Math.min(room, nb.after.length - ms2Merge.after),
    label,
  };
}

/** Paint the pane (and its title) for the current selection. */
async function paintSelection(): Promise<void> {
  const m = ms2Data;
  const pane = paneHandle;
  if (!m || !pane) return;
  const epoch = ++ms2SelEpoch;
  const sel = state.ms2Sel;
  // PLAN_EMBED 3.3/3.6 (the one place ms2Sel paints): rows plus their native IDs,
  // "" where the file's SIDS section named no spectrum for the row
  embed.hooks?.spectrumSelected(
    [...sel],
    sel.map((r) => ms2IdBySpecIdx.get(m.index.spectrumIndex[r]) ?? ""),
  );
  const paneEl = document.querySelector<HTMLElement>("#ms2pane");
  if ((sel.length > 0) !== (paneEl?.classList.contains("on") ?? false)) applyMs2Pane();
  if (sel.length === 0) {
    ms2SelNote = "";
    ms2Merge = null;
    pane.clear();
    return;
  }
  if (ms2Merge && !sel.includes(ms2Merge.anchor)) ms2Merge = null;
  pane.setMerge(mergeInfo() ?? CLOSE_ONLY_MERGE_INFO);
  const spectra: PaneSpectrum[] = [];
  const fetched = await Promise.all(sel.map((i) => m.spectrum(i)));
  if (epoch !== ms2SelEpoch) return;
  const acq = state.file?.meta.ms2?.acquisition ?? "unknown";
  // top-N filtered profile spectra are no longer continuous: joining the kept
  // points with a line would draw peak shapes that are not there, so sticks
  const filtered = state.file?.meta.ms2?.peaks === "top";
  const sticks = (c: boolean): boolean => c || filtered;
  if (sel.length === 1) {
    const sp = fetched[0];
    const shown: PaneSpectrum = { mz: sp.mz, intensity: sp.intensity, centroid: sticks(sp.centroid) };
    if (acq === "dia") {
      // 3.11: the peptide list, plus the picked peptide's labels if there is one
      const d = diaFragment(sel[0], shown);
      pane.show([shown], {
        title: ms2TitleFor(sel[0]),
        key: sel.join(","),
        subtitle: d.text,
        ions: d.ions,
        fragList: d.fragList,
      });
      return;
    }
    const frag = fragmentView(sel[0], shown); // 3.9: a single spectrum is labelled
    pane.show([shown], {
      title: ms2TitleFor(sel[0]),
      key: sel.join(","),
      subtitle: frag === null ? undefined : frag.text,
      ions: frag?.ions ?? undefined,
    });
    return;
  }
  // the two views the toggle switches between share one m/z range
  const mzRange = commonMzRange(fetched) ?? undefined;
  // merges from the widget always show the merged spectrum; overlay is for box selections
  if (settings().ms2Overlay && !ms2Merge) {
    for (const sp of fetched.slice(0, 8)) {
      spectra.push({ mz: sp.mz, intensity: sp.intensity, centroid: sticks(sp.centroid) });
    }
    const legend = sel.length > 8 ? `showing first 8 of ${sel.length}` : `${sel.length} spectra - overlay`;
    const b = borrowedFor(sel); // 3.9 amendment: strip + warning, off by default
    pane.show(spectra, {
      title: `${acq.toUpperCase()}`,
      subtitle: b === null ? legend : `${legend}  ·  ${b.text}`,
      modeVisible: true,
      key: sel.join(","),
      mzRange,
      strip: b?.strip,
      warning: b?.warning,
    });
  } else {
    // summed in 10 ppm bins; peaks seen in few of the spectra drawn fainter
    const merged = mergeSpectra(fetched);
    const centroid = fetched.every((sp) => sticks(sp.centroid));
    const shown: PaneSpectrum = { mz: merged.mz, intensity: merged.intensity, centroid, fraction: centroid ? merged.fraction : undefined };
    // 3.9: a widget merge is labelled with its anchor's identification; a plain
    // multi-selection merged view has none of its own - with the 3.9 amendment
    // switch on it gets the borrowed identification of the whole selection.
    // DIA (3.11): a widget merge labels with the picked peptide and shows the list.
    const dia = ms2Merge && acq === "dia" ? diaFragment(ms2Merge.anchor, shown) : null;
    const frag = ms2Merge && dia === null ? fragmentView(ms2Merge.anchor, shown) : null;
    const b = ms2Merge === null ? borrowedFor(sel) : null;
    pane.show([shown], {
      title: ms2Merge ? ms2TitleFor(ms2Merge.anchor) : `${acq.toUpperCase()}`,
      subtitle: ms2Merge
        ? dia !== null
          ? dia.text ?? ""
          : frag === null
            ? ""
            : frag.text
        : `${sel.length} spectra - merged${ms2SelNote ? ` (${ms2SelNote})` : ""}${b === null ? "" : `  ·  ${b.text}`}`,
      ions: dia !== null ? dia.ions : frag?.ions ?? undefined,
      fragList: dia?.fragList,
      strip: b?.strip,
      warning: b?.warning,
      // a widget merge ignores the overlay setting (it always shows the merged
      // spectrum), so the toggle is only offered for a plain multi-selection
      modeVisible: !ms2Merge,
      key: sel.join(","),
      mzRange,
    });
  }
}

/**
 * MS2 view 1.4: ground rectangles (isolation window x time span) and vertical
 * precursor markers for each selected spectrum, as LINES vertices (world, y=0
 * for the rectangle; markers rise to 25 % of the height scale).
 */
export function ms2SelVertices(
  ix: Ms2Data["index"],
  sel: number[],
  vm: Meta,
  t: WorldTransform,
  target: { mz: number; rt: number },
): Float32Array {
  const acq = vm.ms2?.acquisition ?? "unknown";
  const v: number[] = [];
  const corner = (mz: number, rt: number, y = 0): void => {
    v.push(mzToWorld(mz, target.mz, t), y, rtToWorld(rt, target.rt, t));
  };
  for (const i of sel) {
    let rt = ix.rt[i];
    const prec = ix.precursorMz[i];
    let lo = ix.isoLo[i];
    let hi = ix.isoHi[i];
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = prec - 0.5;
      hi = prec + 0.5;
    }
    let rt1 = rt + 1;
    if (acq === "dda") {
      rt1 = rt + 1;
      rt = Math.max(vm.rt_min, rt - 1);
    } else if (acq === "dia") {
      for (let j = i + 1; j < ix.rt.length; j++) {
        if (Math.abs(ix.isoLo[j] - ix.isoLo[i]) < 1e-6 && Math.abs(ix.isoHi[j] - ix.isoHi[i]) < 1e-6) {
          rt1 = ix.rt[j];
          break;
        }
      }
    }
    corner(lo, rt);
    corner(hi, rt);
    corner(hi, rt);
    corner(hi, rt1);
    corner(hi, rt1);
    corner(lo, rt1);
    corner(lo, rt1);
    corner(lo, rt);
    // the precursor's tall orange tick is gone (user, 2026-12-01): the ground box
    // alone marks the selection; the tick towered over the view at every fragment pick
  }
  return new Float32Array(v);
}

export async function pickSpectrumAt(px: number, py: number, shift: boolean): Promise<void> {
  const m = ms2Data;
  const f = state.file;
  if (!m || !f || !state.ms2Avail) return;
  const canvas = document.querySelector<HTMLCanvasElement>("#gl");
  if (!canvas || !lastT || !lastVp) return;
  // MS2 view 1.3: "nearest to the cursor" means the ground point under the
  // cursor (not the 3D surface pick, which can be far from the ground).
  const hit = state.camera.rayToGround(px, py, canvas.clientWidth, canvas.clientHeight);
  if (!hit) return;
  const mz = worldToMz(hit.x, state.target.mz, lastT);
  const rt = worldToRt(hit.z, state.target.rt, lastT);
  const acq = f.meta.ms2?.acquisition ?? "unknown";
  const region = visibleRegion({
    meta: viewMeta(),
    camera: state.camera,
    transform: lastT,
    target: state.target,
    vp: lastVp,
    viewW: canvas.clientWidth,
    viewH: canvas.clientHeight,
  });
  const reach = reachFor(region.rt1 - region.rt0, region.mz1 - region.mz0, acq);
  const near = nearestSpectrum(m.index, mz, rt, { acquisition: acq, ...reach });
  // only a marker close to the cursor and distinct from its neighbours: zoomed in far enough to see it
  const i = clickableSpectrum(m.index, near, acq, mz, [px, py], (gm, gr) => projectData(gm, gr, 0)) ? near : -1;
  if (shift) {
    const at = state.ms2Sel.indexOf(i);
    if (i >= 0 && at < 0) state.ms2Sel = [...state.ms2Sel, i].sort((a, b) => a - b);
    else if (at >= 0) state.ms2Sel = state.ms2Sel.filter((x) => x !== i);
    ms2Merge = null;
  } else if (i >= 0) {
    state.ms2Sel = [i];
    setMergeAnchor(i);
  } else {
    state.ms2Sel = [];
    ms2Merge = null;
  }
  ms2SelNote = "";
  state.fragActive = null; // 3.11: selecting in the 3D view drops the picked peptide
  await paintSelection();
  requestRender();
}

/** the most spectra a shift-drag box selects (user change 2026-12-01: 50 was
 * too few for DIA window selection and for wide merges) */
const BOX_SELECT_MAX = 500;

export function selectBoxOnGround(x0: number, y0: number, x1: number, y1: number): void {
  const m = ms2Data;
  const f = state.file;
  const canvas = document.querySelector<HTMLCanvasElement>("#gl");
  if (!m || !f || !canvas || !lastT) return;
  const pts = [
    [x0, y0],
    [x0, y1],
    [x1, y0],
    [x1, y1],
  ]
    .map(([px, py]) => state.camera.rayToGround(px, py, canvas.clientWidth, canvas.clientHeight))
    .filter((h): h is { x: number; z: number } => h !== null);
  if (pts.length === 0) return;
  const mzs = pts.map((h) => worldToMz(h.x, state.target.mz, lastT!));
  const rts = pts.map((h) => worldToRt(h.z, state.target.rt, lastT!));
  const acq = f.meta.ms2?.acquisition ?? "unknown";
  const all = boxSelect(
    m.index,
    Math.min(...mzs),
    Math.max(...mzs),
    Math.min(...rts),
    Math.max(...rts),
    acq,
  );
  ms2SelNote = all.length > BOX_SELECT_MAX ? `${BOX_SELECT_MAX} of ${all.length}` : "";
  state.ms2Sel = all.slice(0, BOX_SELECT_MAX);
  ms2Merge = null;
  state.fragActive = null; // 3.11: box selection drops the picked peptide
  void paintSelection().then(() => requestRender());
}

export function stepMs2Selection(dir: -1 | 1): void {
  if (!ms2Data) return;
  const acq = state.file?.meta.ms2?.acquisition ?? "unknown";
  if (ms2Merge) {
    // step the anchor; keep the merge widths (clamped to what the new one has)
    const n = stepSpectrum(ms2Data.index, ms2Merge.anchor, dir, acq);
    if (n < 0) return;
    ms2Merge = { anchor: n, before: ms2Merge.before, after: ms2Merge.after };
    applyMerge();
    return;
  }
  if (state.ms2Sel.length !== 1) return;
  const n = stepSpectrum(ms2Data.index, state.ms2Sel[0], dir, acq);
  if (n < 0) return;
  state.ms2Sel = [n];
  setMergeAnchor(n);
  ms2SelNote = "";
  void paintSelection().then(() => requestRender());
}

/** PLAN_EMBED 3.5 `selectSpectrum`: is `row` a row of the open file's MS2 index? */
export function ms2HasRow(row: number): boolean {
  return ms2Data !== null && Number.isInteger(row) && row >= 0 && row < ms2Data.index.count;
}

/** PLAN_EMBED 3.5 `selectSpectrum`: the M2IX row of a native ID, null when unknown.
 * A linear scan of the index (the ID map is keyed the other way); selectSpectrum is
 * a rare host message, and 600k rows is still sub-millisecond map lookups. */
export function ms2RowForNativeId(nativeId: string): number | null {
  const ix = ms2Data?.index;
  if (!ix) return null;
  for (let r = 0; r < ix.count; r++) {
    if (ms2IdBySpecIdx.get(ix.spectrumIndex[r]) === nativeId) return r;
  }
  return null;
}

export async function selectAnnotationSpectrum(row: number): Promise<void> {
  if (!ms2Data || row < 0 || row >= ms2Data.index.count) return;
  state.ms2Sel = [row];
  setMergeAnchor(row);
  ms2SelNote = "";
  await paintSelection();
  requestRender();
}

async function showSpectrum(i: number): Promise<void> {
  if (!ms2Data || !paneHandle) return;
  state.ms2Sel = [i];
  setMergeAnchor(i);
  ms2SelNote = "";
  state.fragActive = null; // the tap test hook: like a 3D-view selection (3.11)
  await paintSelection();
  applyMs2Pane();
}

/** one MS2 overlay line set, drawn after the tiles with the depth test off */
export interface Ms2Overlay {
  verts: Float32Array;
  rgb: [number, number, number];
  alpha: number;
}

/** Called once per frame by render(): the MS2 overlays to draw this frame, and the
 *  precursor-marker fade/thinning state advanced by one frame. */
export function ms2Overlays(
  gl: WebGL2RenderingContext,
  canvas: HTMLCanvasElement,
  vm: Meta,
  t: WorldTransform,
  vp: Float32Array,
  flying: boolean,
): Ms2Overlay[] {
  lastT = t;
  lastVp = vp;

  // MS2 overlays (selection boxes, precursor dots, DIA window lines) are
  // collected here and drawn AFTER the tiles with the depth test off: on the
  // ground they sat under the surface's own zero-intensity floor and were never
  // visible (user check 2026-11-18), and a precursor is usually under a peak.
  const ms2Overlay: Ms2Overlay[] = [];
  // MS2 view 1.4: ground boxes for the selection.
  if (state.ms2Avail && ms2Data && state.ms2Sel.length) {
    const verts = ms2SelVertices(ms2Data.index, state.ms2Sel, vm, t, state.target);
    if (verts.length > 0) {
      ms2Overlay.push({ verts, rgb: parseHex(HIGHLIGHT), alpha: 0.95 });
    }
  }

  // MS2 view 1.1 item 5: precursor dots (DDA) / DIA window edge lines.
  // (not while flying: precursor markers clutter the flight view; the setting is untouched)
  if (state.ms2Avail && ms2Data && settings().ms2Dots && !flying) {
    const region = visibleRegion({
      meta: vm,
      camera: state.camera,
      transform: t,
      target: state.target,
      vp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
    });
    if (!state.gridLines) state.gridLines = new GridLinesRenderer(gl);
    const acq = vm.ms2?.acquisition ?? "unknown";
    if (acq === "dda" || acq === "unknown") {
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      const pr = groundProjection(vp, t, state.target, cw, ch);
      // While the view moves the markers fade out and are not recomputed; once it
      // has moved less than half a pixel per frame for MS2_DOT_SETTLE_MS they are
      // recomputed and fade back in (user, 2026-11-18: thinning made them jump
      // about during camera moves). Pixels, not "camera animating": wheel-zoom
      // easing has a long, invisible tail.
      const now = performance.now();
      const dtFade = Math.min(100, Math.max(0, now - ms2FadeT));
      ms2FadeT = now;
      const ix0 = ms2Data.index;
      // reference points: the ground under four fixed screen positions around the
      // centre in the previous frame (the centre itself does not move under
      // rotation or zoom about it)
      const refs: [number, number][] = [];
      if (ms2PrevPr) {
        for (const [fx, fy] of [[0.3, 0.5], [0.7, 0.5], [0.5, 0.35], [0.5, 0.65]]) {
          const g = unprojectGround(ms2PrevPr, fx * cw, fy * ch);
          if (g) refs.push(g);
        }
      }
      const shift = ms2PrevPr && ms2PrevW === cw && ms2PrevH === ch ? viewShiftPx(ms2PrevPr, pr, refs) : Infinity;
      ms2PrevPr = pr;
      ms2LastShift = shift;
      ms2PrevW = cw;
      ms2PrevH = ch;
      if (ms2ThinIndex !== ix0) {
        // new file: nothing drawn yet; show markers once the view is still
        ms2ThinIndex = ix0;
        ms2ThinRows = [];
        ms2Moved = true;
        ms2LastMoveAt = now;
      } else if (shift > 0.5) {
        ms2Moved = true;
        ms2LastMoveAt = now;
      }
      if (ms2Moved && now - ms2LastMoveAt < MS2_DOT_SETTLE_MS) {
        ms2DotAlpha = Math.max(0, ms2DotAlpha - dtFade / MS2_DOT_FADE_MS);
        if (ms2SettleTimer === null) {
          ms2SettleTimer = setTimeout(() => {
            ms2SettleTimer = null;
            requestRender();
          }, MS2_DOT_SETTLE_MS + 10);
        }
        if (ms2DotAlpha > 0) requestRender();
      } else if (ms2Moved) {
        ms2Moved = false;
        ms2DotAlpha = 0;
        if (ms2TreeIndex !== ix0) {
          const tTree = performance.now();
          ms2Tree = buildPrecursorTree(ix0); // once per file
          ms2TreeIndex = ix0;
          lastMs2TreeMs = performance.now() - tTree;
        }
        const tThin = performance.now();
        ms2ThinRows = thinToTarget(ix0, region, pr, cw, ch, ms2Tree!).rows;
        ms2Shown = uncrowded(ms2ThinRows.length, visibleMs2Count(ix0, region));
        lastMs2ThinMs = performance.now() - tThin;
        ms2ThinIndex = ix0;
        requestRender();
      } else if (ms2DotAlpha < 1) {
        ms2DotAlpha = Math.min(1, ms2DotAlpha + dtFade / MS2_DOT_FADE_MS);
        requestRender();
      }
      const rows = ms2DotAlpha > 0 ? ms2ThinRows : [];
      lastMs2DotCount = rows.length;
      if (lastMs2DotCount > 0) {
        const ix = ms2Data.index;
        // a cross (+-6 px) and a diamond (4 px) per precursor, sized on screen:
        // data units per pixel come from the ground projection at each point
        const CROSS_PX = 6;
        const DIAMOND_PX = 4;
        const verts = new Float32Array(rows.length * 3 * 2 * 6);
        let o = 0;
        const put = (mz: number, rt: number): void => {
          verts[o++] = mzToWorld(mz, state.target.mz, t);
          verts[o++] = 0;
          verts[o++] = rtToWorld(rt, state.target.rt, t);
        };
        const scr = (mz: number, rt: number): [number, number] => {
          const w = pr.wm * mz + pr.wr * rt + pr.w0;
          return [(pr.xm * mz + pr.xr * rt + pr.x0) / w, (pr.ym * mz + pr.yr * rt + pr.y0) / w];
        };
        const dm = Math.max((region.mz1 - region.mz0) / 1000, 1e-9);
        const dr = Math.max((region.rt1 - region.rt0) / 1000, 1e-9);
        for (const r of rows) {
          const mz = ix.precursorMz[r];
          const rt = ix.rt[r];
          const p0 = scr(mz, rt);
          const pm = scr(mz + dm, rt);
          const pt = scr(mz, rt + dr);
          const mzPerPx = dm / Math.max(Math.hypot(pm[0] - p0[0], pm[1] - p0[1]), 1e-9);
          const rtPerPx = dr / Math.max(Math.hypot(pt[0] - p0[0], pt[1] - p0[1]), 1e-9);
          const hw = CROSS_PX * mzPerPx;
          const ht = CROSS_PX * rtPerPx;
          const dw = DIAMOND_PX * mzPerPx;
          const dt = DIAMOND_PX * rtPerPx;
          put(mz - hw, rt); put(mz + hw, rt);
          put(mz, rt - ht); put(mz, rt + ht);
          put(mz - dw, rt); put(mz, rt - dt);
          put(mz, rt - dt); put(mz + dw, rt);
          put(mz + dw, rt); put(mz, rt + dt);
          put(mz, rt + dt); put(mz - dw, rt);
        }
        // not drawn while crowded (zoomed out): see uncrowded
        if (ms2Shown) ms2Overlay.push({ verts: verts.subarray(0, o), rgb: parseHex(HIGHLIGHT), alpha: 0.95 * ms2DotAlpha });
      }
    } else if (acq === "dia") {
      // The M2WN table is the window list; draw the edges of every window that
      // projects wider than 40 px at the camera target's RT, along the visible
      // time span (1.1 item 5).
      lastMs2DotCount = 0;
      const wins = ms2Data.windows;
      if (wins) {
        const verts: number[] = [];
        for (let w = 0; w < wins.lo.length; w++) {
          const lo = wins.lo[w];
          const hi = wins.hi[w];
          const a = projectData(lo, state.target.rt, 0);
          const b = projectData(hi, state.target.rt, 0);
          if (!a || !b || Math.abs(a[0] - b[0]) <= 40) continue;
          for (const e of [lo, hi]) {
            const x = mzToWorld(e, state.target.mz, t);
            verts.push(x, 0, rtToWorld(region.rt0, state.target.rt, t));
            verts.push(x, 0, rtToWorld(region.rt1, state.target.rt, t));
          }
          lastMs2DotCount += 2;
        }
        if (verts.length > 0) ms2Overlay.push({ verts: new Float32Array(verts), rgb: parseHex(HIGHLIGHT), alpha: 0.6 });
      }
    }
  } else {
    lastMs2DotCount = 0;
  }
  return ms2Overlay;
}

/** e2e/debug hooks for the MS2 pane and precursor markers (see app/testHooks.ts) */
export function installMs2TestHooks(): void {
  window.lcmsSelectSpectrum = (i: number): Promise<void> => showSpectrum(i);
  window.lcmsSpectrumDomain = (): [number, number] | null => paneHandle?.domainView() ?? null;
  window.lcmsMs2Index = () => ms2Data?.index ?? null;
  window.lcmsMs2Windows = () => (ms2Data?.windows ? { n: ms2Data.windows.lo.length, lo: ms2Data.windows.lo[0], hi: ms2Data.windows.hi[0] } : null);
  window.lcmsSelectSpectra = (rows: number[]): Promise<void> => {
    if (!ms2Data) return Promise.resolve();
    state.ms2Sel = rows.filter((r) => r >= 0 && r < ms2Data.index.count);
    ms2SelNote = "";
    return paintSelection();
  };
  window.lcmsMs2FragmentLabels = (): { text: string; x: number; color: string; peak: number }[] => paneHandle?.debugIonLabels() ?? [];
  // the DIA peptide list as last drawn (3.11, e2e)
  window.lcmsMs2FragList = () =>
    lastFragList.map((e) => ({
      label: e.ann.label,
      charge: e.ann.charge ?? 0,
      ions: e.ions,
      share: e.share,
      active: state.fragActive !== null && state.fragActive.ann === e.ann,
    }));
  window.lcmsFragActive = () => (state.fragActive === null ? null : { label: state.fragActive.ann.label, how: state.fragActive.how });
  window.lcmsRecentPicks = () => recentPickLabels(); // main-view recent list (user 2026-12-02)
  window.lcmsMs2Ids = () => {
    // e2e: up to 100 (spectrum_index, native ID) pairs, sampled evenly
    const all = [...ms2IdBySpecIdx.entries()];
    if (all.length <= 100) return all;
    const out: [number, string][] = [];
    for (let i = 0; i < 100; i++) out.push(all[Math.floor((i * all.length) / 100)]);
    return out;
  };
  window.lcmsMs2Dots = () => lastMs2DotCount;
  // marker fade state (e2e/debug): moving flag, alpha, last per-frame shift in px
  (window as unknown as { lcmsMs2Fade: () => object }).lcmsMs2Fade = () => ({ moved: ms2Moved, alpha: ms2DotAlpha, shown: ms2Shown, shift: ms2LastShift, sinceMove: performance.now() - ms2LastMoveAt });
  window.lcmsMs2DotsProbe = () => {
    const f = state.file;
    if (!f || !ms2Data || !lastT || !lastVp) return null;
    const canvas = document.querySelector<HTMLCanvasElement>("#gl")!;
    const region = visibleRegion({
      meta: viewMeta(),
      camera: state.camera,
      transform: lastT,
      target: state.target,
      vp: lastVp,
      viewW: canvas.clientWidth,
      viewH: canvas.clientHeight,
    });
    const t0 = performance.now();
    const count = visibleMs2Count(ms2Data.index, region);
    const ms = performance.now() - t0;
    return { count, ms, drawn: lastMs2DotCount, thinMs: lastMs2ThinMs, treeMs: lastMs2TreeMs, region };
  };
}
