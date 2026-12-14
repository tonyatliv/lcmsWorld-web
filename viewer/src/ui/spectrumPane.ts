// MS2 view 1.7: the spectrum pane (Canvas 2D). attachSpectrumPane(root, ctx):
// root is the #ms2pane element; draws sticks (centroid) or a polyline
// (profile) with m/z and relative-intensity axes, drag zoom, dbl-click reset,
// hover tooltip and m/z labels on the tallest peaks in view (chooseLabels).

export interface PaneSpectrum {
  mz: Float64Array;
  intensity: Float32Array;
  centroid: boolean;
  color?: string;
  /** 0..1 per peak: share of merged spectra with the peak (drawn fainter when low) */
  fraction?: Float32Array;
}

/** The merge bar under the title (user, 2026-11-18). */
export interface MergeInfo {
  before: number;
  after: number;
  /** how many more could be added on each side */
  moreBefore: number;
  moreAfter: number;
  label: string;
}

/** One fragment-ion label (PLAN_FRAGMENTS 3.7): the ion matched to peak `peak`
 * of the shown spectrum, with its calculated m/z and error against that peak.
 * (R7) type "other": a stored ion type the file names; `name` is that name. */
export interface PaneIonLabel {
  peak: number;
  type: "a" | "b" | "y" | "other";
  pos: number;
  charge: number;
  ionMz: number;
  ppm: number;
  name?: string;
  /** host colours (embed `ions`): the peak and its label; absent = ION_COLORS */
  color?: string;
  labelColor?: string;
}

/** the fields ionLabelText needs, shared by peak labels and strip ticks (R7) */
export interface PaneIonShort {
  type: "a" | "b" | "y" | "other";
  pos: number;
  charge: number;
  name?: string;
  color?: string;
  labelColor?: string;
}

/** peak and label colour per ion type (3.7): the host application's hues (b blue, y red, a light
 * blue; user 2026-12-11), softened for the light-grey pane */
export const ION_COLORS: Record<PaneIonLabel["type"], string> = {
  b: "#1d4ed8",
  y: "#e03131",
  a: "#4dabf7",
  other: "#868e96",
};

/** label text where the peak colour is too pale to read on the pane (a ions) */
const ION_TEXT_COLORS: Partial<Record<PaneIonLabel["type"], string>> = {
  a: "#1c7ed6",
};

/** the colour of an ion's peak (or strip tick): the host's, else its type's */
export function ionPeakColor(l: PaneIonShort): string {
  return l.color ?? ION_COLORS[l.type];
}

/** the colour of an ion's label text: the host's label colour, else the host's peak
 * colour, else the type's text colour */
export function ionTextColor(l: PaneIonShort): string {
  return l.labelColor ?? l.color ?? ION_TEXT_COLORS[l.type] ?? ION_COLORS[l.type];
}

/** `b5` at charge 1, `y3 2+` above: the short name drawn on the peak.
 * (R7) an "other" ion shows the file's ion-type name instead of a letter+number. */
export function ionLabelText(l: PaneIonShort): string {
  if (l.type === "other") return `${l.name ?? "ion"}${l.charge > 1 ? ` ${l.charge}+` : ""}`;
  return `${l.type}${l.pos}${l.charge > 1 ? ` ${l.charge}+` : ""}`;
}

/** at most this many ion labels, most intense first (3.7) */
export const FRAG_LABEL_MAX = 30;

/** one ion of the top strip drawn for a borrowed identification (3.9 amendment):
 * a tick and optional short text at its calculated m/z, not tied to any peak */
export interface PaneStripIon {
  mz: number;
  type: "a" | "b" | "y" | "other";
  pos: number;
  charge: number;
  name?: string;
  color?: string;
  labelColor?: string;
}

/** one peptide of the DIA list under the title (3.11): label, charge, matched ion
 * count, and whether it is the active (labelling) identification */
export interface PaneFragRow {
  label: string;
  charge: number;
  ions: number;
  active: boolean;
}

