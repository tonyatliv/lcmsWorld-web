import { describe, expect, it } from "vitest";
import { gzipSync } from "fflate";
import { AnnotationError, detectFormat, parseAnnotations, parseSeqField, splitLine } from "../src/annotations/parse.ts";
import { layoutLabels, matchesFilter } from "../src/annotations/layout.ts";
import type { Annotation } from "../src/annotations/parse.ts";
// fixture corpus shared with tests/parseWorker.test.ts (worker vs direct)
import { CSV_LONG_LABEL, CSV_MINUTES, CSV_NO_COLS, CSV_PLAIN, CSV_SECONDS, MZID, MZID_CHARGE, MZID_IONS, MZID_NS, MZTAB_OPENMS, MZTAB_PEP, MZTAB_PSM, PARSE_FIXTURES, PEAKS_CSV, RUN, TSV_MIN, TSV_SEC, u8 } from "./fixtures/annotationParseFixtures.ts";
import { LABEL_GOLDEN } from "./fixtures/label-golden.ts";

describe("annotation parsers (PLAN_ANNOTATIONS L1)", () => {
  it("splits quoted CSV fields", () => {
    expect(splitLine('a,"b,c","d ""e""",', ",")).toEqual(["a", "b,c", 'd "e"', ""]);
  });

  it("detects formats by name and content", () => {
    expect(detectFormat("x.mzid", "")).toBe("mzid");
    expect(detectFormat("x.xml", '<?xml version="1.0"?>\n<MzIdentML id="a">')).toBe("mzid");
    expect(detectFormat("x.txt", "MTD\tmzTab-version\t1.0.0\n")).toBe("mztab");
    expect(detectFormat("x.txt", "peptide\tm/z\trt\n")).toBe("tsv");
    expect(detectFormat("x.csv", "peptide,m/z,rt\n")).toBe("csv");
  });

  it("CSV, RT in minutes (decided from the values), score and accession", () => {
    const r = parseAnnotations("a.csv", u8(CSV_MINUTES), RUN);
    expect(r.format).toBe("csv");
    expect(r.rtUnit).toBe("minutes");
    expect(r.skipped).toBe(1);
    expect(r.annotations).toHaveLength(2);
    expect(r.annotations[0]).toEqual({ mz: 500.25, rt: 750, label: "PEPTIDEK", score: 80, accession: "P1", mods: "" });
    expect(r.annotations[1].score).toBeNull();
    expect(r.warnings.length).toBe(1);
  });

  it("CSV, RT in seconds (values larger than the run in minutes)", () => {
    const r = parseAnnotations("a.csv", u8(CSV_SECONDS), RUN);
    expect(r.rtUnit).toBe("seconds");
    expect(r.annotations.map((a) => a.rt)).toEqual([1500, 30]);
  });

  it("the header names the unit", () => {
    const m = parseAnnotations("a.tsv", u8(TSV_MIN), RUN);
    expect(m.rtUnit).toBe("minutes");
    expect(m.annotations[0].rt).toBe(120000);
    expect(m.warnings).toEqual([]);
    const s = parseAnnotations("a.tsv", u8(TSV_SEC), RUN);
    expect(s.rtUnit).toBe("seconds");
    expect(s.annotations[0].rt).toBe(2);
  });

  it("missing columns give a clear error", () => {
    expect(() => parseAnnotations("a.csv", u8(CSV_NO_COLS), RUN)).toThrow(AnnotationError);
  });

  it("long labels are cut", () => {
    const r = parseAnnotations("a.csv", u8(CSV_LONG_LABEL), RUN);
    expect(r.annotations[0].label.length).toBe(60);
  });

  it("gzip-compressed input is detected by its first bytes", () => {
    const r = parseAnnotations("a.csv.gz", gzipSync(u8(CSV_PLAIN)), RUN);
    expect(r.annotations).toHaveLength(1);
  });

  it("mzTab: PSM section, RT in seconds, first of a list", () => {
    const r = parseAnnotations("a.mztab", u8(MZTAB_PSM), RUN);
    expect(r.format).toBe("mztab");
    expect(r.annotations).toEqual([{ mz: 500.5, rt: 1234.5, label: "PEPTIDE", score: 55, accession: "P1", mods: "" }]);
    expect(r.skipped).toBe(1);
  });

  it("mzTab: peptide section when there is no PSM section", () => {
    expect(parseAnnotations("a.mztab", u8(MZTAB_PEP), RUN).annotations[0]).toMatchObject({ mz: 401.2, rt: 60, label: "AAK" });
  });

  it("mzIdentML: rank 1 only, decoys, threshold and missing RT are skipped; RT units", () => {
    const r = parseAnnotations("a.mzid", u8(MZID), RUN);
    expect(r.format).toBe("mzid");
    // MS2 view 1.5: R4 has a spectrumID but no RT -> kept with rt NaN (placed later)
    expect(r.annotations).toEqual([
      { mz: 500.25, rt: 750, label: "PEPTIDEK", score: 120, accession: "sp|P12345|PROT_HUMAN", mods: "Oxidation", spectrumId: "scan=1" },
      { mz: 470, rt: NaN, label: "LOWK", score: null, accession: "sp|P12345|PROT_HUMAN", mods: "", spectrumId: "scan=4" },
    ]);
    // R2 decoy, R3 failed threshold, R5 no retention time AND no spectrumID
    expect(r.skipped).toBe(3);
  });

  it("mzIdentML with a namespace prefix and gzip", () => {
    const r = parseAnnotations("a.mzid.gz", gzipSync(u8(MZID_NS)), RUN);
    expect(r.annotations).toHaveLength(2);
    expect(r.annotations[0].label).toBe("PEPTIDEK");
    expect(r.annotations[1].spectrumId).toBe("scan=4");
    expect(Number.isNaN(r.annotations[1].rt)).toBe(true);
  });
});

