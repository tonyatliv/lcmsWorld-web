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
import { placeBySpectrum, runStem } from "../annotations/place.ts";
import { clampTarget } from "../coords.ts";
import { type Annotation } from "../annotations/parse.ts";
import { parseAnnotationsOffThread } from "../annotations/parseClient.ts";
import type { ParseInput } from "../annotations/parseWorker.ts";
import { isDiannHeader } from "../annotations/diann.ts";
import { invalidateAnnotations } from "../annotations/draw.ts";
import { makeAnnotationSet } from "../annotations/selection.ts";
import { refreshMs2Pane, selectAnnotationSpectrum, selectDiaSpectrum } from "./ms2pane.ts";
import { app, embed, requestRender, showBanner, state, viewMeta } from "./state.ts";
import { clearRecentPicks, noteRecentPick } from "./recents.ts";

/** R0: the parse running in the annotation worker, if any; opening or closing a file
 * (app/open.ts) cancels it. */
let parseAbort: AbortController | null = null;

export function cancelAnnotationParse(): void {
  parseAbort?.abort();
  parseAbort = null;
}

/** the input part of a parse request, as the different entry points provide it (R2) */
type LoadSource =
  | { kind: "bytes"; bytes: Uint8Array<ArrayBuffer> }
  | { kind: "file"; file: File }
  | { kind: "url"; url: string }
  | { kind: "stream"; stream: ReadableStream<Uint8Array>; bytesTotal: number | null };

async function loadAnnotationsFrom(name: string, src: LoadSource, auto = false): Promise<boolean> {
  if (!state.file) {
    if (!auto) showBanner("Open an .lcms file first, then load its annotations.");
    return false;
  }
  const file = state.file;
  // N6: the stored copy. Bytes loads snapshot them before the worker call transfers
  // them away; a streamed DIA-NN report comes back as the header + kept lines instead
  // (3.10: the stored copy is not the whole report).
  const storeBytesBlob = !auto && state.storedName !== null && src.kind === "bytes" ? new Blob([src.bytes]) : null;
  const keepLines = !auto && state.storedName !== null;
  const input: ParseInput = {
    ...src,
    name,
    runRtMaxSec: file.meta.rt_max,
    runStem: runStem(file.meta.source.name),
    keepCompanionLines: keepLines,
  } as ParseInput;
  parseAbort?.abort();
  const abort = new AbortController();
  parseAbort = abort;
  try {
    showBanner(`Loading annotations from ${name}\u2026`);
    const parsed = await parseAnnotationsOffThread(input, {
      signal: abort.signal,
      onProgress: (p) => {
        if (p.message) showBanner(p.message); // (3.10) "Reading DIA-NN report: ..." every 100 MB
      },
    });
    if (abort.signal.aborted) return false; // cancelled: another file was opened or this one closed
    const m = file.meta;
    // MS2 view 1.5: IDs without RT are placed through SIDS / the MS2 index first
    let annotations = parsed.annotations;
    let otherRuns = parsed.otherRuns ?? 0; // (3.10) DIA-NN rows of other runs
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
      otherRuns += res.otherRuns;
      unmatched = res.unmatched;
      parsed.warnings.push(...res.warnings);
    }
    if (abort.signal.aborted) return false; // cancelled while the spectra ids were read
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
    state.fragActive = null; // 3.11: a peptide of the previous set must not label the next
    clearRecentPicks(); // recent picks identify rows of the set they came from
    state.annotations = {
      name,
      format: parsed.format,
      rtUnit: parsed.rtUnit,
      skipped: parsed.skipped,
      outside,
      set: makeAnnotationSet(insideList),
      filter: "",
      fragTolerance: parsed.fragTolerance ?? null, // (3.4) used by the pane's ion labels (R5)
      fragIons: parsed.fragIons ?? null, // (R7, 3.8) rows keep their offsets into it
    };
    let msg =
      `Annotations: ${n} ${auto ? `loaded automatically from ${name}` : `loaded from ${name}`} (${parsed.format}, RT in ${parsed.rtUnit}); ` +
      `${parsed.skipped} skipped; ${outside} outside this file's range.`;
    if (otherRuns > 0) msg += ` ${otherRuns} from other runs skipped.`;
    if (unmatched > 0) msg += ` ${unmatched} without a matching spectrum.`;
    if (parsed.warnings.length > 0) msg += " " + parsed.warnings.join("; ");
    // R1 (3.1): rows that keep their label but get no fragment ions, counted per reason
    const ni = parsed.noIon;
    const niBits: string[] = [];
    if (ni.charge > 0) niBits.push(`charge ${ni.charge}`);
    if (ni.residue > 0) niBits.push(`residues ${ni.residue}`);
    if (ni.mod > 0) niBits.push(`modification masses ${ni.mod}`);
    if (niBits.length > 0) msg += ` Rows without fragment ions (unknown ${niBits.join(", ")}).`;
    const storeBlob = storeBytesBlob ?? (parsed.companionText !== undefined ? new Blob([parsed.companionText]) : null);
    if (storeBlob !== null && state.storedName !== null) {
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
          await w.write(storeBlob);
          await w.close();
        } catch {
          msg += " (could not keep a copy with the stored file)";
        }
      }
    }
    showBanner(msg);
    app.infoRefresh?.();
    annotationPanelRefresh();
    refreshMs2Pane(); // (3.6/3.7) a spectrum may now carry an identification and labels
    requestRender();
    return true;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    showBanner(auto ? `Annotations: found ${name} next to the file but did not load it: ${reason}` : `Annotations: ${reason}`);
    return false;
  } finally {
    if (parseAbort === abort) parseAbort = null;
  }
}

