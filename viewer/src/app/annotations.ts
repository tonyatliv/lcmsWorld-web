// Annotation files (PLAN_ANNOTATIONS / PLAN_ANNOTATIONS2; PLAN_ORGANIZE O3e): loading
// an identification file, finding and storing companion files next to a .lcms, the
// Annotations panel, and flying the view to an annotation. Parsing, placing and drawing
// live in annotations/.

import { MAX_DISTANCE, MIN_DISTANCE } from "../camera/OrbitCamera.ts";
import { attachAnnotationPanel } from "../ui/annotationPanel.ts";
import {
  allCompanions,
  companionStoreName,
  companionUrls,
  looksLikeHtml,
  MAX_COMPANION_BYTES,
  pickCompanion,
} from "../annotations/companion.ts";
import { settings } from "../ui/settings.ts";
import { placeBySpectrum } from "../annotations/place.ts";
import { clampTarget } from "../coords.ts";
import { parseAnnotations, type Annotation } from "../annotations/parse.ts";
import { invalidateAnnotations } from "../annotations/draw.ts";
import { makeAnnotationSet } from "../annotations/selection.ts";
import { selectAnnotationSpectrum } from "./ms2pane.ts";
import { app, requestRender, showBanner, state, viewMeta } from "./state.ts";

export async function loadAnnotations(name: string, bytes: Uint8Array<ArrayBuffer>, auto = false): Promise<boolean> {
  if (!state.file) {
    if (!auto) showBanner("Open an .lcms file first, then load its annotations.");
    return false;
  }
  try {
    showBanner(`Loading annotations from ${name}\u2026`);
    await new Promise((r) => requestAnimationFrame(() => r(null))); // let the banner paint before the blocking parse
    const parsed = parseAnnotations(name, bytes, state.file.meta.rt_max);
    const m = state.file.meta;
    // MS2 view 1.5: IDs without RT are placed through SIDS / the MS2 index first
    let annotations = parsed.annotations;
    let otherRuns = 0;
    let unmatched = 0;
    if (annotations.some((a) => a.spectrumId !== undefined)) {
      const ids = await state.file.ids();
      const ms2d = await state.file.ms2();
      const res = placeBySpectrum(annotations, {
        sourceName: m.source.name,
        ids,
        ms2: ms2d?.index ?? null,
        scans: state.file.scans,
      });
      annotations = res.placed;
      otherRuns = res.otherRuns;
      unmatched = res.unmatched;
      parsed.warnings.push(...res.warnings);
    }
    const n = annotations.length;
    const insideList = annotations.filter((a) => Number.isFinite(a.mz) && Number.isFinite(a.rt) && a.mz >= m.mz_min && a.mz <= m.mz_max && a.rt >= m.rt_min && a.rt <= m.rt_max);
    const inside = insideList.length;
    if (inside === 0) {
      if (auto) showBanner(`Annotations: found ${name} next to the file but did not load it: none of its ${n} entries fall inside this file's range`);
      else showBanner(`Annotations: none of the ${n} entries fall inside this file's m/z and time range (RT read as ${parsed.rtUnit}).`);
      return false;
    }
    const outside = n - inside;
    invalidateAnnotations();
    state.annotations = {
      name,
      format: parsed.format,
      rtUnit: parsed.rtUnit,
      skipped: parsed.skipped,
      outside,
      set: makeAnnotationSet(insideList),
      filter: "",
    };
    let msg =
      `Annotations: ${n} ${auto ? `loaded automatically from ${name}` : `loaded from ${name}`} (${parsed.format}, RT in ${parsed.rtUnit}); ` +
      `${parsed.skipped} skipped; ${outside} outside this file's range.`;
    if (otherRuns > 0) msg += ` ${otherRuns} from other runs skipped.`;
    if (unmatched > 0) msg += ` ${unmatched} without a matching spectrum.`;
    if (parsed.warnings.length > 0) msg += " " + parsed.warnings.join("; ");
    if (!auto && state.storedName !== null) {
      // N6: keep a copy next to the stored .lcms so it loads again next time
      const keep = companionStoreName(state.storedName, name, parsed.format);
      if (keep !== null) {
        try {
          const dir = await navigator.storage.getDirectory();
          const names: string[] = [];
          for await (const [nm] of dir.entries()) names.push(nm);
          for (const old of allCompanions(state.storedName, names)) await dir.removeEntry(old);
          const fh = await dir.getFileHandle(keep, { create: true });
          const w = await fh.createWritable();
          await w.write(new Blob([bytes]));
          await w.close();
        } catch {
          msg += " (could not keep a copy with the stored file)";
        }
      }
    }
    showBanner(msg);
    app.infoRefresh?.();
    annotationPanelRefresh();
    requestRender();
    return true;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    showBanner(auto ? `Annotations: found ${name} next to the file but did not load it: ${reason}` : `Annotations: ${reason}`);
    return false;
  }
}

