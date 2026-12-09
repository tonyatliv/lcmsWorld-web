// Annotation overlay drawing, moved out of main.ts (PLAN_ORGANIZE O2). The pool of
// DOM elements and the overlay cache key live here (they are only used by drawing);
// everything that changes over time (the open file's annotations, the camera, the
// projectors) is passed in per call, following the getter pattern - this module must
// not import main.ts.

import { type Annotation } from "./parse.ts";
import { layoutLabels, LABEL_GAP } from "./layout.ts";
import { drawList, type AnnotationSet } from "./selection.ts";
import { settings } from "../ui/settings.ts";

type Proj = (mz: number, rt: number, y: number) => [number, number] | null;
type TopFn = (mz: number, rt: number) => number | null;

export interface AnnDeps {
  annotations: null | { set: AnnotationSet };
  hasFile: boolean;
  /** gridResident + exactResident, or 0 when there is no cache (label heights change as tiles arrive). */
  residentTiles: number;
  camSig: string;
  canvas: HTMLCanvasElement | null;
  makeProjector: () => Proj | null;
  makeSurfaceTop: () => TopFn | null;
  flyTo: (a: Annotation) => void;
  /** the peptides picked in the fragment drop-down (user 2026-12-02): drawn as
   * annotations beside the best-`limit` set; recentVersion bumping repaints */
  recentPicks: () => Annotation[];
  recentVersion: () => number;
}

let annCharW: number | null = null; // cached width of one monospace character at 11px

/** N3: reuse the overlay DOM elements instead of rebuilding them every frame. */
const annPool: { dot: HTMLDivElement; stem: HTMLDivElement; lab: HTMLDivElement; ann: Annotation | null }[] = [];
let annKey = "";
/** the canvas a wheel over a label is passed on to (set by each drawAnnotations call) */
let wheelTarget: HTMLCanvasElement | null = null;

/** N3: force the next drawAnnotations() to repaint (cache key stale). */
export function invalidateAnnotations(): void {
  annKey = "";
}

function hideAnnPool(): void {
  for (const e of annPool) {
    e.dot.style.display = "none";
    e.stem.style.display = "none";
    e.lab.style.display = "none";
    e.ann = null;
  }
}

/** recent picks resolved to indices of the set/version they were computed for
 * (reference identity in the sorted list; ≤ 25 rows, done only on a cache miss) */
let forcedCache: { key: string; idx: number[] } | null = null;

