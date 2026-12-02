// R2 (PLAN_FRAGMENTS 3.10): DIA-NN report parsing and the streaming reader. The unit
// tests the stage names: header detection; modification positions (a residue
// modification, two modifications on one peptide, a position-0 modification); SILAC
// names; an unknown name; run selection (match, single non-matching run, several
// non-matching runs); a line split across two stream chunks; the .parquet error.
import { describe, expect, it } from "vitest";
import { DiannCollector, LineSplitter, diaModifications, diannProgressMessage, isDiannHeader, parseDiannText, readAnnotationByteStream } from "../src/annotations/diann.ts";
import { handleParseRequest, type ParseProgress } from "../src/annotations/parseWorker.ts";
import { AnnotationError } from "../src/annotations/annotationError.ts";
import { precursorMz } from "../src/annotations/masses.ts";

const COLS = ["File.Name", "Run", "Modified.Sequence", "Stripped.Sequence", "Precursor.Charge", "Q.Value", "RT", "RT.Start", "RT.Stop", "CScore", "Protein.Ids"];

function report(header: string[], rows: string[][]): string {
  return [header.join("\t"), ...rows.map((r) => r.join("\t"))].join("\n") + "\n";
}

/** one row of the base header, q 0.001, RT 10 min, CScore 0.8, protein P1 */
function row(run: string, modSeq: string, stripped: string, z: string, over: Partial<Record<"q" | "rt" | "rtStart" | "rtStop" | "cscore" | "prot", string>> = {}): string[] {
  return ["f.raw", run, modSeq, stripped, z, over.q ?? "0.001", over.rt ?? "10", over.rtStart ?? "9", over.rtStop ?? "11", over.cscore ?? "0.8", over.prot ?? "P1"];
}

function bytesOf(...texts: string[]): Uint8Array {
  const parts = texts.map((t) => new TextEncoder().encode(t));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) c.enqueue(chunks[i++]);
      else c.close();
    },
  });
}

describe("header detection (3.10)", () => {
  it("needs the four columns, tab-separated", () => {
    expect(isDiannHeader(COLS.join("\t"))).toBe(true);
    expect(isDiannHeader(COLS.filter((c) => c !== "RT").join("\t"))).toBe(false);
    expect(isDiannHeader(COLS.filter((c) => c !== "Precursor.Charge").join("\t"))).toBe(false);
    expect(isDiannHeader(COLS.filter((c) => c !== "Run").join("\t"))).toBe(false);
    expect(isDiannHeader(COLS.filter((c) => c !== "Modified.Sequence").join("\t"))).toBe(false);
    expect(isDiannHeader("Run\tModified.Sequence\tPrecursor.Charge\tRT")).toBe(true); // a short header still counts
    expect(isDiannHeader("m/z\trt\tcharge")).toBe(false); // the generic TSV header
    expect(isDiannHeader("Run Modified.Sequence Precursor.Charge RT")).toBe(false); // spaces, not tabs
    expect(isDiannHeader("")).toBe(false);
  });
});

describe("modification positions and names (3.10)", () => {
  it("a bracketed name applies to the residue before it; names inside brackets are not residues", () => {
    const mods = diaModifications("PEPTK(UniMod:4)IDEK");
    expect(mods).toEqual([{ name: "UniMod:4", pos: 5, mass: 57.021464 }]);
  });
  it("two modifications on one peptide, in order", () => {
    const mods = diaModifications("PEPTK(UniMod:4)IDEK(SILAC-K-M)R");
    expect(mods.map((m) => [m.pos, m.name, m.mass])).toEqual([
      [5, "UniMod:4", 57.021464],
      [9, "SILAC-K-M", 4.025107],
    ]);
  });
  it("a bracket before the first residue is position 0", () => {
    expect(diaModifications("(UniMod:1)PEPTK")).toEqual([{ name: "UniMod:1", pos: 0, mass: 42.010565 }]);
  });
  it("the SILAC channel names carry DIA-NN's standard masses", () => {
    const got = diaModifications("K(SILAC-K-L)R(SILAC-R-L)K(SILAC-K-M)R(SILAC-R-M)K(SILAC-K-H)R(SILAC-R-H)")
      .map((m) => `${m.pos}:${m.mass}`)
      .join(" ");
    expect(got).toBe("1:0 2:0 3:4.025107 4:6.020129 5:8.014199 6:10.008269");
  });
  it("an unknown name has no mass", () => {
    expect(diaModifications("PEPT(Glycan:Q)K")[0].mass).toBeNull();
  });
  it("an unbalanced bracket keeps the rest as the name", () => {
    expect(diaModifications("PEPT(Oxidation")[0]).toEqual({ name: "Oxidation", pos: 4, mass: null });
  });
});