export interface PaneInfo {
  title: string;
  subtitle?: string;
  /** the ions matched to peaks of the (single or merged) shown spectrum (3.7);
   * absent = no fragment labels: normal stems and m/z labels */
  ions?: PaneIonLabel[];
  /** the borrowed identification's ions as a top strip (3.9 amendment; merged
   * selections and overlays - not the plotted spectra's own ions) */
  strip?: PaneStripIon[];
  /** the DIA peptide drop-down under the title (3.11); choosing entry `i` calls
   * onFragPick(i) (the placeholder calls it with -1), making that peptide the labelling one */
  fragList?: { rows: PaneFragRow[] };
  /** when set, a warning icon follows the title with this tooltip (3.9 amendment) */
  warning?: string;
  /** show the Overlay/Merged toggle (a multi-spectrum selection) even when
      the merged view draws a single series (the button must not disappear,
      or the mode cannot be changed back) */
  modeVisible?: boolean;
  /** identity of the shown selection: re-showing the same key (the
      Overlay/Merged toggle repaints the pane) keeps the current zoom; a new
      key resets it. Omitted = always reset. */
  key?: string;
  /** the full m/z range, when it is not the shown spectra's own (views to be compared) */
  mzRange?: [number, number];
}

export type PaneMode = "overlay" | "average";

export interface PaneHandle {
  show(spectra: PaneSpectrum[], info: PaneInfo): void;
  clear(): void;
  resize(): void;
  /** current m/z view (null = auto/full); used by tests */
  domainView(): [number, number] | null;
  /** the ion labels the last draw produced (CSS x), for e2e checks */
  debugIonLabels(): { text: string; x: number; color: string; peak: number }[];
  setMerge(info: MergeInfo | null): void;
}

const SERIES_COLORS = [
  "#d9480f",
  "#1864ab",
  "#2b8a3e",
  "#862e9c",
  "#e67700",
  "#0b7285",
  "#a61e4d",
  "#5f3dc4",
];

/** CSS-pixel plot margins: left 46, right 8 (match draw()'s dpr-scaled values). */
const ML_CSS = 46;
const MR_CSS = 8;

function toMzCss(cssX: number, cssWidth: number, x0: number, x1: number): number {
  return x0 + ((cssX - ML_CSS) / (cssWidth - ML_CSS - MR_CSS)) * (x1 - x0);
}

function enableDragScroll(el: HTMLElement): void {
  let dragging = false;
  let startX = 0;
  let startScroll = 0;
  el.addEventListener("pointerdown", (ev: PointerEvent) => {
    if (ev.button !== 0 || el.scrollWidth <= el.clientWidth) return;
    dragging = true;
    startX = ev.clientX;
    startScroll = el.scrollLeft;
    el.setPointerCapture(ev.pointerId);
    el.classList.add("drag-scrolling");
  });
  el.addEventListener("pointermove", (ev: PointerEvent) => {
    if (!dragging) return;
    el.scrollLeft = startScroll - (ev.clientX - startX);
  });
  const end = (ev: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    el.releasePointerCapture(ev.pointerId);
    el.classList.remove("drag-scrolling");
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v === "" ? fallback : v;
}

/** 1/2/5 step candidates with >= 5 labels across the span (1.7). */
export function axisStep(span: number, minLabels = 5): number {
  const target = span / Math.max(2, minLabels);
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(target, 1e-12))));
  for (const m of [1, 2, 5, 10]) {
    if (mag * m >= target) return mag * m;
  }
  return mag * 10;
}

/** Shift+wheel height stretch limit */
export const Y_ZOOM_MAX = 1000;
/** peaks drawn lower than this share of the plot height get no m/z label */
export const LABEL_MIN_REL = 0.02;

/** an axis percentage: whole numbers from 10 up, then enough digits to tell steps apart */
export function pctLabel(v: number): string {
  if (v >= 10) return v.toFixed(0);
  if (v >= 1) return v.toFixed(1);
  return v.toPrecision(2);
}

/**
 * Which peaks get an m/z label: those in [lo, hi] (px), tallest first, each at least
 * `minSep` px from the labels already chosen, at most `max`; peaks drawn lower than `minRel`
 * of the plot height (`rel`: height as a share of the plot, may exceed 1 when clipped) get none.
 */
