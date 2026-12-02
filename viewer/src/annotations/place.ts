import type { Annotation } from "./parse.ts";
import type { Ms2Index } from "../format/ms2.ts";
import type { ScanTable } from "../format/scans.ts";

/**
 * MS2 view 1.5: place identifications that carry a spectrum ID but no RT
 * (typical for mzIdentML from search engines that do not copy RT). Pure: the
 * caller supplies the SIDS map, the MS2 index and the SCAN table.
 */

export interface PlaceCtx {
  /** META.source.name of the open file */
  sourceName: string;
  /** SIDS: native spectrum ID -> spectrum_index (null when the file has none) */
  ids: Map<string, number> | null;
  /** null when the file has no M2IX */
  ms2: Ms2Index | null;
  scans: ScanTable;
}

export interface PlaceResult {
  placed: Annotation[];
  otherRuns: number;
  unmatched: number;
  warnings: string[];
}

/** file name without folders, extensions and a trailing -YYYYMMDD */
export function runStem(name: string): string {
  let n = name.split(/[/\\]/).pop() ?? name;
  n = n.replace(/\.gz$/i, "");
  n = n.replace(/\.(mzML|mzXML|raw|mgf|d)$/i, "");
  n = n.replace(/-\d{8}$/i, "");
  return n;
}

function commonPrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/**
 * 1. keep only this run's results when the groups can be told apart;
 * 2. fill rt (and m/z from the precursor) from the MS2 index or the scan table.
 * The M2IX row of an MS2 match is kept as `spectrumIndex` so clicking the
 * label selects the spectrum (1.1 item 6).
 */
export function placeBySpectrum(list: Annotation[], ctx: PlaceCtx): PlaceResult {
  const warnings: string[] = [];
  let otherRuns = 0;

  // ---- this run only ----
  const groups = new Map<string, number>();
  for (const a of list) if (a.spectraData) groups.set(a.spectraData, (groups.get(a.spectraData) ?? 0) + 1);
  let kept = list;
  let chosenGroup: string | null = null;
  if (groups.size >= 2) {
    const src = runStem(ctx.sourceName);
    let chosen: string | null = null;
    for (const g of groups.keys()) {
      if (runStem(g) === src) {
        chosen = g;
        break;
      }
    }
    if (chosen === null) {
      let best: string | null = null;
      let bestLen = 0;
      for (const g of groups.keys()) {
        const len = commonPrefixLen(runStem(g), src);
        if (len > bestLen) {
          bestLen = len;
          best = g;
        }
      }
      if (best !== null) {
        const shorter = Math.min(runStem(best).length, src.length);
        if (shorter > 0 && bestLen >= 0.8 * shorter) chosen = best;
      }
    }
    if (chosen !== null) {
      kept = list.filter((a) => !a.spectraData || a.spectraData === chosen);
      otherRuns = list.length - kept.length;
      chosenGroup = chosen;
    } else {
      warnings.push(`could not tell which results belong to this run; showing all ${groups.size} runs`);
    }
  }

  // ---- place ----
  let specIdxToMs2Row: Map<number, number> | null = null;
  if (ctx.ms2) {
    specIdxToMs2Row = new Map();
    for (let i = 0; i < ctx.ms2.count; i++) specIdxToMs2Row.set(ctx.ms2.spectrumIndex[i], i);
  }
  // scans are in spectrum order; spectrumIndex is strictly ascending
  const scanRt = (spectrumIndex: number): number => {
    const sc = ctx.scans;
    let lo = 0;
    let hi = sc.scanCount - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = sc.spectrumIndex[mid];
      if (v === spectrumIndex) return sc.rt[mid];
      if (v < spectrumIndex) lo = mid + 1;
      else hi = mid - 1;
    }
    return NaN;
  };

  const placed: Annotation[] = [];
  let unmatched = 0;
  const srcStem = runStem(ctx.sourceName);
  for (const a of kept) {
    if (!a.spectrumId) {
      placed.push(a);
      continue;
    }
    // 3.6a: the native ID links the row to a spectrum - also when the row already
    // carries an RT (those rows were never linked before R4)
    let idx = ctx.ids?.get(a.spectrumId);
    let by: "native" | "scan" = "native";
    if (idx === undefined && ctx.ids) {
      // 3.6b: scan=N in the native ID, only when this identification's run (its
      // SpectraData) is the open file's - its own stem, or the group the run
      // selection above identified as this run's; index=N of an mgf is never used
      const m = /(?:^|\s)scan=(\d+)$/.exec(a.spectrumId);
      const runOk = a.spectraData === undefined || runStem(a.spectraData) === srcStem || (chosenGroup !== null && a.spectraData === chosenGroup);
      if (m && runOk) {
        for (const [id, v] of ctx.ids) {
          if (/(?:^|\s)scan=\d+$/.test(id) && id.endsWith(`scan=${m[1]}`)) {
            idx = v;
            by = "scan";
            break;
          }
        }
      }
    }
    const row = idx === undefined ? -1 : specIdxToMs2Row?.get(idx) ?? -1;
    if (row >= 0 && ctx.ms2) {
      placed.push({
        ...a,
        rt: Number.isFinite(a.rt) ? a.rt : ctx.ms2.rt[row],
        mz: Number.isFinite(a.mz) ? a.mz : ctx.ms2.precursorMz[row],
        spectrumIndex: row,
        placedBy: by,
      });
      continue;
    }
    if (Number.isFinite(a.rt)) {
      placed.push(a); // the ID did not resolve, but the row has its own RT and m/z
      continue;
    }
    if (idx === undefined || !ctx.ids) {
      unmatched++;
      continue;
    }
    const rt = scanRt(idx); // an MS1 spectrum: RT only
    if (Number.isFinite(rt)) placed.push({ ...a, rt });
    else unmatched++;
  }
  return { placed, otherRuns, unmatched, warnings };
}