describe("label layout (PLAN_ANNOTATIONS L2)", () => {
  const ann = (mz: number, rt: number, label: string, score: number | null = null): Annotation => ({ mz, rt, label, score, accession: "", mods: "" });
  // a fake projection: x = mz, y = rt, the top of the data 20 px above the ground
  const base = {
    filter: "",
    viewW: 1000,
    viewH: 800,
    projectGround: (mz: number, rt: number): [number, number] => [mz, rt],
    projectTop: (mz: number, rt: number): [number, number] => [mz, rt - 20],
    textWidth: (s: string) => 7 * s.length,
  };

  it("drops points outside the view and stops at maxLabels", () => {
    const list = [ann(-5, 100, "OUT"), ann(100, 100, "A"), ann(300, 300, "B"), ann(500, 500, "C")];
    const p = layoutLabels({ ...base, annotations: list, maxLabels: 2 });
    expect(p).toHaveLength(2);
    expect(p.every((q) => list[q.index].label !== "OUT")).toBe(true);
  });

  it("higher score wins a clash; unscored come after scored", () => {
    const list = [ann(500, 400, "LOW", 1), ann(502, 401, "HIGH", 9), ann(800, 100, "NOSCORE")];
    const p = layoutLabels({ ...base, annotations: list, maxLabels: 10 });
    expect(p.map((q) => list[q.index].label)).toEqual(["HIGH", "NOSCORE"]);
  });

  it("priority rows head the order and keep their dot when they clash (user 2026-12-02)", () => {
    // the priority row is unscored: it still places first, before the score-9 row
    // (against an overlapping high-score row it would take the label instead)
    const list = [ann(100, 100, "HIGH", 9), ann(500, 400, "PICK")];
    const p = layoutLabels({ ...base, annotations: list, maxLabels: 10, priority: (a) => a.label === "PICK" });
    expect(p.map((q) => list[q.index].label)).toEqual(["PICK", "HIGH"]);
    expect(p[0].labelShown).toBeUndefined(); // the priority label drew
  });

  it("two clashing priority rows: the loser draws its dot, labelless", () => {
    const list = [ann(500, 400, "P1", 1), ann(502, 401, "P2", 9)];
    const p = layoutLabels({ ...base, annotations: list, maxLabels: 10, priority: () => true });
    expect(p.map((q) => list[q.index].label)).toEqual(["P2", "P1"]); // best first among the picks
    expect(p[0].labelShown).toBeUndefined();
    expect(p[1].labelShown).toBe(false); // its label gave way; the point stays for the dot
  });

  it("without scores, nearer the centre first", () => {
    const list = [ann(900, 700, "EDGE"), ann(505, 405, "CENTRE")];
    const p = layoutLabels({ ...base, annotations: list, maxLabels: 1 });
    expect(list[p[0].index].label).toBe("CENTRE");
  });

  it("the filter matches label or accession, case-insensitive", () => {
    const a = { ...ann(1, 1, "PEPTIDEK"), accession: "P12345" };
    expect(matchesFilter(a, "tide")).toBe(true);
    expect(matchesFilter(a, "p123")).toBe(true);
    expect(matchesFilter(a, "zzz")).toBe(false);
    const p = layoutLabels({ ...base, annotations: [ann(100, 100, "AAA"), ann(600, 600, "BBB")], filter: "bbb", maxLabels: 10 });
    expect(p).toHaveLength(1);
  });

  it("labels sit above their point", () => {
    const p = layoutLabels({ ...base, annotations: [ann(400, 400, "AB")], maxLabels: 5 });
    expect(p[0].y).toBe(380);
    expect(p[0].by + p[0].bh).toBeLessThan(p[0].y);
    expect(p[0].bx + p[0].bw / 2).toBeCloseTo(400);
  });
});

