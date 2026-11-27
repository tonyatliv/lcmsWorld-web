// MS2 view 1.7: the spectrum pane (Canvas 2D). attachSpectrumPane(root, ctx):
// root is the #ms2pane element; draws sticks (centroid) or a polyline
// (profile) with m/z and relative-intensity axes, drag zoom, dbl-click reset,
// hover tooltip and labels for the ten most intense peaks.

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

export interface PaneInfo {
  title: string;
  subtitle?: string;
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

export function attachSpectrumPane(
  root: HTMLElement,
  ctx: {
    mode: PaneMode;
    onMode: (m: PaneMode) => void;
    /** add (+n) or remove (-n) spectra on one side of the merge */
    onMerge?: (side: "before" | "after", delta: number) => void;
    onMergeReset?: () => void;
    onClose?: () => void;
  },
): PaneHandle {
  const titleEl = document.createElement("div");
  titleEl.className = "ms2-title";
  const subEl = document.createElement("div");
  subEl.className = "ms2-sub";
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
  root.append(titleEl, subEl, mergeEl, modeBtn, canvas, tip);
  enableDragScroll(titleEl);
  enableDragScroll(subEl);

  let spectra: PaneSpectrum[] = [];
  let domain: [number, number] | null = null; // m/z view; null = auto
  let lastKey: string | null = null;
  let mzRange: [number, number] | null = null;
  let drag: { x0: number; x1: number } | null = null;
  let lastTap = 0;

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
    const mT = 20 * dpr; // room for an m/z label above a 100 % peak
    const mB = 22 * dpr;
    const pw = w - mL - mR;
    const ph = h - mT - mB;
    const X = (mz: number): number => mL + ((mz - x0) / (x1 - x0)) * pw;
    const Y = (rel: number): number => mT + ph - rel * ph;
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
      g.fillText(`${p}%`, mL - 5 * dpr, py + 4 * dpr);
    }
    // spectra
    for (let s = 0; s < spectra.length; s++) {
      const sp = spectra[s];
      g.strokeStyle = sp.color ?? SERIES_COLORS[s % SERIES_COLORS.length];
      g.lineWidth = 1.4 * dpr;
      g.beginPath();
      if (sp.centroid && sp.fraction) {
        // merged: peaks present in few of the spectra are drawn fainter; the
        // 0.45 floor keeps them clearly darker than the 0.25 gridlines
        g.stroke();
        for (let i = 0; i < sp.mz.length; i++) {
          const px = X(sp.mz[i]);
          if (px < mL - 1 || px > mL + pw + 1) continue;
          g.globalAlpha = 0.45 + 0.55 * sp.fraction[i];
          g.beginPath();
          g.moveTo(px, Y(0));
          g.lineTo(px, Y(sp.intensity[i] / yMax));
          g.stroke();
        }
        g.globalAlpha = 1;
        g.beginPath();
      } else if (sp.centroid) {
        for (let i = 0; i < sp.mz.length; i++) {
          const px = X(sp.mz[i]);
          if (px < mL - 1 || px > mL + pw + 1) continue;
          g.moveTo(px, Y(0));
          g.lineTo(px, Y(sp.intensity[i] / yMax));
        }
      } else {
        for (let i = 0; i < sp.mz.length; i++) {
          const px = X(sp.mz[i]);
          const py = Y(sp.intensity[i] / yMax);
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
      }
      g.stroke();
    }
    // ten most intense peak labels, no overlap (single spectrum only)
    if (spectra.length === 1) {
      const sp = spectra[0];
      const order = Array.from(sp.mz.keys()).sort(
        (a, b) => sp.intensity[b] - sp.intensity[a],
      );
      const placed: number[] = [];
      g.textAlign = "center";
      for (const i of order.slice(0, 10)) {
        const px = X(sp.mz[i]);
        if (px < mL || px > mL + pw) continue;
        if (placed.some((q) => Math.abs(q - px) < 38 * dpr)) continue;
        placed.push(px);
        g.fillText(sp.mz[i].toFixed(2), px, Y(sp.intensity[i] / yMax) - 4 * dpr);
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
      tip.textContent = `${shown.mz[k].toFixed(4)} \u00b7 ${((shown.intensity[k] / yMax) * 100).toFixed(1)}%`;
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
    draw();
  });
  // wheel zooms the m/z axis about the cursor (camera-like exponential step);
  // zooming out past the full domain returns to auto, as dbl-click does.
  canvas.addEventListener("wheel", (ev) => {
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
      if (info.key === undefined || info.key !== lastKey) domain = null;
      lastKey = info.key ?? null;
      mzRange = info.mzRange ?? null;
      titleEl.textContent = info.title;
      subEl.textContent = info.subtitle ?? "";
      modeBtn.hidden = info.modeVisible !== true;
      modeBtn.textContent = ctx.mode === "overlay" ? "Overlay" : "Merged";
      resize();
    },
    clear() {
      spectra = [];
      domain = null;
      lastKey = null;
      mzRange = null;
      titleEl.textContent = "";
      subEl.textContent = "";
      modeBtn.hidden = true;
      tip.hidden = true;
      mergeEl.hidden = true;
      draw();
    },
    domainView: () => domain,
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