describe("parsing rows (3.10)", () => {
  const text = report(COLS, [row("t", "PEPT(SILAC-K-M)K(UniMod:4)R", "PEPTKR", "2")]);

  it("maps the fields the plan names", () => {
    const r = parseDiannText(text, "t");
    expect(r.format).toBe("diann");
    expect(r.rtUnit).toBe("seconds");
    expect(r.annotations).toHaveLength(1);
    const a = r.annotations[0];
    expect(a.label).toBe("PEPT(SILAC-K-M)K(UniMod:4)R"); // label = Modified.Sequence, not cut
    expect(a.seq).toBe("PEPTKR");
    expect(a.charge).toBe(2);
    expect(a.modDeltas).toEqual([
      [4, 4.025107],
      [5, 57.021464],
    ]);
    expect(a.rt).toBeCloseTo(600, 9); // RT is minutes, ×60
    expect(a.rtStart).toBeCloseTo(540, 9);
    expect(a.rtStop).toBeCloseTo(660, 9);
    expect(a.score).toBe(0.8); // CScore
    expect(a.accession).toBe("P1"); // Protein.Ids
    expect(a.mods).toBe("SILAC-K-M, UniMod:4"); // the bracketed names, joined
    expect(a.spectraData).toBe("t"); // Run
    expect(a.spectrumId).toBeUndefined(); // no spectrum ID in a DIA-NN report
    expect(a.mzCalculated).toBe(true); // no Precursor.Mz column in 1.8
    expect(a.mz).toBeCloseTo(precursorMz("PEPTKR", [[4, 4.025107], [5, 57.021464]], 2), 9);
    expect(r.warnings.join(" ")).toContain("SILAC channel masses assumed: DIA-NN standard L/M/H");
  });

  it("drops rows by q-value, channel q-value and decoy, and counts them", () => {
    const hdr = [...COLS, "Channel.Q.Value", "Decoy"];
    const withExtra = (r: string[], chq: string, dec: string): string[] => [...r, chq, dec];
    const t = report(hdr, [
      withExtra(row("t", "AAAAK", "AAAAK", "2"), "0.001", "0"), // kept
      withExtra(row("t", "BBBBK", "BBBBK", "2", { q: "0.5" }), "0.001", "0"), // Q.Value > 0.01
      withExtra(row("t", "CCCCK", "CCCCK", "2"), "0.5", "0"), // Channel.Q.Value > 0.01
      withExtra(row("t", "DDDDK", "DDDDK", "2"), "NA", "0"), // not a number: not <= 0.01
      withExtra(row("t", "EEEEK", "EEEEK", "2"), "0.001", "1"), // decoy
      withExtra(row("t", "FFFFK", "FFFFK", "2"), "0.01", "0"), // exactly 0.01 is kept
    ]);
    const r = parseDiannText(t, "t");
    expect(r.annotations.map((a) => a.label)).toEqual(["AAAAK", "FFFFK"]);
    expect(r.skipped).toBe(4);
  });

  it("an unknown modification name skips the row (there is no m/z to compute) and is counted", () => {
    const r = parseDiannText(report(COLS, [row("t", "PEPT(Glycan:Q)K", "PEPTK", "2"), row("t", "QEK", "QEK", "2")]), "t");
    expect(r.annotations.map((a) => a.label)).toEqual(["QEK"]);
    expect(r.skipped).toBe(1);
    expect(r.warnings.join(" ")).toContain("1 rows skipped: no known mass for their modifications");
  });

  it("skips a row whose charge or residues are unusable when the m/z must be computed", () => {
    const r = parseDiannText(report(COLS, [row("t", "PEXTK", "PEXTK", "2"), row("t", "PEPTK", "PEPTK", "0"), row("t", "PEPTK", "PEPTK", "2")]), "t");
    expect(r.annotations.map((a) => a.label)).toEqual(["PEPTK"]);
    expect(r.skipped).toBe(2);
  });

  it("a score of 1 - Q.Value when the file has no CScore column", () => {
    const hdr = COLS.filter((c) => c !== "CScore");
    const t = report(hdr, [["f.raw", "t", "AAAAK", "AAAAK", "2", "0.005", "10", "9", "11", "P1"]]);
    expect(parseDiannText(t, "t").annotations[0].score).toBeCloseTo(0.995, 9);
  });

  it("uses Precursor.Mz when the column exists and counts the rows that get no ions (3.1)", () => {
    const hdr = [...COLS, "Precursor.Mz"];
    const t = report(hdr, [
      [...row("t", "PEPTK", "PEPTK", "2"), "505.28"], // exact m/z from the column
      [...row("t", "PEPT(Glycan:Q)K", "PEPTK", "2"), "505.28"], // unknown mod: kept, no ions
      [...row("t", "PEXTK", "PEXTK", "2"), "505.28"], // non-standard residue: kept, no ions
      [...row("t", "PEPTK", "PEPTK", "0"), "505.28"], // unknown charge: kept, no ions
      [...row("t", "OK", "OK", "2"), "NA"], // unusable m/z: the row is skipped
    ]);
    const r = parseDiannText(t, "t");
    expect(r.annotations).toHaveLength(4);
    expect(r.annotations.every((a) => a.mz === 505.28)).toBe(true);
    expect(r.annotations.every((a) => a.mzCalculated === undefined)).toBe(true);
    expect(r.annotations[0].modDeltas).toEqual([]); // complete fields, no modifications
    expect(r.annotations[1].seq).toBeUndefined(); // incomplete: no ion fields at all
    expect(r.noIon).toEqual({ charge: 1, residue: 1, mod: 1 });
    expect(r.skipped).toBe(1);
  });

  it("skips rows with no usable RT or Run, keeps one without RT.Start/RT.Stop", () => {
    const r = parseDiannText(
      report(COLS, [
        row("t", "AAAAK", "AAAAK", "2", { rt: "NA" }),
        row("", "BBBBK", "BBBBK", "2"),
        row("t", "CCCCK", "CCCCK", "2", { rtStart: "", rtStop: "" }),
      ]),
      "t",
    );
    expect(r.annotations.map((a) => a.label)).toEqual(["CCCCK"]);
    expect(r.annotations[0].rtStart).toBeUndefined();
    expect(r.annotations[0].rtStop).toBeUndefined();
    expect(r.skipped).toBe(2);
  });

  it("strips a BOM and accepts CRLF line endings", () => {
    const t = "\ufeff" + report(COLS, [row("t", "AAAAK", "AAAAK", "2")]).replace(/\n/g, "\r\n");
    const r = parseDiannText(t, "t");
    expect(r.annotations).toHaveLength(1);
    expect(r.annotations[0].label).toBe("AAAAK");
  });
});