describe("ion fields (PLAN_FRAGMENTS R1)", () => {
  it("labels are byte-identical to the copy saved before R1", () => {
    const labels = PARSE_FIXTURES.slice(0, LABEL_GOLDEN.length).map((f) => {
      try {
        return parseAnnotations(f.name, f.bytes, f.runRtMaxSec).annotations.map((a) => a.label);
      } catch {
        return null;
      }
    });
    expect(labels).toEqual(LABEL_GOLDEN);
  });

  it("parseSeqField: PEAKS deltas, cleavage context, UNIMOD brackets, upper case", () => {
    expect(parseSeqField("PEPTIDEK(+6.02)")).toEqual({ seq: "PEPTIDEK", modDeltas: [[8, 6.02]], badResidue: false, unknownMod: false });
    expect(parseSeqField("peptidek(+6.02)")).toEqual({ seq: "PEPTIDEK", modDeltas: [[8, 6.02]], badResidue: false, unknownMod: false });
    expect(parseSeqField("K.DEVGNNITFSK.R")).toEqual({ seq: "DEVGNNITFSK", modDeltas: [], badResidue: false, unknownMod: false });
    expect(parseSeqField("PEPT[UNIMOD:35]MDEFGK[UNIMOD:188]")).toEqual({ seq: "PEPTMDEFGK", modDeltas: [[4, 15.994915], [10, 6.020129]], badResidue: false, unknownMod: false });
    expect(parseSeqField("[UNIMOD:27]PEPTIDE")).toEqual({ seq: "PEPTIDE", modDeltas: [[0, -18.010565]], badResidue: false, unknownMod: false });
    expect(parseSeqField("PEPT(UNIMOD:35)M")).toEqual({ seq: "PEPTM", modDeltas: [[4, 15.994915]], badResidue: false, unknownMod: false });
    expect(parseSeqField("PEPT(+1)(+2)M")).toEqual({ seq: "PEPTM", modDeltas: [[4, 1], [4, 2]], badResidue: false, unknownMod: false }); // same position allowed, sorted
  });

  it("parseSeqField: what cannot give ions", () => {
    expect(parseSeqField("PEAK1")).toMatchObject({ badResidue: true }); // digit
    expect(parseSeqField("XX(5.0)PEPT")).toEqual({ seq: "XXPEPT", modDeltas: [[2, 5]], badResidue: true, unknownMod: false }); // X is not a standard residue; the delta is known
    expect(parseSeqField("PEPT[CHEBI:1234]K")).toMatchObject({ seq: "PEPTK", unknownMod: true });
    expect(parseSeqField("PEPT(3")).toMatchObject({ unknownMod: true }); // unbalanced bracket
    expect(parseSeqField("-")).toMatchObject({ seq: "", badResidue: true }); // PEAKS empty placeholder
    expect(parseSeqField("PEPT.DE.K")).toMatchObject({ badResidue: true }); // a dot that is not a context separator
  });

  it("delimited file: charge column, in-sequence mods, per-reason no-ion counts", () => {
    const r = parseAnnotations("peaks.csv", u8(PEAKS_CSV), RUN);
    expect(r.annotations).toHaveLength(4);
    expect(r.annotations[0]).toMatchObject({ charge: 2, seq: "PEPTIDEK", modDeltas: [[8, 6.02]], label: "PEPTIDEK(+6.02)" });
    expect(r.annotations[1]).toMatchObject({ charge: 3, seq: "DEVGNNITFSK", modDeltas: [] });
    expect(r.annotations[2].seq).toBeUndefined(); // "PEAK1": a digit
    expect(r.annotations[3].seq).toBeUndefined(); // "XX(...)": X
    expect(r.noIon).toEqual({ charge: 0, residue: 2, mod: 0 });
  });

  it("mzTab (OpenMS style): bracket positions incl. the N-terminus, unknown bracket name", () => {
    const r = parseAnnotations("a.mztab", u8(MZTAB_OPENMS), RUN);
    expect(r.annotations).toHaveLength(3);
    expect(r.annotations[0]).toMatchObject({ charge: 3, seq: "PEPTMDEFGK", modDeltas: [[4, 15.994915], [10, 6.020129]] });
    expect(r.annotations[1]).toMatchObject({ charge: 2, seq: "PEPTIDE", modDeltas: [[0, -18.010565]] });
    expect(r.annotations[2].seq).toBeUndefined(); // CHEBI name: no known mass
    expect(r.noIon).toEqual({ charge: 0, residue: 0, mod: 1 });
  });

  it("mzIdentML: chargeState and Modification location+delta become ion fields", () => {
    const r = parseAnnotations("a.mzid", u8(MZID_CHARGE), RUN);
    expect(r.annotations[0]).toMatchObject({ charge: 2, seq: "PEPTIDEK", modDeltas: [[2, 15.99]] });
    // "LOWK" carries an O: a residue outside the 20, so that row gets no ion fields
    expect(r.annotations[1].seq).toBeUndefined();
    expect(r.noIon).toEqual({ charge: 0, residue: 1, mod: 0 });
    // the same file without chargeState: rows keep their label but get no ion fields
    const noCharge = parseAnnotations("a.mzid", u8(MZID), RUN);
    expect(noCharge.annotations[0].charge).toBeUndefined();
    expect(noCharge.noIon).toEqual({ charge: 2, residue: 1, mod: 0 });
    // a modification the file cannot localise (location="null") is a modification of unknown position
    const unlocalized = MZID_CHARGE.replace('location="2"', 'location="null"');
    const badMod = parseAnnotations("a.mzid", u8(unlocalized), RUN);
    expect(badMod.annotations[0].seq).toBeUndefined();
    expect(badMod.noIon).toEqual({ charge: 0, residue: 1, mod: 1 });
  });
});

