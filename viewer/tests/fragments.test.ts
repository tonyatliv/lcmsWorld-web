// R3 (PLAN_FRAGMENTS 3.3/3.4/3.5): fragment ions against hand-computed m/z, the
// a_i = b_i - CO rule, the match rules of 3.3, the tolerance of 3.4 (default 20 ppm,
// mzid FragmentTolerance in Da or ppm), and when 3.5 says "no ions".
import { describe, expect, it } from "vitest";
import { fragmentIons, ionsForAnnotation, ionsFromStore, matchIons, matchedIntensityShare, resolveTolerance, toleranceWindow } from "../src/annotations/fragments.ts";
import { CO, precursorMz } from "../src/annotations/masses.ts";
import { parseAnnotations } from "../src/annotations/parse.ts";
import type { Annotation } from "../src/annotations/parse.ts";
import { MZID, MZID_IONS, RUN, u8 } from "./fixtures/annotationParseFixtures.ts";
import type { PaneSpectrum } from "../src/ui/spectrumPane.ts";

const PROTON = 1.007276;
const WATER = 18.010565;

function spec(mz: number[], intensity: number[]): PaneSpectrum {
  return { mz: Float64Array.from(mz), intensity: Float32Array.from(intensity), centroid: true };
}

function find(ions: ReturnType<typeof fragmentIons>, type: string, pos: number, charge = 1): number {
  const hit = ions.find((x) => x.type === type && x.pos === pos && x.charge === charge);
  if (!hit) throw new Error(`no ${type}${charge} at ${pos}`);
  return hit.mz;
}

describe("fragmentIons (3.3)", () => {
  // P 97.052764, E 129.042593, T 101.047679, M 131.040485; Phospho 79.966331 on residue 3
  const pm = fragmentIons("PEPTM", [[3, 79.966331]], 2);

  it("a modified peptide: b carries the delta from its cleavage on, y carries it too", () => {
    // 12 ions: 4 cleavages x (a, b, y) x charge 1 only (z = 1..max(1, charge-1))
    expect(pm).toHaveLength(12);
    // b2 = P + E + proton = 97.052764 + 129.042593 + 1.007276
    expect(find(pm, "b", 2)).toBeCloseTo(97.052764 + 129.042593 + PROTON, 6);
    // b3 includes the delta at position 3 (the residue it ends on)
    expect(find(pm, "b", 3)).toBeCloseTo(97.052764 + 129.042593 + 97.052764 + 79.966331 + PROTON, 6);
    // y2 = T + M + water + proton: the delta at position 3 is NOT in it
    expect(find(pm, "y", 2)).toBeCloseTo(101.047679 + 131.040485 + WATER + PROTON, 6);
    // y3 = residues 3..5 and the delta at position 3 is in it
    expect(find(pm, "y", 3)).toBeCloseTo(97.052764 + 101.047679 + 131.040485 + 79.966331 + WATER + PROTON, 6);
  });

  it("a C-terminal delta is in every y and in no b; an N-terminal delta the reverse", () => {
    const cterm = fragmentIons("GA", [[2, 42.010565]], 1);
    expect(cterm).toHaveLength(3);
    expect(find(cterm, "b", 1)).toBeCloseTo(57.021464 + PROTON, 6);
    expect(find(cterm, "y", 1)).toBeCloseTo(71.037114 + 42.010565 + WATER + PROTON, 6);
    const nterm = fragmentIons("GA", [[0, 42.010565]], 1);
    expect(find(nterm, "b", 1)).toBeCloseTo(57.021464 + 42.010565 + PROTON, 6);
    expect(find(nterm, "y", 1)).toBeCloseTo(71.037114 + WATER + PROTON, 6);
  });

  it("charge 3 gives charges 1 and 2 of every type; charge 4 caps at 3; charge 1 stays at 1", () => {
    expect(fragmentIons("PEPTK", [], 3)).toHaveLength(4 * 3 * 2);
    // b2 z2 = (P + E + 2 protons) / 2
    expect(find(fragmentIons("PEPTK", [], 3), "b", 2, 2)).toBeCloseTo((97.052764 + 129.042593 + 2 * PROTON) / 2, 6);
    expect(fragmentIons("PEPTK", [], 4)).toHaveLength(4 * 3 * 3); // "at most 3"
    expect(fragmentIons("PEPTK", [], 1)).toHaveLength(4 * 3 * 1);
  });

  it("a_i is b_i - CO / z exactly, at every charge", () => {
    for (const charge of [1, 2, 4]) {
      const ions = fragmentIons("PEPTK", [], charge);
      for (const a of ions.filter((x) => x.type === "a")) {
        const b = find(ions, "b", a.pos, a.charge);
        expect(a.mz).toBe(b - CO / a.charge);
      }
    }
  });

  it("no ions below two residues; a foreign residue or delta position is a bug, not a zero", () => {
    expect(fragmentIons("G", [], 1)).toEqual([]);
    expect(() => fragmentIons("PXK", [], 1)).toThrow(/not one of the 20/);
    expect(() => fragmentIons("GK", [[9, 1]], 1)).toThrow(/outside 0\.\.3/);
  });
});

