// PLAN_EMBED 3.7: the per-item half of the `annotations` message, pure so Vitest can
// drive it. An item becomes an ordinary Annotation (the type does not change) with
// today's parser rules; anything that fails becomes a counted, named skip instead.
// The chunk (embed/index.ts) drives this over the list, chunked, and owns placement,
// range filtering and the Annotation<->annId map.

import { cutLabel, type Annotation } from "../annotations/parse.ts";
import { RESIDUE_MASS } from "../annotations/masses.ts";

/** one item's outcome: the Annotation with its host key, or the reason it was skipped */
export type HostItemResult = { ann: Annotation; annId: string } | { reason: string };

const bad = (reason: string): HostItemResult => ({ reason });

function isStr(x: unknown): x is string {
  return typeof x === "string";
}

/** charge, seq and modDeltas arrive together or not at all (parse.ts 3.1 note, 3.7);
 * a residue outside the 20 is an error for the item (3.7, unlike a CSV row that
 * keeps its label without ions). */
function hostItemToAnnotation(item: Record<string, unknown>, seen: Set<string>): HostItemResult {
  const annId = item.annId;
  if (!isStr(annId) || annId === "") return bad("annId must be a non-empty string");
  if (seen.has(annId)) return bad("duplicate annId");
  const mz = item.mz;
  const rt = item.rt;
  if (typeof mz !== "number" || !Number.isFinite(mz) || mz <= 0) return bad("mz must be a finite number > 0");
  if (typeof rt !== "number" || !Number.isFinite(rt) || rt < 0) return bad("rt must be a finite number >= 0 (seconds)");
  const label = item.label;
  if (!isStr(label) || label.trim() === "") return bad("label must be a non-empty string");
  if (item.score !== undefined && (typeof item.score !== "number" || !Number.isFinite(item.score))) {
    return bad("score must be a number");
  }
  for (const k of ["accession", "mods", "spectrumId"] as const) {
    if (item[k] !== undefined && !isStr(item[k])) return bad(`${k} must be a string`);
  }
  const rtStart = item.rtStart;
  const rtStop = item.rtStop;
  if ((rtStart === undefined) !== (rtStop === undefined)) return bad("rtStart and rtStop must be given together");
  for (const v of [rtStart, rtStop]) {
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v))) return bad("rtStart and rtStop must be numbers");
  }
  const hasCharge = item.charge !== undefined;
  const hasSeq = item.seq !== undefined;
  const hasMods = item.modDeltas !== undefined;
  if ((hasCharge || hasSeq || hasMods) && !(hasCharge && hasSeq && hasMods)) {
    return bad("charge, seq and modDeltas must be given together");
  }
  const ann: Annotation = {
    mz,
    rt,
    label: cutLabel(label),
    score: typeof item.score === "number" ? item.score : null,
    accession: isStr(item.accession) ? item.accession.trim() : "",
    mods: isStr(item.mods) ? item.mods.trim() : "",
  };
  const spectrumId = isStr(item.spectrumId) ? item.spectrumId.trim() : "";
  if (spectrumId !== "") ann.spectrumId = spectrumId; // a native ID, placed as today (3.6 of PLAN_FRAGMENTS)
  if (typeof rtStart === "number") ann.rtStart = rtStart;
  if (typeof rtStop === "number") ann.rtStop = rtStop;
  if (hasCharge) {
    const charge = item.charge;
    if (typeof charge !== "number" || !Number.isInteger(charge) || charge < 1) return bad("charge must be an integer >= 1");
    const seq = (item.seq as string).toUpperCase(); // the parser's sequences are upper case too
    if (seq === "") return bad("seq must not be empty");
    for (const ch of seq) {
      if (RESIDUE_MASS[ch] === undefined) return bad(`seq has a residue outside the 20: ${ch}`);
    }
    const modDeltas = item.modDeltas;
    if (!Array.isArray(modDeltas)) return bad("modDeltas must be an array of [position, mass]");
    for (const d of modDeltas as unknown[]) {
      const ok =
        Array.isArray(d) &&
        d.length === 2 &&
        Number.isInteger(d[0]) &&
        (d[0] as number) >= 0 &&
        (d[0] as number) <= seq.length + 1 &&
        typeof d[1] === "number" &&
        Number.isFinite(d[1]);
      if (!ok) return bad("modDeltas entries must be [position within the sequence, finite mass]");
    }
    ann.charge = charge;
    ann.seq = seq;
    ann.modDeltas = modDeltas as [number, number][];
  }
  seen.add(annId);
  return { ann, annId };
}

/** Is `x` the same identification as `a`, either the object itself or the spread copy
 * placeBySpectrum returns when a native ID resolves? The placed fields differ by
 * design, and rt/mz may have been filled from the spectrum; everything the host set
 * must be identical. Used to rebuild the annId binding after placement. */
export function sameAnnotation(a: Annotation, x: Annotation): boolean {
  return (
    a !== x &&
    a.label === x.label &&
    a.spectrumId === x.spectrumId &&
    a.accession === x.accession &&
    a.mods === x.mods &&
    a.score === x.score &&
    a.charge === x.charge &&
    a.seq === x.seq &&
    a.modDeltas === x.modDeltas &&
    a.rtStart === x.rtStart &&
    a.rtStop === x.rtStop
  );
}

export { hostItemToAnnotation };