describe("mzid Fragmentation ions (PLAN_FRAGMENTS R7, 3.8)", () => {
  const r = parseAnnotations("a.mzid", u8(MZID_IONS), RUN);

  it("keeps passing rank-1 ions only, as offsets into one shared store", () => {
    expect(r.annotations).toHaveLength(3); // the rank-2 item and the failed one add no row
    const [peptidek, lowk620, lowk700] = r.annotations;
    expect(peptidek.label).toBe("PEPTIDEK");
    expect(peptidek.ionStart).toBe(0);
    expect(peptidek.ionCount).toBe(5);
    expect(lowk620.ionStart).toBeUndefined(); // its only Fragmentation sat on the rank-2 item
    expect(lowk700.ionStart).toBe(5);
    expect(lowk700.ionCount).toBe(1); // the 1.1 <param> m/z form parsed
    expect(r.fragIons).toBeDefined();
    expect(r.skipped).toBe(1); // I3, failed threshold
    expect(r.warnings).toEqual([]); // every m/z form here is one the scanner reads
  });

  it("packs each ion as m/z plus type, charge, position and name index", () => {
    const store = r.fragIons!;
    expect(store.mz).toBeInstanceOf(Float32Array);
    expect(store.info).toBeInstanceOf(Uint8Array);
    expect(store.mz).toHaveLength(6);
    expect(store.info).toHaveLength(24); // 4 bytes per ion
    expect(store.names).toEqual(["", "precursor ion"]); // only the unknown accession names itself
    expect(store.mz[0]).toBeCloseTo(227.1026, 3);
    // codes: a 0, b 1, y 2, other 3 (fragments.ts ION_TYPE_CODE)
    expect([...store.info.slice(0, 4)]).toEqual([1, 1, 2, 0]); // b2, charge 1, no name
    expect([...store.info.slice(4, 8)]).toEqual([1, 1, 3, 0]); // b3
    expect([...store.info.slice(8, 12)]).toEqual([0, 1, 2, 0]); // a2
    expect([...store.info.slice(12, 16)]).toEqual([2, 2, 3, 0]); // y3 at charge 2
    expect([...store.info.slice(16, 20)]).toEqual([3, 2, 0, 1]); // "precursor ion" 2+, name index 1
    expect(store.mz[5]).toBeCloseTo(147.1128, 3); // R4's single b ion
  });
});
