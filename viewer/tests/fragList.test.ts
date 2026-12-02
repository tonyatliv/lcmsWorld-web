// R6 (PLAN_FRAGMENTS 3.11): the pure half of the DIA peptide list.
import { describe, expect, it } from "vitest";
import { elutionCovers, fragCandidates, fragListFor, windowContains } from "../src/ms2/fragList.ts";
import { fragmentIons } from "../src/annotations/fragments.ts";
import type { Annotation } from "../src/annotations/parse.ts";
import type { PaneSpectrum } from "../src/ui/spectrumPane.ts";

const ann = (over: Partial<Annotation>): Annotation => ({
  mz: 500,
  rt: 100,
  label: "PEPTIDEK",
  score: null,
  accession: "",
  mods: "",
  seq: "PEPTIDEK",
  charge: 2,
  modDeltas: [],
  mzCalculated: true, // like DIA-NN rows: no 3.5 mass check
  ...over,
});

function specOf(mzs: number[]): PaneSpectrum {
  return {
    mz: Float64Array.from(mzs),
    intensity: Float32Array.from(mzs.map((_, i) => 100 - i)),
    centroid: true,
  };
}

const PEAK_MZ = fragmentIons("PEPTIDEK", [], 2, true).map((i) => i.mz);

describe("windowContains / elutionCovers (3.11)", () => {
  it("window: isoLo <= mz < isoHi, NaN bounds never", () => {
    expect(windowContains(ann({ mz: 400 }), 400, 425)).toBe(true);
    expect(windowContains(ann({ mz: 425 }), 400, 425)).toBe(false);
    expect(windowContains(ann({ mz: 410 }), NaN, 425)).toBe(false);
  });
  it("elution: rtStart-rtStop when present, else 30 s of the spectrum time", () => {
    expect(elutionCovers(ann({ rt: 100, rtStart: 90, rtStop: 110 }), 110)).toBe(true);
    expect(elutionCovers(ann({ rt: 100, rtStart: 90, rtStop: 110 }), 111)).toBe(false);
    expect(elutionCovers(ann({ rt: 100 }), 129)).toBe(true);
    expect(elutionCovers(ann({ rt: 100 }), 131)).toBe(false);
  });
});

describe("fragCandidates (3.11)", () => {
  const anns = [
    ann({ mz: 410, rt: 100 }), // in window [400,425), eluting
    ann({ mz: 430, rt: 100 }), // other window
    ann({ mz: 410, rt: 500 }), // right window, long gone
    ann({ mz: 410, rt: 100, seq: undefined }), // no ions possible
    ann({ mz: 410, rt: 100, charge: undefined }),
    ann({ mz: 410, rt: 100, rtStart: 95, rtStop: 105 }), // DIA-NN bounds cover it
  ];
  it("window, time and known sequence/charge decide", () => {
    const got = fragCandidates(anns, 400, 425, 100);
    expect(got).toEqual([anns[0], anns[5]]); // the plain row and the one whose DIA-NN bounds cover it
  });
});

describe("fragListFor (3.11)", () => {
  const tol = { unit: "ppm" as const, value: 20 };
  it("sorted by matched intensity share, most first", () => {
    const explainer = ann({ mz: 410, rt: 100 }); // its ions are the spectrum's peaks
    const stranger = ann({ mz: 411, rt: 100, seq: "AAAAAAK", label: "AAAAAAK" }); // matches nothing here
    const spec = specOf(PEAK_MZ);
    const list = fragListFor([stranger, explainer], 400, 425, 100, spec, tol, true);
    expect(list.map((e) => e.ann)).toEqual([explainer, stranger]);
    expect(list[0].ions).toBeGreaterThan(0);
    expect(list[0].share).toBeGreaterThan(0.9); // the spectrum is exactly its ions
    expect(list[1].share).toBeLessThan(0.1); // one accidental ion collision at most
  });
  it("a row whose ions cannot be calculated is listed last, with 0", () => {
    // in the window, but the stated m/z (410) is not PEPTIDEK/2 (464.7): 3.5 bad-mass
    const bad = ann({ mz: 410, rt: 100 });
    delete bad.mzCalculated;
    const ok = ann({ mz: 410, rt: 100 });
    const list = fragListFor([bad, ok], 400, 425, 100, specOf(PEAK_MZ), tol, true);
    expect(list[0].ann).toBe(ok);
    expect(list[1]).toEqual({ ann: bad, share: 0, ions: 0 });
  });
  it("every candidate is listed - no top-N cut (the drop-down popup scrolls)", () => {
    const spec = specOf(PEAK_MZ);
    const anns = Array.from({ length: 14 }, (_, i) =>
      ann({ mz: 410, rt: 100, score: i / 100, seq: "PEPTIDEK".slice(0, 8 - (i % 4)), charge: 2 }),
    );
    const list = fragListFor(anns, 400, 425, 100, spec, tol, true);
    expect(list.length).toBe(14);
  });
  it("ties break on matched ions, then score", () => {
    // both explain nothing (share 0); the one with a matched peak has more ions
    const withPeak = ann({ mz: 410, rt: 100, seq: "GAG", score: 0.1 });
    const empty = ann({ mz: 410, rt: 100, seq: "AAAAAAK", score: 0.9 }); // no peak here
    const high = ann({ mz: 410, rt: 100, seq: "GAG", score: 0.5 });
    const spec = specOf(fragmentIons("GAG", [], 2, true).map((i) => i.mz));
    const list = fragListFor([empty, withPeak, high], 400, 425, 100, spec, tol, true);
    expect(list[0].ann).toBe(high); // share>0, best score among the equal shares
    expect(list[1].ann).toBe(withPeak);
    expect(list[2].ann).toBe(empty);
  });
  it("the active peptide is listed even when it fails the candidate filters (3.11, user 2026-12-02)", () => {
    // a clicked label whose elution limits do not cover this spectrum's time (rt 500,
    // window's spectrum at rt 100) is not a candidate, yet must still show in the list
    const gone = ann({ mz: 410, rt: 500, rtStart: 480, rtStop: 520, label: "GONEK", score: 0.3 });
    const present = ann({ mz: 410, rt: 100, score: 0.9 });
    expect(fragCandidates([gone, present], 400, 425, 100).includes(gone)).toBe(false);
    const list = fragListFor([gone, present], 400, 425, 100, specOf(PEAK_MZ), tol, true, null, gone);
    expect(list.map((e) => e.ann)).toContain(gone);
    expect(list.length).toBe(2); // present (best) and the forced-active row
  });
  it("an active peptide already a candidate is not duplicated", () => {
    const a = ann({ mz: 410, rt: 100 });
    const list = fragListFor([a], 400, 425, 100, specOf(PEAK_MZ), tol, true, null, a);
    expect(list.length).toBe(1);
    expect(list[0].ann).toBe(a);
  });
});