/** M3: rebuild the DOM overlay of annotation dots, stems and labels. */
export function drawAnnotations(d: AnnDeps): void {
  const el = document.querySelector<HTMLElement>("#annotations");
  if (!el) return;
  wheelTarget = d.canvas;
  const a = d.annotations;
  if (!d.hasFile || !a || !settings().showAnnotations) {
    hideAnnPool();
    annKey = "";
    return;
  }
  // N3: skip the whole overlay when nothing it depends on has changed
  const s = settings();
  const key = [
    d.camSig,
    a.set.version,
    s.mergeIdents ? 1 : 0,
    s.annotationLabels,
    d.canvas?.clientWidth ?? 0,
    d.canvas?.clientHeight ?? 0,
    d.residentTiles, // label heights change as tiles arrive
    d.recentVersion(), // a new pick adds a forced annotation (user 2026-12-02)
  ].join("|");
  if (key === annKey) return;
  annKey = key;
  if (annCharW === null) {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return;
    ctx.font = "11px monospace";
    annCharW = ctx.measureText("M").width;
  }
  const charW = annCharW;
  const fkey = `${a.set.version}|${d.recentVersion()}`;
  if (!forcedCache || forcedCache.key !== fkey) {
    const fi: number[] = [];
    for (const p of d.recentPicks()) {
      const i = a.set.list.indexOf(p);
      if (i >= 0) fi.push(i);
    }
    forcedCache = { key: fkey, idx: fi };
  }
  const idx = drawList(a.set, s.mergeIdents, s.annotationLabels, forcedCache.idx);
  const drawn = idx.map((i) => a.set.list[i]);
  const proj = d.makeProjector();
  const top = d.makeSurfaceTop();
  if (!proj) {
    hideAnnPool();
    annKey = "";
    return;
  }
  const prio = new Set(forcedCache.idx.map((i) => a.set.list[i]));
  const placed = layoutLabels({
    annotations: drawn,
    filter: "", // the filter no longer affects drawing (N3)
    maxLabels: idx.length,
    viewW: d.canvas?.clientWidth ?? 0,
    viewH: d.canvas?.clientHeight ?? 0,
    projectGround: (mz, rt) => proj(mz, rt, 0),
    projectTop: (mz, rt) => proj(mz, rt, top?.(mz, rt) ?? 0),
    textWidth: (str) => str.length * charW,
    priority: (ann) => prio.has(ann), // recent picks head the placement and keep their dot
  });
  for (let k = 0; k < placed.length; k++) {
    const p = placed[k];
    let entry = annPool[k];
    if (!entry) {
      const dot = document.createElement("div");
      dot.className = "ann-dot";
      const stem = document.createElement("div");
      stem.className = "ann-stem";
      const lab = document.createElement("div");
      lab.className = "ann-label";
      el.append(dot, stem, lab);
      const e: (typeof annPool)[number] = { dot, stem, lab, ann: null };
      annPool.push(e);
      entry = e;
      lab.addEventListener("click", () => {
        if (entry.ann) d.flyTo(entry.ann);
      });
      // Labels take pointer events (for the click), so a wheel over one never reached
      // the canvas: pass it on, so zoom and Ctrl/Shift stretch work over labels too.
      lab.addEventListener(
        "wheel",
        (ev) => {
          ev.preventDefault(); // no page scroll / browser zoom
          wheelTarget?.dispatchEvent(new WheelEvent("wheel", ev));
        },
        { passive: false },
      );
    }
    const annotation = drawn[p.index];
    entry.dot.style.left = `${p.x}px`;
    entry.dot.style.top = `${p.y}px`;
    entry.stem.style.left = `${p.x}px`;
    entry.stem.style.top = `${p.y - LABEL_GAP}px`;
    entry.stem.style.height = `${LABEL_GAP}px`;
    entry.lab.style.left = `${p.bx}px`;
    entry.lab.style.top = `${p.by}px`;
    entry.lab.style.width = `${p.bw}px`;
    if (entry.ann !== annotation) {
      let title = `${annotation.label}\nm/z ${annotation.mz.toFixed(4)}  RT ${(annotation.rt / 60).toFixed(2)} min`;
      if (annotation.score !== null) title += `\nscore ${annotation.score}`;
      if (annotation.accession !== "") title += `\n${annotation.accession}`;
      if (annotation.mods !== "") title += `\n${annotation.mods}`;
      if (s.mergeIdents) {
        const g = a.set.groups[a.set.groupOf[idx[p.index]]];
        if (g.length > 1) title += `\n${g.length} identifications of this peptide`;
      }
      // a host colour (embed) replaces the stylesheet's red; "" restores it
      const c = annotation.color ?? "";
      entry.dot.style.background = c;
      entry.stem.style.background = c;
      entry.lab.style.borderColor = c;
      entry.lab.style.color = annotation.labelColor ?? "";
      entry.lab.textContent = annotation.label;
      entry.lab.title = title;
      entry.ann = annotation;
    }
    entry.dot.style.display = "";
    entry.stem.style.display = "";
    entry.lab.style.display = p.labelShown === false ? "none" : "";
  }
  for (let k = placed.length; k < annPool.length; k++) {
    const e = annPool[k];
    e.dot.style.display = "none";
    e.stem.style.display = "none";
    e.lab.style.display = "none";
    e.ann = null;
  }
}