describe("run selection (3.10)", () => {
  const two = (runA: string, runB: string): string =>
    report(COLS, [row(runA, "AAAAK", "AAAAK", "2"), row(runB, "BBBBK", "BBBBK", "2"), row(runA, "CCCCG", "CCCCG", "2", { q: "0.5" })]);

  it("keeps only the matching run's rows and counts the others", () => {
    const r = parseDiannText(two("myRun", "otherRun"), "myRun");
    expect(r.annotations.map((a) => a.label)).toEqual(["AAAAK"]);
    expect(r.otherRuns).toBe(1);
    expect(r.skipped).toBe(1); // myRun's q-filtered row
  });

  it("matches the run case-insensitively", () => {
    const r = parseDiannText(report(COLS, [row("MYrun", "AAAAK", "AAAAK", "2")]), "myRun");
    expect(r.annotations).toHaveLength(1);
    expect(r.otherRuns).toBeUndefined();
  });

  it("a single non-matching run is used, with the banner warning", () => {
    const r = parseDiannText(report(COLS, [row("lonely", "AAAAK", "AAAAK", "2")]), "myFile");
    expect(r.annotations.map((a) => a.label)).toEqual(["AAAAK"]);
    expect(r.warnings).toContain("report run lonely does not match this file's name myFile");
  });

  it("several non-matching runs load nothing, the banner lists up to 5 names", () => {
    const rows = ["a", "b", "c", "d", "e", "f"].map((run, i) => row(run, `PEP${i}K`, "PEPK", "2"));
    let err: unknown = null;
    try {
      parseDiannText(report(COLS, rows), "mine");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AnnotationError);
    const list = /\(the report has: ([^)]*)\)/.exec(String((err as Error).message));
    expect(list?.[1]).toBe("a, b, c, d, e, ..."); // up to 5 names
  });

  it("rows of a first run are discarded when the matching run appears later, and counted as other runs", () => {
    const r = parseDiannText(
      report(COLS, [row("first", "AAAAK", "AAAAK", "2"), row("first", "BBBBK", "BBBBK", "2", { q: "0.5" }), row("target", "CCCCG", "CCCCG", "2")]),
      "target",
    );
    expect(r.annotations.map((a) => a.label)).toEqual(["CCCCG"]);
    expect(r.otherRuns).toBe(2); // both first-run rows, the q-filtered one too
    expect(r.skipped).toBe(0);
  });

  it("a header without a Q.Value or Stripped.Sequence column is reported", () => {
    expect(() => parseDiannText(report(COLS.filter((c) => c !== "Q.Value"), [row("t", "A", "A", "2")]), "t")).toThrow(/no Q\.Value column/);
    expect(() => parseDiannText(report(COLS.filter((c) => c !== "Stripped.Sequence"), [row("t", "A", "A", "2")]), "t")).toThrow(/no Stripped\.Sequence column/);
  });
});

