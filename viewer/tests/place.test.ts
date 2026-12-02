import { describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotations/parse.ts";
import { placeBySpectrum, runStem } from "../src/annotations/place.ts";
import type { Ms2Index } from "../src/format/ms2.ts";
import type { ScanTable } from "../src/format/scans.ts";

function ms2(rt: number[], mz: number[], spectrumIndex: number[]): Ms2Index {
  return {
    count: rt.length,
    rt: Float64Array.from(rt),
    precursorMz: Float64Array.from(mz),
    isoLo: new Float32Array(rt.length).fill(NaN),
    isoHi: new Float32Array(rt.length).fill(NaN),
    spectrumIndex: Uint32Array.from(spectrumIndex),
    parentIndex: new Uint32Array(rt.length),
    window: new Uint16Array(rt.length),
    charge: new Uint8Array(rt.length),
    flags: new Uint8Array(rt.length),
    block: new Uint32Array(rt.length),
    firstPeak: new Uint32Array(rt.length),
    nPeaks: new Uint32Array(rt.length),
    collisionEnergy: new Float32Array(rt.length),
    precursorIntensity: new Float32Array(rt.length),
  };
}

function scans(rt: number[], spectrumIndex: number[]): ScanTable {
  return {
    scanCount: rt.length,
    rt: Float64Array.from(rt),
    rtEnd: Float64Array.from(rt),
    spectrumIndex: Uint32Array.from(spectrumIndex),
    nPoints: new Uint32Array(rt.length),
    tic: new Float32Array(rt.length),
    flags: new Uint32Array(rt.length),
  };
}

const ann = (over: Partial<Annotation>): Annotation => ({
  mz: 500,
  rt: NaN,
  label: "PEPTIDEK",
  score: null,
  accession: "",
  mods: "",
  ...over,
});

describe("runStem", () => {
  it("drops folders, extensions and -YYYYMMDD", () => {
    expect(runStem("/x/Y_01-20141210.mzML")).toBe("Y_01");
    expect(runStem("Y_01.raw")).toBe("Y_01");
    expect(runStem("run.mzXML.gz")).toBe("run");
    expect(runStem("data.d")).toBe("data");
    expect(runStem("noext")).toBe("noext");
  });
});

describe("placeBySpectrum", () => {
  const ids = new Map<string, number>([
    ["controllerType=0 controllerNumber=1 scan=5", 4],
    ["controllerType=0 controllerNumber=1 scan=7", 6],
  ]);
  // M2IX rows: spectrum_index 4 -> row 0 (rt 60, mz 432.1); 6 -> row 1
  const m2 = ms2([60, 90], [432.1, 555.5], [4, 6]);
  // SCAN: spectrum_index 0,1,2,4,6,...  -> index 2 is an MS1-only spectrum (rt 30)
  const sc = scans([0, 15, 30, 60, 90], [0, 1, 2, 4, 6]);
  const base = { sourceName: "run_a.mzML", ids, ms2: m2, scans: sc };

  it("exact ID places rt and precursor m/z and keeps the M2IX row", () => {
    const r = placeBySpectrum([ann({ spectrumId: "controllerType=0 controllerNumber=1 scan=5", mz: NaN })], base);
    expect(r.unmatched).toBe(0);
    expect(r.placed[0].rt).toBe(60);
    expect(r.placed[0].mz).toBe(432.1);
    expect(r.placed[0].spectrumIndex).toBe(0);
  });

  it("scan=N fallback matches the stored ID ending in scan=N", () => {
    const r = placeBySpectrum([ann({ spectrumId: "scan=7" })], base);
    expect(r.placed[0].rt).toBe(90);
    expect(r.placed[0].mz).toBe(500); // given (finite) m/z is kept as is
  });

  it("an MS1 spectrum ID gives rt only", () => {
    const ids2 = new Map([...ids, ["scan=2", 2]]);
    const r = placeBySpectrum([ann({ spectrumId: "scan=2", mz: 111 })], { ...base, ids: ids2 });
    expect(r.placed[0].rt).toBe(30);
    expect(r.placed[0].mz).toBe(111);
    expect(r.placed[0].spectrumIndex).toBeUndefined();
  });

  it("unknown IDs count as unmatched", () => {
    const r = placeBySpectrum([ann({ spectrumId: "scan=999" })], base);
    expect(r.unmatched).toBe(1);
    expect(r.placed).toHaveLength(0);
  });

  it("R4 (3.6a): a row that already carries an RT is linked by its native ID too", () => {
    const r = placeBySpectrum([ann({ rt: 12, spectrumId: "controllerType=0 controllerNumber=1 scan=5", mz: 432.2 })], base);
    expect(r.placed[0].rt).toBe(12); // its own RT survives (only the link is added)
    expect(r.placed[0].mz).toBe(432.2);
    expect(r.placed[0].spectrumIndex).toBe(0);
    expect(r.placed[0].placedBy).toBe("native");
  });

  it("R4 (3.6b): the scan= fallback needs this run; another run's rows are not linked that way", () => {
    const withRun = placeBySpectrum([ann({ rt: 90, spectrumId: "scan=7", spectraData: "run_a.mzML" })], base);
    expect(withRun.placed[0].spectrumIndex).toBe(1);
    expect(withRun.placed[0].placedBy).toBe("scan");
    const otherRun = placeBySpectrum([ann({ rt: 90, spectrumId: "scan=7", spectraData: "elsewhere.mzML" })], base);
    expect(otherRun.placed[0].spectrumIndex).toBeUndefined();
    expect(otherRun.placed[0].rt).toBe(90); // the row itself still loads, unlinked
  });

  it("index=N of an mgf is never read as a scan number (3.6)", () => {
    // SIDS holds the real controller IDs; an "index=" ID must not suffix-match scan=46251
    const r = placeBySpectrum([ann({ spectrumId: "index=46251" })], base);
    expect(r.unmatched).toBe(1);
    // nor a fraction:scan pair (PEAKS)
    const suffix = placeBySpectrum([ann({ spectrumId: "F1:5" })], base);
    expect(suffix.placed).toHaveLength(0);
    expect(suffix.unmatched).toBe(1);
  });

  it("one spectraData group is kept", () => {
    const r = placeBySpectrum([ann({ spectrumId: "scan=5", spectraData: "run_a.mzML" })], base);
    expect(r.otherRuns).toBe(0);
    expect(r.placed).toHaveLength(1);
  });

  it("two groups: keep the one whose stem equals the source name", () => {
    const list = [
      ann({ spectrumId: "scan=5", spectraData: "/in/run_a.mzML" }),
      ann({ spectrumId: "scan=7", spectraData: "/in/run_b.mzML" }),
    ];
    const r = placeBySpectrum(list, base);
    expect(r.otherRuns).toBe(1);
    expect(r.placed).toHaveLength(1);
    expect(r.placed[0].rt).toBe(60);
  });

  it("the -YYYYMMDD case: name run_a-20240101.mzML matches source run_a.raw", () => {
    const list = [
      ann({ spectrumId: "scan=5", spectraData: "run_a-20240101.mzML" }),
      ann({ spectrumId: "scan=7", spectraData: "other_run.mzML" }),
    ];
    const r = placeBySpectrum(list, { ...base, sourceName: "run_a.raw" });
    expect(r.otherRuns).toBe(1);
    expect(r.placed[0].rt).toBe(60);
  });

  it("two groups, no stem match but long common prefix: keep the closest", () => {
    const list = [
      ann({ spectrumId: "scan=5", spectraData: "run_abcdefghij.mzML" }),
      ann({ spectrumId: "scan=7", spectraData: "zzz_other.mzML" }),
    ];
    const r = placeBySpectrum(list, { ...base, sourceName: "run_abcdefgh.mzML" });
    expect(r.otherRuns).toBe(1);
    expect(r.placed[0].rt).toBe(60);
  });

  it("no match at all: keep everything with the warning", () => {
    const list = [
      ann({ spectrumId: "scan=5", spectraData: "aaaa1111.mzML" }),
      ann({ spectrumId: "scan=7", spectraData: "bbbb2222.mzML" }),
    ];
    const r = placeBySpectrum(list, { ...base, sourceName: "zzz9999.mzML" });
    expect(r.otherRuns).toBe(0);
    expect(r.warnings[0]).toContain("could not tell which results belong to this run; showing all 2 runs");
    // R4 (3.6b): with the run unknown, the scan= fallback must not guess either -
    // rows without their own RT are reported unmatched instead of linked by guesswork
    expect(r.placed).toHaveLength(0);
    expect(r.unmatched).toBe(2);
    const withRt = placeBySpectrum(
      [ann({ spectrumId: "scan=5", spectraData: "aaaa1111.mzML", rt: 61 }), ann({ spectrumId: "scan=7", spectraData: "bbbb2222.mzML", rt: 91 })],
      { ...base, sourceName: "zzz9999.mzML" },
    );
    expect(withRt.placed).toHaveLength(2); // rows that carry their own RT still load
    expect(withRt.placed.every((a) => a.spectrumIndex === undefined)).toBe(true);
  });

  it("no SIDS at all: every ID-only annotation is unmatched", () => {
    const r = placeBySpectrum([ann({ spectrumId: "scan=5" })], { ...base, ids: null });
    expect(r.unmatched).toBe(1);
    expect(r.placed).toHaveLength(0);
  });
});