export function chooseLabels(
  px: ArrayLike<number>,
  rel: ArrayLike<number>,
  lo: number,
  hi: number,
  minSep: number,
  max: number,
  minRel: number,
): number[] {
  const cand: number[] = [];
  for (let i = 0; i < px.length; i++) if (px[i] >= lo && px[i] <= hi && rel[i] >= minRel) cand.push(i);
  cand.sort((a, b) => rel[b] - rel[a]);
  const out: number[] = [];
  for (const i of cand) {
    if (out.length >= max) break;
    if (out.some((j) => Math.abs(px[j] - px[i]) < minSep)) continue;
    out.push(i);
  }
  return out;
}

export function attachSpectrumPane(
  root: HTMLElement,
  ctx: {
    mode: PaneMode;
    onMode: (m: PaneMode) => void;
    /** add (+n) or remove (-n) spectra on one side of the merge */
    onMerge?: (side: "before" | "after", delta: number) => void;
    onMergeReset?: () => void;
    /** a DIA peptide was chosen from the drop-down (3.11); -1 = the placeholder */
    onFragPick?: (index: number) => void;
    onClose?: () => void;
  },
): PaneHandle {
  const titleEl = document.createElement("div");
  titleEl.className = "ms2-title";
  const titleText = document.createElement("span");
  const warnEl = document.createElement("span"); // borrowed-identification warning (3.9 amendment)
  warnEl.className = "ms2-warn";
  warnEl.textContent = "⚠";
  warnEl.hidden = true;
  titleEl.append(titleText, warnEl);
  const subEl = document.createElement("div");
  subEl.className = "ms2-sub";
  // DIA peptide list (3.11): a drop-down so the choice costs one line of the pane
  // (user, 2026-12-02); option 0 is the placeholder, option i+1 is entry i;
  // picking the placeholder clears the labelling peptide (onFragPick(-1))
  const fragEl = document.createElement("select");
  fragEl.className = "frag-select";
  fragEl.hidden = true;
  fragEl.title = "Identifications in this window and at this time, best-explaining first (3.11)";
  fragEl.addEventListener("change", () => ctx.onFragPick?.(fragEl.selectedIndex - 1));
  const modeBtn = document.createElement("button");
  modeBtn.type = "button";
  modeBtn.className = "ms2-mode";
  const canvas = document.createElement("canvas");
  canvas.className = "ms2-canvas";
  const tip = document.createElement("div");
  tip.className = "ms2-tip";
  tip.hidden = true;
  const mergeEl = document.createElement("div");
  mergeEl.className = "ms2-merge";
  mergeEl.hidden = true;
  const mkBtn = (text: string, title: string, on: (shift: boolean) => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.title = title;
    b.addEventListener("click", (ev) => on(ev.shiftKey));
    return b;
  };
  const addBefore = mkBtn("\u25c0 earlier", "Merge one more earlier spectrum (Shift+click: 5; key Shift+[)", (s) =>
    ctx.onMerge?.("before", s ? 5 : 1),
  );
  const subBefore = mkBtn("\u2212", "Remove the earliest merged spectrum", () => ctx.onMerge?.("before", -1));
  const mergeLabel = document.createElement("span");
  mergeLabel.className = "ms2-merge-label";
  const subAfter = mkBtn("\u2212", "Remove the latest merged spectrum", () => ctx.onMerge?.("after", -1));
  const addAfter = mkBtn("later \u25b6", "Merge one more later spectrum (Shift+click: 5; key Shift+])", (s) =>
    ctx.onMerge?.("after", s ? 5 : 1),
  );
  const resetBtn = mkBtn("reset", "Back to the selected spectrum only", () => ctx.onMergeReset?.());
  const closeBtn = mkBtn("\u00d7", "Close the spectrum pane", () => ctx.onClose?.());
  mergeEl.append(addBefore, subBefore, mergeLabel, subAfter, addAfter, resetBtn, closeBtn);
  root.append(titleEl, subEl, fragEl, mergeEl, modeBtn, canvas, tip);
  enableDragScroll(titleEl);
  enableDragScroll(subEl);

  let spectra: PaneSpectrum[] = [];
  let domain: [number, number] | null = null; // m/z view; null = auto
  let yZoom = 1; // Shift+wheel height stretch: 100 % / yZoom fills the plot; taller peaks clip
  let lastKey: string | null = null;
  let mzRange: [number, number] | null = null;
  let drag: { x0: number; x1: number } | null = null;
  let lastTap = 0;
  // fragment labels for the shown spectrum (3.7); null = none
  let ionLabelByPeak: Map<number, PaneIonLabel> | null = null;
  let drawnIonLabels: { text: string; x: number; color: string; peak: number }[] = [];
  // borrowed identification strip (3.9 amendment); null = none
  let strip: PaneStripIon[] | null = null;

  function fullDomain(): [number, number] {
    let lo = mzRange ? mzRange[0] : Infinity;
    let hi = mzRange ? mzRange[1] : -Infinity;
    for (const sp of mzRange ? [] : spectra) {
      if (sp.mz.length === 0) continue;
      lo = Math.min(lo, sp.mz[0]);
      hi = Math.max(hi, sp.mz[sp.mz.length - 1]);
      for (let i = 0; i < sp.mz.length; i++) {
        if (sp.mz[i] < lo) lo = sp.mz[i];
        if (sp.mz[i] > hi) hi = sp.mz[i];
      }
    }
    if (!Number.isFinite(lo) || hi <= lo) return [0, 1];
    const pad = (hi - lo) * 0.03;
    return [lo - pad, hi + pad];
  }

  /** the intensity drawn as 100 % */
  function fullIntensity(): number {
    let yMax = 0;
    for (const sp of spectra) {
      for (let i = 0; i < sp.intensity.length; i++) yMax = Math.max(yMax, sp.intensity[i]);
    }
    return yMax > 0 ? yMax : 1;
  }

  function resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === 0 || h === 0) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    draw();
  }
  // keep the canvas bitmap in step with the CSS box - pane-divider drags, window
  // resizes and panel toggles all change it; a stale bitmap is scaled by the browser
  // and the drawn text stretches with it (user, 2026-12-01)
  new ResizeObserver(() => resize()).observe(canvas);

  function draw(): void {
    const w = canvas.width;
    const h = canvas.height;
    if (w === 0 || h === 0) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    const bg = cssVar("--bg", "#e6e7e9");
    const ink = cssVar("--ink", "#22262b");
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    if (spectra.length === 0) return;
    const [x0, x1] = domain ?? fullDomain();
    const yMax = fullIntensity();
    const dpr = window.devicePixelRatio || 1;
    const mL = ML_CSS * dpr;
    const mR = MR_CSS * dpr;
    drawnIonLabels = [];
    const stripH = strip !== null && strip.length > 0 ? 20 * dpr : 0; // borrowed-ion strip band (3.9 amendment)
    // one line above a 100 % peak for an m/z label, a second line while ion labels
    // stack under them (user, 2026-12-01: print the m/z above the ion label)
    const labelled = ionLabelByPeak !== null && spectra.length === 1;
    const mT = (20 + (labelled ? 13 : 0)) * dpr + stripH;
    const mB = 22 * dpr;
    const pw = w - mL - mR;
    const ph = h - mT - mB;
    const X = (mz: number): number => mL + ((mz - x0) / (x1 - x0)) * pw;
    const Y = (rel: number): number => mT + ph - rel * ph;
    const H = (rel: number): number => Y(Math.min(1, rel * yZoom)); // a peak's top, clipped at the plot top
    // axes
    g.strokeStyle = ink;
    g.lineWidth = 1 * dpr;
    g.globalAlpha = 0.55;
    g.beginPath();
    g.moveTo(mL, mT);
    g.lineTo(mL, mT + ph);
    g.lineTo(mL + pw, mT + ph);
    g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = ink;
    g.font = `${11 * dpr}px monospace`;
    // roughly double the old ~5 labels, capped by the plot width so the
    // labels (up to ~6 chars at zoom) cannot collide
    const xStep = axisStep(x1 - x0, Math.max(4, Math.min(14, Math.floor(pw / dpr / 46))));
    for (let v = Math.ceil(x0 / xStep) * xStep; v <= x1; v += xStep) {
      const px = X(v);
      // a small tab below the axis instead of a gridline across the plot, so
      // the ticks cannot be mistaken for (or wash out) spectrum stems
      g.globalAlpha = 0.55;
      g.beginPath();
      g.moveTo(px, mT + ph);
      g.lineTo(px, mT + ph + 5 * dpr);
      g.stroke();
      g.globalAlpha = 1;
      const label = xStep >= 1 ? v.toFixed(0) : v.toFixed(Math.min(4, -Math.floor(Math.log10(xStep))));
      g.textAlign = "center";
      g.fillText(label, px, mT + ph + 15 * dpr);
    }
    for (let p = 0; p <= 100; p += 25) {
      const py = Y(p / 100);
      g.textAlign = "right";
      g.fillText(`${pctLabel(p / yZoom)}%`, mL - 5 * dpr, py + 4 * dpr);
    }
    if (yZoom > 1) {
      g.textAlign = "left";
      g.fillText(`height \u00d7${yZoom < 10 ? yZoom.toFixed(1) : yZoom.toFixed(0)}`, mL + 6 * dpr, mT + 10 * dpr);
    }
    // borrowed identification (3.9 amendment): a tick per ion at its calculated m/z,
    // short text where they do not collide (chooseLabels again, all on one line)
    if (strip !== null && stripH > 0) {
      g.textAlign = "center";
      const pxs = strip.map((s) => X(s.mz));
      const rels = strip.map(() => 1);
      const sep = 38 * dpr;
      const chosen = new Set(chooseLabels(pxs, rels, mL, mL + pw, sep, Math.max(1, Math.floor(pw / sep)), 0));
      for (let i = 0; i < strip.length; i++) {
        const s = strip[i];
        const px = pxs[i];
        if (px < mL - 1 || px > mL + pw + 1) continue;
        g.strokeStyle = ionPeakColor(s);
        g.globalAlpha = 0.85;
        g.beginPath();
        g.moveTo(px, mT - 2 * dpr);
        g.lineTo(px, mT - 9 * dpr);
        g.stroke();
        g.globalAlpha = 1;
        if (chosen.has(i)) {
          const text = ionLabelText(s);
          const color = ionTextColor(s);
          g.fillStyle = color;
          g.fillText(text, px, mT - 10 * dpr);
          drawnIonLabels.push({ text, x: px / dpr, color, peak: -1 });
        }
      }
      g.fillStyle = ink;
    }
    // spectra; while ion labels are shown (single spectrum, 3.7), a matched peak takes
    // its ion's colour and peaks no ion matched are drawn in the ink colour at 40 %
    // opacity (the host application draws them light grey), so only ions carry colour
    const dimUnmatched = labelled ? ionLabelByPeak : null;
    for (let s = 0; s < spectra.length; s++) {
      const sp = spectra[s];
      const seriesColor = sp.color ?? SERIES_COLORS[s % SERIES_COLORS.length];
      const peakColor = (i: number): string => {
        const ion = dimUnmatched?.get(i);
        return ion === undefined ? ink : ionPeakColor(ion);
      };
      // unmatched peaks first, matched ones last: a neighbour never covers an ion's colour
      const labelledOrder = (): number[] => {
        const out: number[] = [];
        for (let i = 0; i < sp.mz.length; i++) if (!dimUnmatched!.has(i)) out.push(i);
        for (const i of dimUnmatched!.keys()) out.push(i);
        return out;
      };
      g.strokeStyle = seriesColor;
      g.lineWidth = 1.4 * dpr;
      g.beginPath();
      if (sp.centroid && sp.fraction) {
        // merged: peaks present in few of the spectra are drawn fainter; the
        // 0.45 floor keeps them clearly darker than the 0.25 gridlines
        g.stroke();
        const order = dimUnmatched ? labelledOrder() : sp.mz.keys();
        for (const i of order) {
          const px = X(sp.mz[i]);
          if (px < mL - 1 || px > mL + pw + 1) continue;
          g.globalAlpha = (0.45 + 0.55 * sp.fraction[i]) * (dimUnmatched && !dimUnmatched.has(i) ? 0.4 : 1);
          if (dimUnmatched) g.strokeStyle = peakColor(i);
          g.beginPath();
          g.moveTo(px, Y(0));
          g.lineTo(px, H(sp.intensity[i] / yMax));
          g.stroke();
        }
        g.globalAlpha = 1;
        g.beginPath();
      } else if (sp.centroid) {
        if (dimUnmatched) {
          // one stroke per peak: unmatched ones carry a different alpha
          for (const i of labelledOrder()) {
            const px = X(sp.mz[i]);
            if (px < mL - 1 || px > mL + pw + 1) continue;
            g.globalAlpha = dimUnmatched.has(i) ? 1 : 0.4;
            g.strokeStyle = peakColor(i);
            g.beginPath();
            g.moveTo(px, Y(0));
            g.lineTo(px, H(sp.intensity[i] / yMax));
            g.stroke();
          }
          g.globalAlpha = 1;
          g.beginPath();
        } else {
          for (let i = 0; i < sp.mz.length; i++) {
            const px = X(sp.mz[i]);
            if (px < mL - 1 || px > mL + pw + 1) continue;
            g.moveTo(px, Y(0));
            g.lineTo(px, H(sp.intensity[i] / yMax));
          }
        }
      } else {
        for (let i = 0; i < sp.mz.length; i++) {
          const px = X(sp.mz[i]);
          const py = H(sp.intensity[i] / yMax);
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
      }
      g.stroke();
    }
    // m/z labels on the tallest peaks in view, as many as fit without overlapping (single
    // spectrum only): zooming in, or a wider pane, shows more (user, 2026-11-27)
    if (spectra.length === 1) {
      const sp = spectra[0];
      const decimals = x1 - x0 < 5 ? 3 : 2;
      const xs = Array.from(sp.mz, (v) => X(v));
      const rel = Array.from(sp.intensity, (v) => (v / yMax) * yZoom); // as drawn, before clipping: ranks clipped peaks too
      const minSep = (decimals === 3 ? 44 : 38) * dpr;
      const max = Math.max(10, Math.floor(pw / (44 * dpr)));
      g.textAlign = "center";
      // footprints of the ion labels drawn below: an m/z label whose box crosses one
      // moves to the line above it instead of being dropped (user, 2026-12-01)
      const ionSpans: { x: number; hw: number; y: number }[] = [];
      if (dimUnmatched) {
        // ion labels (3.7): at most 30 matched peaks, most intense first, none
        // overlapping (the separation logic of chooseLabels, over the matched subset)
        const peaks = [...dimUnmatched.keys()];
        const pxs = peaks.map((p) => xs[p]);
        const rels = peaks.map((p) => rel[p]);
        for (const pick of chooseLabels(pxs, rels, mL, mL + pw, minSep, FRAG_LABEL_MAX, LABEL_MIN_REL)) {
          const peak = peaks[pick];
          const ion = dimUnmatched.get(peak)!;
          const text = ionLabelText(ion);
          const color = ionTextColor(ion);
          const baseY = Math.max(mT - 4 * dpr, H(sp.intensity[peak] / yMax) - 4 * dpr);
          g.fillStyle = color;
          g.fillText(text, xs[peak], baseY);
          ionSpans.push({ x: xs[peak], hw: g.measureText(text).width / 2 + 2 * dpr, y: baseY });
          drawnIonLabels.push({ text, x: xs[peak] / dpr, color, peak });
        }
        g.fillStyle = ink;
      }
      for (const i of chooseLabels(xs, rel, mL, mL + pw, minSep, max, LABEL_MIN_REL)) {
        const label = sp.mz[i].toFixed(decimals);
        const half = g.measureText(label).width / 2 + 2 * dpr;
        let y = Math.max(mT - 4 * dpr, H(sp.intensity[i] / yMax) - 4 * dpr);
        // an ion label in the way (on this peak or a neighbour): print the m/z one
        // line above it (user, 2026-12-01); mT keeps that line inside the canvas
        const hits = ionSpans.filter((s) => Math.abs(s.x - xs[i]) < s.hw + half);
        if (hits.length > 0) y = Math.min(...hits.map((s) => s.y)) - 13 * dpr;
        g.fillText(label, xs[i], y);
      }
    }
    // drag rectangle
    if (drag) {
      g.globalAlpha = 0.18;
      g.fillStyle = ink;
      g.fillRect(Math.min(drag.x0, drag.x1), mT, Math.abs(drag.x1 - drag.x0), ph);
      g.globalAlpha = 1;
    }
  }

  function canvasX(ev: PointerEvent): number {
    return (ev.clientX - canvas.getBoundingClientRect().left) * (window.devicePixelRatio || 1);
  }

  canvas.addEventListener("pointerdown", (ev) => {
    drag = { x0: canvasX(ev), x1: canvasX(ev) };
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener("pointermove", (ev) => {
    const px = canvasX(ev);
    if (drag) {
      drag.x1 = px;
      draw();
      return;
    }
    if (spectra.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const cssX = ev.clientX - rect.left;
    const [x0, x1] = domain ?? fullDomain();
    const mz = toMzCss(cssX, rect.width, x0, x1);
    const yMax = fullIntensity();
    let shown: PaneSpectrum | null = null;
    let k = -1;
    let bestD = Infinity;
    for (const sp of spectra) {
      for (let i = 0; i < sp.mz.length; i++) {
        const d = Math.abs(sp.mz[i] - mz);
        if (d < bestD) {
          bestD = d;
          shown = sp;
          k = i;
        }
      }
    }
    if (shown && k >= 0) {
      tip.hidden = false;
      tip.style.left = `${cssX + 10}px`;
      tip.style.top = `${ev.clientY - rect.top + 10}px`;
      // a matched peak: the ion, its calculated m/z and the error in ppm (3.7)
      const ion = spectra.length === 1 ? ionLabelByPeak?.get(k) : undefined;
      tip.textContent = ion
        ? `${ionLabelText(ion)}  calc ${ion.ionMz.toFixed(4)} \u00b7 ${ion.ppm >= 0 ? "+" : ""}${ion.ppm.toFixed(1)} ppm`
        : `${shown.mz[k].toFixed(4)} \u00b7 ${((shown.intensity[k] / yMax) * 100).toFixed(1)}%`;
    } else tip.hidden = true;
  });
  canvas.addEventListener("pointerup", (ev) => {
    if (!drag) return;
    const [x0, x1] = domain ?? fullDomain();
    const rect = canvas.getBoundingClientRect();
    const a = drag.x0 / (window.devicePixelRatio || 1);
    const b = drag.x1 / (window.devicePixelRatio || 1);
    drag = null;
    if (Math.abs(b - a) > 6) {
      const mzA = toMzCss(Math.min(a, b), rect.width, x0, x1);
      const mzB = toMzCss(Math.max(a, b), rect.width, x0, x1);
      if (mzB > mzA) {
        domain = [mzA, mzB];
        draw();
      }
    } else {
      // a tap: double-tap resets the zoom on touch
      const now = Date.now();
      if (now - lastTap < 350) {
        domain = null;
        yZoom = 1;
        draw();
      }
      lastTap = now;
    }
    void ev;
  });
  canvas.addEventListener("pointerleave", () => {
    tip.hidden = true;
  });
  canvas.addEventListener("dblclick", () => {
    domain = null;
    yZoom = 1;
    draw();
  });
  // wheel zooms the m/z axis about the cursor (camera-like exponential step);
  // zooming out past the full domain returns to auto, as dbl-click does.
  canvas.addEventListener("wheel", (ev) => {
    // Shift+wheel stretches the height, so small peaks can be seen (user, 2026-11-27).
    // Chrome sends Shift+wheel as a horizontal scroll: deltaX then carries the wheel.
    if (ev.shiftKey) {
      const d = ev.deltaY !== 0 ? ev.deltaY : ev.deltaX;
      if (spectra.length === 0 || d === 0) return;
      ev.preventDefault();
      yZoom = Math.min(Y_ZOOM_MAX, Math.max(1, yZoom * Math.exp(-d * 0.0015)));
      draw();
      return;
    }
    if (spectra.length === 0 || ev.deltaY === 0) return;
    ev.preventDefault();
    const [x0, x1] = domain ?? fullDomain();
    const rect = canvas.getBoundingClientRect();
    const mz = toMzCss(ev.clientX - rect.left, rect.width, x0, x1);
    const f = Math.exp(ev.deltaY * 0.0015);
    const full = fullDomain();
    if (f > 1 && (x1 - x0) * f >= full[1] - full[0]) {
      domain = null;
    } else if ((x1 - x0) * f > (full[1] - full[0]) * 1e-6) {
      domain = [mz - (mz - x0) * f, mz + (x1 - mz) * f];
    }
    draw();
  }, { passive: false });

  modeBtn.addEventListener("click", () => {
    const next: PaneMode = ctx.mode === "overlay" ? "average" : "overlay";
    ctx.mode = next;
    ctx.onMode(next);
    modeBtn.textContent = next === "overlay" ? "Overlay" : "Merged";
  });

  return {
    show(sp, info) {
      spectra = sp;
      if (info.key === undefined || info.key !== lastKey) {
        domain = null;
        yZoom = 1;
      }
      lastKey = info.key ?? null;
      mzRange = info.mzRange ?? null;
      ionLabelByPeak = info.ions ? new Map(info.ions.map((l) => [l.peak, l])) : null;
      strip = info.strip && info.strip.length > 0 ? info.strip : null;
      drawnIonLabels = [];
      titleText.textContent = info.title;
      warnEl.hidden = info.warning === undefined;
      warnEl.title = info.warning ?? "";
      subEl.textContent = info.subtitle ?? "";
      fragEl.replaceChildren();
      if (info.fragList && info.fragList.rows.length > 0) {
        const ph = document.createElement("option");
        ph.value = "";
        ph.textContent = "label the spectrum with a peptide…";
        fragEl.append(ph);
        info.fragList.rows.forEach((r, i) => {
          const item = document.createElement("option");
          item.value = String(i);
          item.textContent = `${r.label}${r.charge > 0 ? ` ${r.charge}+` : ""}  ·  ${r.ions} ions`;
          fragEl.append(item);
        });
        const active = info.fragList.rows.findIndex((r) => r.active);
        fragEl.selectedIndex = active >= 0 ? active + 1 : 0;
        fragEl.hidden = false;
      } else fragEl.hidden = true;
      modeBtn.hidden = info.modeVisible !== true;
      modeBtn.textContent = ctx.mode === "overlay" ? "Overlay" : "Merged";
      resize();
    },
    clear() {
      spectra = [];
      domain = null;
      yZoom = 1;
      lastKey = null;
      mzRange = null;
      ionLabelByPeak = null;
      strip = null;
      drawnIonLabels = [];
      titleText.textContent = "";
      warnEl.hidden = true;
      warnEl.title = "";
      subEl.textContent = "";
      fragEl.hidden = true;
      fragEl.replaceChildren();
      modeBtn.hidden = true;
      tip.hidden = true;
      mergeEl.hidden = true;
      draw();
    },
    domainView: () => domain,
    debugIonLabels: () => drawnIonLabels.map((d) => ({ ...d })),
    resize,
    setMerge(info) {
      const was = mergeEl.hidden;
      mergeEl.hidden = info === null;
      const showMerge = info !== null && info.label !== "";
      for (const b of [addBefore, subBefore, mergeLabel, subAfter, addAfter, resetBtn]) b.hidden = !showMerge;
      if (info) {
        mergeLabel.textContent = info.label;
        addBefore.disabled = info.moreBefore <= 0;
        addAfter.disabled = info.moreAfter <= 0;
        subBefore.disabled = info.before <= 0;
        subAfter.disabled = info.after <= 0;
        resetBtn.disabled = info.before + info.after === 0;
      }
      if (was !== mergeEl.hidden) resize();
    },
  };
}