export function loadAnnotations(name: string, bytes: Uint8Array<ArrayBuffer>, auto = false): Promise<boolean> {
  return loadAnnotationsFrom(name, { kind: "bytes", bytes }, auto);
}

/** M2: read a dropped/picked annotation file and load it. A DIA-NN report (and a
 * .parquet, so its error is reported without reading it) goes to the worker as a
 * File: streamed, with no size limit (3.10). Other formats keep today's behaviour. */
export function loadAnnotationFile(f: File): void {
  void loadAnnotationFileAsync(f);
}

async function loadAnnotationFileAsync(f: File): Promise<void> {
  if (/\.parquet$/i.test(f.name)) {
    await loadAnnotationsFrom(f.name, { kind: "file", file: f });
    return;
  }
  const head = new TextDecoder("utf-8", { fatal: false }).decode(await f.slice(0, 512).arrayBuffer());
  if (isDiannHeader((head.split("\n", 1)[0] ?? "").replace(/\r$/, ""))) {
    await loadAnnotationsFrom(f.name, { kind: "file", file: f });
    return;
  }
  await loadAnnotations(f.name, new Uint8Array(await f.arrayBuffer()));
}

/** N6: look for an annotation file with the same root name next to a .lcms URL.
 * R2: the body is streamed to the parse worker, so a DIA-NN companion within the
 * 512 MB limit never becomes one byte array on the main thread. */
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
      // R2: stream the body to the worker (a DIA-NN report within the companion size
      // limit must not be held as bytes on the main thread). The first chunk is read
      // here only to keep today's silent skip of empty bodies and HTML error pages.
      if (!resp.body) continue;
      const reader = resp.body.getReader();
      const first = await reader.read();
      if (state.file !== file || state.annotations) {
        void reader.cancel();
        return;
      }
      if (first.done || !first.value || first.value.length === 0 || first.value.length > MAX_COMPANION_BYTES || looksLikeHtml(first.value)) {
        void reader.cancel();
        continue;
      }
      // hand the rest on (first chunk first) as a stream the worker can transfer-read
      let sentFirst = false;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!sentFirst) {
            sentFirst = true;
            controller.enqueue(first.value);
            return;
          }
          const r = await reader.read();
          if (r.done) controller.close();
          else if (r.value) controller.enqueue(r.value);
        },
        cancel: (reason) => reader.cancel(reason),
      });
      if (await loadAnnotationsFrom(c.name, { kind: "stream", stream, bytesTotal: len || null }, true)) return;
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

/** M4: aim the view at an annotation (the double-click's target path) and zoom in.
 * `how` names the route to the pane line: a clicked label, or a row of the recent
 * picks list (user, 2026-12-02). */
export function flyTo(a: Annotation, how: "label" | "recent" = "label"): void {
  if (!state.file) return;
  // 3.11 (DIA): the clicked identification becomes the pane's labelling peptide;
  // DIA-NN rows carry no spectrum ID, so its spectrum is the window that contains it
  if (state.ms2Avail && state.file.meta.ms2?.acquisition === "dia") {
    state.fragActive = { ann: a, how };
    noteRecentPick(a); // selecting an ID by any route joins the recent list (user 2026-12-02)
    if (a.spectrumIndex === undefined) selectDiaSpectrum(a);
  }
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
      // PLAN_EMBED 3.3: a panel row is a user choice, so it reports like a label click
      // (the hook lives on the call site, not in flyTo: the host's own `select` message
      // will fly the view through flyTo without echoing an annotationClicked back).
      flyTo: (a: Annotation) => {
        embed.hooks?.annotationClicked(a);
        flyTo(a);
      },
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
    // R2: the worker fetches and streams it (a ?ann= DIA-NN report has no size limit)
    await loadAnnotationsFrom(ann, { kind: "url", url: abs });
  } catch (e) {
    showBanner(`Annotations: ${e instanceof Error ? e.message : String(e)}`);
  }
}