describe("matchIons (3.3)", () => {
  const ion = (type: "a" | "b" | "y", mz: number, pos = 1, charge = 1) => ({ type, pos, charge, mz });
  const tol20ppm = { unit: "ppm" as const, value: 20 };

  it("each ion takes the most intense peak in its window, not the closest", () => {
    const s = spec([200.005, 200.01], [5, 9]);
    const got = matchIons([ion("b", 200.008)], s, tol20ppm); // window +-0.004 covers both
    expect(got).toHaveLength(1);
    expect(got[0].peak).toBe(1); // the intense one, although further
  });

  it("the ppm window is 20 ppm of the ion m/z; a Da tolerance is flat", () => {
    const s = spec([500.02], [7]);
    expect(matchIons([ion("b", 500)], s, tol20ppm)).toHaveLength(0); // +-0.01
    expect(matchIons([ion("b", 500)], s, { unit: "da", value: 0.02 })).toHaveLength(1); // inclusive
  });

  it("a peak several ions reach is kept only by the closest; ties go y, b, a", () => {
    const s = spec([300.0], [7]);
    const tol = { unit: "da" as const, value: 0.01 };
    const won = matchIons([ion("y", 300.005), ion("b", 300.002)], s, tol);
    expect(won).toHaveLength(1);
    expect(won[0].ion.type).toBe("b");
    const tie = matchIons([ion("a", 300.005), ion("y", 299.995)], s, tol);
    expect(tie[0].ion.type).toBe("y");
    const tieAB = matchIons([ion("a", 299.995), ion("b", 300.005)], s, tol);
    expect(tieAB[0].ion.type).toBe("b");
  });

  it("works on unsorted peaks (a merge) and on an empty spectrum", () => {
    const s = spec([500.0, 200.004, 350.0], [1, 8, 1]);
    const got = matchIons([ion("y", 200.0)], s, { unit: "da", value: 0.01 });
    expect(got).toHaveLength(1);
    expect(got[0].peak).toBe(1);
    expect(matchIons([ion("y", 200.0)], spec([], []), tol20ppm)).toEqual([]);
  });

  it("matchedIntensityShare is the matched peaks over the whole spectrum", () => {
    const s = spec([100, 200, 300], [1, 5, 4]);
    const got = matchIons([ion("b", 200)], s, { unit: "da", value: 0.1 });
    expect(matchedIntensityShare(got, s)).toBeCloseTo(5 / 10, 9);
    expect(matchedIntensityShare(matchIons([ion("b", 999)], s, { unit: "da", value: 0.1 }), s)).toBe(0);
    expect(matchedIntensityShare(got, spec([200], [0]))).toBe(0); // nothing to take a share of
  });
});