/** M2: read a dropped/picked annotation file and load it. */
export function loadAnnotationFile(f: File): void {
  void f.arrayBuffer().then((buf) => void loadAnnotations(f.name, new Uint8Array(buf)));
}

/** N6: look for an annotation file with the same root name next to a .lcms URL. */
export async function loadCompanionFromUrl(lcmsUrl: string, label: string): Promise<void> {
  if (!settings().autoAnnotations) return;
  const file = state.file;
  if (!file || state.label !== label) return; // the open failed: do not attach to another file
  for (const c of companionUrls(lcmsUrl)) {
    try {
      const resp = await fetch(c.url, { cache: "no-cache" });
      if (state.file !== file || state.annotations) return; // another file, or loaded by hand meanwhile
      if (!resp.ok) continue;
      const len = Number(resp.headers.get("content-length") ?? "0");
      if (len > MAX_COMPANION_BYTES) {
        void resp.body?.cancel();
        showBanner(`Annotations: ${c.name} is larger than ${MAX_COMPANION_BYTES / 2 ** 20} MB; load it with Annotations > Load annotations\u2026.`);
        continue;
      }
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (state.file !== file || state.annotations) return;
      if (bytes.length === 0 || bytes.length > MAX_COMPANION_BYTES || looksLikeHtml(bytes)) continue;
      if (await loadAnnotations(c.name, bytes, true)) return;
    } catch {
      // network error, CORS refusal, aborted: try the next name
    }
  }
}

/** N6: look for an annotation file with the same root name in the browser's stored files. */
export async function loadCompanionFromStore(storedName: string): Promise<void> {
  if (!settings().autoAnnotations) return;
  const file = state.file;
  if (!file || state.storedName !== storedName) return;
  try {
    const dir = await navigator.storage.getDirectory();
    let names: string[] = [];
    for await (const [n] of dir.entries()) names.push(n);
    for (;;) {
      const pick = pickCompanion(storedName, names);
      if (pick === null) return;
      names = names.filter((n) => n !== pick);
      const f = await (await dir.getFileHandle(pick)).getFile();
      if (state.file !== file || state.annotations) return;
      if (f.size === 0 || f.size > MAX_COMPANION_BYTES) continue;
      if (await loadAnnotations(pick, new Uint8Array(await f.arrayBuffer()), true)) return;
    }
  } catch {
    // storage unavailable: nothing to load
  }
}

/** N6: drop the stored companions of a stored .lcms (Clear annotations must not resurrect them). */
export async function removeStoredCompanions(storedName: string): Promise<void> {
  try {
    const dir = await navigator.storage.getDirectory();
    const names: string[] = [];
    for await (const [n] of dir.entries()) names.push(n);
    for (const c of allCompanions(storedName, names)) await dir.removeEntry(c);
  } catch {
    /* storage unavailable */
  }
}

/** M4: aim the view at an annotation (the double-click's target path) and zoom in. */
export function flyTo(a: Annotation): void {
  if (!state.file) return;
  // MS2 view 1.1 item 6: a placed identification also selects its spectrum
  if (a.spectrumIndex !== undefined) void selectAnnotationSpectrum(a.spectrumIndex);
  const c = clampTarget(a.mz, a.rt, viewMeta());
  state.target = { mz: c.mz, rt: c.rt };
  const wanted = Math.min(state.camera.distance, 0.15);
  state.camera.distanceTarget = Math.max(MIN_DISTANCE, Math.min(wanted, MAX_DISTANCE));
  requestRender();
}

type AnnotationPanel = ReturnType<typeof attachAnnotationPanel>;
let annPanel: AnnotationPanel | null = null;

/** N5: the non-modal Annotations panel, created once by main.ts at start-up. */
export function createAnnotationPanel(): AnnotationPanel {
  annPanel = attachAnnotationPanel(
    document.querySelector<HTMLElement>("#stage") ?? document.body,
    {
      get: () => (state.annotations ? { set: state.annotations.set, filter: state.annotations.filter } : null),
      setFilter: (text) => {
        if (state.annotations) state.annotations.filter = text;
      },
      merge: () => settings().mergeIdents,
      limit: () => settings().annotationLabels,
      changed: () => {
        invalidateAnnotations();
        requestRender();
      },
      flyTo,
    },
  );
  return annPanel;
}

/** N5: refresh the panel after annotations load / change / clear. */
export function annotationPanelRefresh(): void {
  if (!annPanel) throw new Error("annotationPanelRefresh before createAnnotationPanel");
  annPanel.refresh();
}

export async function loadAnnotationUrlParam(ann: string | null): Promise<void> {
  if (!ann) return;
  try {
    const abs = new URL(ann, window.location.href).href;
    const resp = await fetch(abs);
    if (!resp.ok) throw new Error(`fetch of ${abs} failed: HTTP ${resp.status}`);
    await loadAnnotations(ann, new Uint8Array(await resp.arrayBuffer()));
  } catch (e) {
    showBanner(`Annotations: ${e instanceof Error ? e.message : String(e)}`);
  }
}
