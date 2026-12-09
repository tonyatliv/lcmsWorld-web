// PLAN_EMBED 3.7: the per-item half of the `annotations` message, pure so Vitest can
// drive it. An item becomes an ordinary Annotation (the type does not change) with
// today's parser rules; anything that fails becomes a counted, named skip instead.
// The chunk (embed/index.ts) drives this over the list, chunked, and owns placement,
// range filtering and the Annotation<->annId map.

import { cutLabel, type Annotation } from "../annotations/parse.ts";
import { RESIDUE_MASS } from "../annotations/masses.ts";
import type { Ion } from "../annotations/fragments.ts";

/** one item's outcome: the Annotation with its host key, or the reason it was skipped */
export type HostItemResult = { ann: Annotation; annId: string } | { reason: string };

const bad = (reason: string): HostItemResult => ({ reason });

function isStr(x: unknown): x is string {
  return typeof x === "string";
}

function isHex(x: unknown): x is string {
  return isStr(x) && /^#[0-9a-fA-F]{6}$/.test(x);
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
  for (const k of ["color", "labelColor"] as const) {
    if (item[k] !== undefined && !isHex(item[k])) return bad(`${k} must be "#rrggbb"`);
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
  if (isStr(item.color)) ann.color = item.color;
  if (isStr(item.labelColor)) ann.labelColor = item.labelColor;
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
    a.color === x.color &&
    a.labelColor === x.labelColor &&
    a.charge === x.charge &&
    a.seq === x.seq &&
    a.modDeltas === x.modDeltas &&
    a.rtStart === x.rtStart &&
    a.rtStop === x.rtStop
  );
}

/** the most ions one `ions` message may carry (a spectrum's worth, with room for
 * every charge state and neutral loss a host might list) */
export const MAX_HOST_IONS = 5000;

/**
 * The `ions` message's list (user request 2026-12-09): the host's own fragment ions
 * for one identification, e.g. what its own spectrum view matched. Each becomes an
 * Ion of type "other" whose name is shown as given (charge 1, so ionLabelText adds
 * nothing); the viewer still matches them to the shown peaks by m/z.
 */
export function parseHostIons(list: unknown): { ions: Ion[] } | { error: string } {
  if (!Array.isArray(list)) return { error: "ions.ions must be an array of {mz, name, color?, labelColor?}" };
  if (list.length > MAX_HOST_IONS) return { error: `ions.ions has ${list.length} entries (max ${MAX_HOST_IONS})` };
  const ions: Ion[] = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i] as Record<string, unknown>;
    if (typeof x !== "object" || x === null || Array.isArray(x)) return { error: `ions.ions[${i}] must be an object` };
    if (typeof x.mz !== "number" || !Number.isFinite(x.mz) || x.mz <= 0) return { error: `ions.ions[${i}].mz must be a finite number > 0` };
    if (!isStr(x.name) || x.name.trim() === "") return { error: `ions.ions[${i}].name must be a non-empty string` };
    for (const k of ["color", "labelColor"] as const) {
      if (x[k] !== undefined && !isHex(x[k])) return { error: `ions.ions[${i}].${k} must be "#rrggbb"` };
    }
    const ion: Ion = { type: "other", pos: 0, charge: 1, mz: x.mz, name: x.name.trim() };
    if (isStr(x.color)) ion.color = x.color;
    if (isStr(x.labelColor)) ion.labelColor = x.labelColor;
    ions.push(ion);
  }
  return { ions };
}

export { hostItemToAnnotation };