describe("tolerance (3.4)", () => {
  it("user over file over the 20 ppm default", () => {
    const user = { unit: "da" as const, value: 0.5 };
    const file = { unit: "da" as const, value: 0.02 };
    expect(resolveTolerance(user, file)).toBe(user);
    expect(resolveTolerance(null, file)).toBe(file);
    expect(resolveTolerance(undefined, undefined)).toEqual({ unit: "ppm", value: 20 });
  });
  it("ppm scales with the ion, Da does not", () => {
    expect(toleranceWindow({ unit: "ppm", value: 20 }, 1000)).toBeCloseTo(0.02, 12);
    expect(toleranceWindow({ unit: "ppm", value: 10 }, 1000)).toBeCloseTo(0.01, 12);
    expect(toleranceWindow({ unit: "da", value: 0.02 }, 1000)).toBe(0.02);
  });
  it("mzid FragmentTolerance (MS:1001412) is read with its unit; ParentTolerance is not it", () => {
    const da = parseAnnotations("a.mzid", u8(MZID.replace(
      "</MzIdentML>",
      "<FragmentTolerance>" +
        '<cvParam accession="MS:1001412" unitAccession="UO:0000221" value="0.02" name="search tolerance plus value"/>' +
        "</FragmentTolerance></MzIdentML>",
    )), 1800);
    expect(da.fragTolerance).toEqual({ unit: "da", value: 0.02 });
    const ppm = parseAnnotations("a.mzid", u8(
      MZID.replace("</MzIdentML>", '<ParentTolerance><cvParam accession="MS:1001412" unitAccession="UO:0000169" value="5.0"/></ParentTolerance></MzIdentML>'),
    ), 1800);
    expect(ppm.fragTolerance).toBeUndefined(); // the precursor tolerance is not the fragment one
    const nothing = parseAnnotations("a.mzid", u8(MZID), 1800);
    expect(nothing.fragTolerance).toBeUndefined();
  });
});

describe("no ions and why (3.1, 3.5)", () => {
  const base: Annotation = { mz: 500, rt: 1, label: "X", score: null, accession: "", mods: "" };

  it("a row without the 3.1 fields has no ions", () => {
    expect(ionsForAnnotation(base, true)).toEqual({ why: "no-data" });
  });

  it("3.5: a stated precursor the sequence cannot explain gets no ions; mzCalculated skips the check", () => {
    const seq = "PEPTIDEK";
    const good = precursorMz(seq, [], 2);
    const a: Annotation = { ...base, mz: good, seq, charge: 2, modDeltas: [] };
    expect(ionsForAnnotation(a, true)).toHaveProperty("ions");
    // +0.5 at charge 2 would be the +1 isotope (3.5 allows it); +0.7 is neither
    const off: Annotation = { ...base, mz: good + 0.7, seq, charge: 2, modDeltas: [] };
    expect(ionsForAnnotation(off, true)).toEqual({ why: "bad-mass" });
    const computed: Annotation = { ...off, mz: 42, mzCalculated: true };
    expect(ionsForAnnotation(computed, true)).toHaveProperty("ions");
  });

  it("one residue has nothing to cleave", () => {
    const a: Annotation = { ...base, mz: precursorMz("G", [], 1), seq: "G", charge: 1, modDeltas: [] };
    expect(ionsForAnnotation(a, true)).toEqual({ why: "short" });
  });
});