describe("stored companion copy (N6, 3.10)", () => {
  it("keeps the header and this run's kept lines only", () => {
    const t = report(COLS, [row("other", "AAAAK", "AAAAK", "2"), row("t", "BBBBK", "BBBBK", "2"), row("t", "CCCCG", "CCCCG", "2", { q: "0.5" })]);
    const keep = parseDiannText(t, "t", true);
    const drop = parseDiannText(t, "t", false);
    expect(drop.companionText).toBeUndefined();
    const lines = (keep.companionText ?? "").split("\n");
    expect(lines[0]).toBe(COLS.join("\t"));
    expect(lines.length).toBe(3); // header, one kept line, trailing newline
    expect(lines[1]).toBe(row("t", "BBBBK", "BBBBK", "2").join("\t"));
  });
});

describe("LineSplitter (3.10)", () => {
  it("holds a line split across chunks", () => {
    const sp = new LineSplitter();
    expect(sp.push("ab\ncd")).toEqual(["ab"]);
    expect(sp.push("ef\ngh\n")).toEqual(["cdef", "gh"]);
    expect(sp.flush()).toEqual([]);
    sp.push("x");
    expect(sp.flush()).toEqual(["x"]); // the last line of a stream with no trailing newline
    expect(sp.flush()).toEqual([]);
  });
  it("strips CR and one BOM", () => {
    const sp = new LineSplitter();
    expect(sp.push("\ufeffa\r\nb\r")).toEqual(["a"]);
    expect(sp.flush()).toEqual(["b"]);
  });
});

const small = report(COLS, [row("t", "AAAAK", "AAAAK", "2")]);

describe("the streaming reader (3.10)", () => {
  it("a line split across two stream chunks is parsed whole", async () => {
    const bytes = bytesOf(small);
    const halves = [bytes.subarray(0, 17), bytes.subarray(17)]; // row 1 is split inside a field
    const out = await readAnnotationByteStream(streamOf(halves), { runStem: "t", bytesTotal: bytes.length });
    expect(out.kind).toBe("diann");
    if (out.kind !== "diann") return;
    expect(out.result.annotations.map((a) => a.label)).toEqual(["AAAAK"]);
  });

  it("tiny chunks (one byte each) still parse", async () => {
    const bytes = bytesOf(small);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i++) chunks.push(bytes.subarray(i, i + 1));
    const out = await readAnnotationByteStream(streamOf(chunks), { runStem: "t", bytesTotal: bytes.length });
    expect(out.kind).toBe("diann");
    if (out.kind !== "diann") return;
    expect(out.result.annotations).toHaveLength(1);
  });

  it("reports progress with the plan's wording, every progressEveryBytes", async () => {
    const bytes = bytesOf(small);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 16) chunks.push(bytes.subarray(i, i + 16)); // many chunks: the head ends at the first newline
    const progress: { bytesDone: number; message?: string }[] = [];
    await readAnnotationByteStream(streamOf(chunks), {
      runStem: "t",
      bytesTotal: bytes.length,
      progressEveryBytes: 10,
      onProgress: (p) => progress.push(p),
    });
    expect(progress.length).toBeGreaterThan(0);
    for (const p of progress) expect(p.message).toMatch(/^Reading DIA-NN report: [\d.]+( MB| GB)? of [\d.]+( MB| GB)?$/);
    // the last report may trail the end: the finish banner replaces it right away
    expect(progress.at(-1).bytesDone).toBeLessThanOrEqual(bytes.length);
  });

  it("diannProgressMessage formats decimal MB/GB like the plan's example", () => {
    expect(diannProgressMessage(1.2e9, 2.8e9)).toBe("Reading DIA-NN report: 1.2 of 2.8 GB");
    expect(diannProgressMessage(340e6, 2.8e9)).toBe("Reading DIA-NN report: 340 MB of 2.8 GB");
    expect(diannProgressMessage(1.2e9, null)).toBe("Reading DIA-NN report: 1.2 GB read");
  });

  it("a non-DIA-NN stream comes back as bytes for parseAnnotations (R0 behaviour kept)", async () => {
    const csv = "name,m/z,rt\np1,500.1,10\n";
    const progress: ParseProgress[] = [];
    const reply = await handleParseRequest({ kind: "stream", name: "a.csv", stream: streamOf([bytesOf(csv)]), bytesTotal: csv.length, runRtMaxSec: 1800 }, (p) => progress.push(p));
    if ("err" in reply) {
      expect.unreachable(reply.err);
      return;
    }
    expect(reply.result.format).toBe("csv");
    expect(progress.at(-1)).toEqual({ bytesDone: csv.length, bytesTotal: csv.length });
  });

  it("a File whose name says .tsv and whose header says DIA-NN parses through the stream", async () => {
    const f = new File([new Uint8Array(bytesOf(small))], "rep.tsv");
    const progress: ParseProgress[] = [];
    const reply = await handleParseRequest({ kind: "file", name: f.name, file: f, runRtMaxSec: 600, runStem: "t" }, (p) => progress.push(p));
    if ("err" in reply) {
      expect.unreachable(reply.err);
      return;
    }
    expect(reply.result.format).toBe("diann");
    expect(reply.result.annotations).toHaveLength(1);
    expect(progress).toEqual([]); // below 100 MB, no progress banner for the DIA path
  });

  it("keepCompanionLines comes back on the result for the stored copy", async () => {
    const reply = await handleParseRequest({ kind: "stream", name: "r.tsv", stream: streamOf([bytesOf(small)]), bytesTotal: small.length, runRtMaxSec: 600, runStem: "t", keepCompanionLines: true }, () => undefined);
    if ("err" in reply) {
      expect.unreachable(reply.err);
      return;
    }
    expect(reply.result.companionText).toContain(COLS.join("\t"));
  });
});

describe("the .parquet error (3.10)", () => {
  it("a .parquet input is refused without reading it, for every input kind", async () => {
    for (const input of [
      { kind: "bytes" as const, name: "report.parquet", bytes: new Uint8Array(0), runRtMaxSec: 0 },
      { kind: "stream" as const, name: "report.parquet", stream: streamOf([bytesOf(small)]), bytesTotal: small.length, runRtMaxSec: 0 },
    ]) {
      const reply = await handleParseRequest(input, () => undefined);
      if ("result" in reply) {
        expect.unreachable("the .parquet input was parsed");
        continue;
      }
      expect(reply.err).toBe("DIA-NN .parquet reports are not supported; export a .tsv report");
      expect(reply.annotationError).toBe(true);
    }
  });
});

describe("the collector rejects an empty stream", () => {
  it("no header line", () => {
    expect(() => new DiannCollector({ runStem: "t" }).finish()).toThrow(/no header line/);
    expect(() => parseDiannText("", "t")).toThrow(/no header line/);
  });
});