describe("stored ions from the file (R7, 3.8)", () => {
  // b2 1+, y3 2+, a2 1+, an "other" named immonium 1+, then an ion whose type code is
  // out of range and whose name index is past the table - both must degrade to "other"
  const store = {
    mz: Float32Array.from([227.1026, 297.13, 199.1077, 120.08, 150.0]),
    info: Uint8Array.from([1, 1, 2, 0, 2, 2, 3, 0, 0, 1, 2, 0, 3, 1, 0, 1, 7, 1, 1, 9]),
    names: ["", "immonium", "neutral loss"],
  };
  const base: Annotation = { mz: 500, rt: 1, label: "X", score: null, accession: "", mods: "" };

  it("reads ions out of the packed store, a ions only when asked", () => {
    const ions = ionsFromStore(store, 0, 5, true);
    expect(ions.map((i) => i.type)).toEqual(["b", "y", "a", "other", "other"]);
    expect(ions[0].mz).toBe(store.mz[0]);
    expect(ions[0].pos).toBe(2);
    expect(ions[1].charge).toBe(2);
    expect(ions[3].name).toBe("immonium");
    expect(ions[4].name).toBeUndefined(); // name index past the table
    expect(ionsFromStore(store, 0, 5, false).map((i) => i.type)).toEqual(["b", "y", "other", "other"]);
    expect(ionsFromStore(store, 3, 2, true)).toHaveLength(2); // offset works
  });

  it("host ions win over stored and calculated ones, with no a-ion filter or mass check", () => {
    const hostIons = [{ type: "other" as const, pos: 0, charge: 1, mz: 300.1, name: "y2-H2O", color: "#123456" }];
    const a: Annotation = { ...base, mz: 500.25, seq: "PEPTIDEK", charge: 2, modDeltas: [], ionStart: 0, ionCount: 5, hostIons };
    expect(ionsForAnnotation(a, false, store)).toEqual({ ions: hostIons, source: "host" });
  });

  it("a row with stored ions uses them, and 3.5 still decides", () => {
    const good: Annotation = { ...base, mz: precursorMz("PEPTIDEK", [], 2), seq: "PEPTIDEK", charge: 2, modDeltas: [], ionStart: 0, ionCount: 5 };
    const got = ionsForAnnotation(good, true, store);
    expect("ions" in got && got.source).toBe("file");
    if (!("ions" in got)) return;
    expect(got.ions).toHaveLength(5); // stored, not the calculated set
    // a stated precursor the sequence cannot explain loses the stored ions exactly as it would lose calculated ones
    expect(ionsForAnnotation({ ...good, mz: 500.25 }, true, store)).toEqual({ why: "bad-mass" });
    // no offsets, or no store: the calculated source, as through R6
    expect(ionsForAnnotation({ ...good, ionStart: undefined, ionCount: undefined }, true, store)).toHaveProperty("source", "calculated");
    expect(ionsForAnnotation(good, true, null)).toHaveProperty("source", "calculated");
  });

  it("a stored row without a sequence cannot be mass-checked and is drawn as stored", () => {
    const noSeq: Annotation = { ...base, ionStart: 0, ionCount: 5 };
    const got = ionsForAnnotation(noSeq, true, store);
    expect(got).toHaveProperty("source", "file");
  });

  it("the parsed MZID_IONS rows really read back through the store", () => {
    const r = parseAnnotations("a.mzid", u8(MZID_IONS), RUN);
    const got = ionsForAnnotation(r.annotations[0], true, r.fragIons);
    expect(got).toHaveProperty("source", "file");
    if (!("ions" in got)) return;
    expect(got.ions.map((i) => i.type)).toEqual(["b", "b", "a", "y", "other"]);
    expect(got.ions[4].name).toBe("precursor ion");
    const noA = ionsForAnnotation(r.annotations[0], false, r.fragIons);
    if (!("ions" in noA)) throw new Error("expected ions");
    expect(noA.ions).toHaveLength(4); // a ions off
    expect(ionsForAnnotation(r.annotations[1], true, r.fragIons)).toEqual({ why: "no-data" }); // no offsets and no ion fields
    // R4's LOWK row: no ion fields (O is not a standard residue) but stored ions -> drawn as stored
    expect(ionsForAnnotation(r.annotations[2], true, r.fragIons)).toHaveProperty("source", "file");
  });
});
