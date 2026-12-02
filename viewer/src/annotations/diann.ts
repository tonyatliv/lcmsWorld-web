/**
 * DIA-NN report reading (PLAN_FRAGMENTS 3.10, R2). Pure parsing plus a streaming
 * reader: the whole report is never held as one string. The reader takes a byte
 * `ReadableStream` (from a `File`, a `Response` or a transferred stream), splits lines
 * across chunk boundaries, decides the format from the first line and either collects
 * the report run by run (DIA-NN) or hands the bytes back for the other parsers.
 * It runs in the parse worker (R0); `handleParseRequest` wires it.
 *
 * Row rules (3.10): keep `Q.Value` <= 0.01 and `Channel.Q.Value` <= 0.01 when that
 * column exists; drop `Decoy` = 1 when it exists; keep the rows whose `Run` equals the
 * open file's run stem (case-insensitive). m/z: `Precursor.Mz` when the column exists,
 * else computed from the sequence (`mzCalculated`). `MS2.Scan` is not read.
 */
import { AnnotationError } from "./annotationError.ts";
import { RESIDUE_MASS, precursorMz, unimodMass } from "./masses.ts";
import type { Annotation, ParseResult } from "./parse.ts";

/** rows are kept at or below this q-value (3.10) */
export const DIA_Q_MAX = 0.01;

/** progress every 100 MB read (3.10); units in the message are decimal MB/GB */
export const DIA_PROGRESS_EVERY = 100e6;

/** DIA-NN standard SILAC channel masses (Part 2, from the run's `--channels` line) */
const SILAC_MASS: Record<string, number> = {
  "SILAC-K-L": 0,
  "SILAC-K-M": 4.025107,
  "SILAC-K-H": 8.014199,
  "SILAC-R-L": 0,
  "SILAC-R-M": 6.020129,
  "SILAC-R-H": 10.008269,
};

/** the DIA-NN header: tab-separated, carrying these four columns (3.10) */
export function isDiannHeader(line: string): boolean {
  if (!line.includes("\t")) return false;
  const cols = new Set(line.split("\t"));
  return cols.has("Run") && cols.has("Modified.Sequence") && cols.has("Precursor.Charge") && cols.has("RT");
}

/** mass of a bracketed modification name (3.10): UniMod:N via 3.2, SILAC channels, else null */
export function diaModMass(name: string): number | null {
  const s = SILAC_MASS[name];
  if (s !== undefined) return s;
  return unimodMass(name);
}

/**
 * The bracketed modifications of a `Modified.Sequence`, in order. `pos` is the
 * 1-based index of the residue before the bracket (0 when the bracket comes before
 * the first residue, 3.10); letters inside brackets do not count as residues.
 */
export function diaModifications(modSeq: string): { name: string; pos: number; mass: number | null }[] {
  const out: { name: string; pos: number; mass: number | null }[] = [];
  let pos = 0;
  let i = 0;
  while (i < modSeq.length) {
    const c = modSeq[i];
    if (c === "(") {
      const j = modSeq.indexOf(")", i + 1);
      const name = modSeq.slice(i + 1, j < 0 ? undefined : j);
      out.push({ name, pos, mass: diaModMass(name) });
      if (j < 0) break; // unbalanced bracket: the rest is the name
      i = j + 1;
    } else {
      pos++;
      i++;
    }
  }
  return out;
}

/** Splits decoded text into lines, holding the part after the last newline until the
 * next chunk (3.10: "splits lines across chunk boundaries"). Strips CR and one BOM. */
export class LineSplitter {
  private tail = "";
  private first = true;

  push(text: string): string[] {
    if (this.first) {
      this.first = false;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    const parts = (this.tail + text).split("\n");
    this.tail = parts.pop() ?? "";
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].endsWith("\r")) parts[i] = parts[i].slice(0, -1);
    }
    return parts;
  }

  /** the last line of the stream, when it has no trailing newline */
  flush(): string[] {
    const t = this.tail.endsWith("\r") ? this.tail.slice(0, -1) : this.tail;
    this.tail = "";
    return t === "" ? [] : [t];
  }
}

function num(s: string | undefined): number {
  if (s === undefined) return NaN;
  const t = s.trim();
  return t === "" ? NaN : Number(t);
}

/** the rows of one run while the run choice is still open, and of the chosen run */
class RowBucket {
  anns: Annotation[] = [];
  skipped = 0;
  badMod = 0;
  noIon = { charge: 0, residue: 0, mod: 0 };
  /** kept lines for the stored companion copy (N6), null when not collecting */
  lines: string[] | null = null;
}

export interface DiannOptions {
  /** run stem of the open file (`runStem(meta.source.name)`, case-insensitive match) */
  runStem: string;
  /** collect the header + kept lines of the chosen run for the stored companion copy (N6) */
  keepLines?: boolean;
}

/**
 * Feeds one DIA-NN report line at a time (header first) and assembles the parse
 * result. Run selection follows 3.10: rows whose Run matches the file's stem are
 * kept; until such a row is seen, the first run encountered is collected in the
 * expectation that it is the report's only run - a later matching row discards it
 * (its rows move to the other-runs count). At the end: one run and no match keeps it
 * with the banner warning; several runs and no match load nothing (the finish throws,
 * the banner lists up to 5 run names).
 */
export class DiannCollector {
  private readonly opts: DiannOptions;
  private readonly target: string;
  private cols: Record<string, number> | null = null;
  private sawHeader = false;
  private headerLine = "";
  private hasMzCol = false;
  private sawSilac = false;
  private badModTotal = 0;
  private targetHit = false;
  private provisional: RowBucket | null = null;
  private provisionalRun: string | null = null;
  private selected = new RowBucket();
  private orphanSkipped = 0; // rows with an empty Run cell
  private runsSeen = new Set<string>();
  private otherRuns = 0;

  constructor(opts: DiannOptions) {
    this.opts = opts;
    this.target = opts.runStem.toLowerCase();
    if (opts.keepLines) this.selected.lines = [];
  }

  /** one report line; the first line is the header */
  row(line: string): void {
    if (line === "") return;
    if (!this.sawHeader) {
      this.sawHeader = true;
      this.readHeader(line);
      return;
    }
    const f = line.split("\t");
    const run = (f[this.col("Run")] ?? "").trim();
    if (run === "") {
      this.orphanSkipped++;
      return;
    }
    if (this.runsSeen.size < 1000) this.runsSeen.add(run);
    if (this.targetHit) {
      if (run.toLowerCase() === this.target) this.keepRow(line, f, this.selected);
      else this.otherRuns++;
    } else if (this.target !== "" && run.toLowerCase() === this.target) {
      this.targetHit = true;
      if (this.provisional !== null) {
        // the rows collected so far belong to another run after all
        this.otherRuns += this.provisional.anns.length + this.provisional.skipped;
        this.provisional = null;
        this.provisionalRun = null;
      }
      this.keepRow(line, f, this.selected);
    } else if (this.provisional === null) {
      this.provisional = new RowBucket();
      if (this.opts.keepLines) this.provisional.lines = [];
      this.provisionalRun = run;
      this.keepRow(line, f, this.provisional);
    } else if (run.toLowerCase() === this.provisionalRun.toLowerCase()) {
      this.keepRow(line, f, this.provisional);
    } else {
      this.otherRuns++;
    }
  }

  private readHeader(line: string): void {
    this.headerLine = line;
    const cols: Record<string, number> = {};
    line.split("\t").forEach((c, i) => {
      if (!(c in cols)) cols[c] = i;
    });
    for (const need of ["Run", "Modified.Sequence", "Stripped.Sequence", "Precursor.Charge", "Q.Value", "RT"]) {
      if (!(need in cols)) throw new AnnotationError(`the DIA-NN report has no ${need} column`);
    }
    this.hasMzCol = "Precursor.Mz" in cols;
    this.cols = cols;
  }

  private col(name: string): number {
    return this.cols[name];
  }

  private keepRow(line: string, f: string[], bucket: RowBucket): void {
    const q = num(f[this.col("Q.Value")]);
    if (!(q <= DIA_Q_MAX)) {
      bucket.skipped++;
      return;
    }
    if ("Channel.Q.Value" in this.cols) {
      const chq = num(f[this.col("Channel.Q.Value")]);
      if (!(chq <= DIA_Q_MAX)) {
        bucket.skipped++;
        return;
      }
    }
    if ("Decoy" in this.cols && num(f[this.col("Decoy")]) === 1) {
      bucket.skipped++;
      return;
    }
    // kept (q-value filters passed): this line belongs in a stored companion copy,
    // even if a field below turns out unusable (the copy reparses to the same thing)
    if (bucket.lines !== null) bucket.lines.push(line);
    const run = (f[this.col("Run")] ?? "").trim();
    const modSeq = (f[this.col("Modified.Sequence")] ?? "").trim();
    const stripped = (f[this.col("Stripped.Sequence")] ?? "").trim().toUpperCase();
    const z = num(f[this.col("Precursor.Charge")]);
    const zOk = Number.isInteger(z) && z >= 1;
    const mods = diaModifications(modSeq);
    const unknownMod = mods.find((m) => m.mass === null) ?? null;
    if (mods.some((m) => m.name in SILAC_MASS && m.mass !== null)) this.sawSilac = true;
    const badResidue = stripped === "" || [...stripped].some((ch) => RESIDUE_MASS[ch] === undefined);
    const incomplete = !zOk || unknownMod !== null || badResidue;
    let mz: number;
    let calculated = false;
    if (this.hasMzCol) {
      mz = num(f[this.col("Precursor.Mz")]);
      if (!Number.isFinite(mz)) {
        bucket.skipped++;
        return;
      }
    } else {
      if (incomplete) {
        bucket.skipped++; // 3.10: no m/z can be computed, the row is not an annotation
        if (unknownMod !== null) {
          bucket.badMod++;
          this.badModTotal++;
        }
        return;
      }
      mz = precursorMz(stripped, mods.map((m) => [m.pos, m.mass] as [number, number]), z);
      calculated = true;
    }
    const rt = num(f[this.col("RT")]) * 60;
    if (!Number.isFinite(rt)) {
      bucket.skipped++;
      return;
    }
    const ann: Annotation = {
      mz,
      rt,
      label: modSeq,
      score: "CScore" in this.cols ? numOr(f[this.col("CScore")], () => 1 - q) : 1 - q,
      accession: (f[this.col("Protein.Ids")] ?? "").trim(),
      mods: mods.map((m) => m.name).join(", "),
      spectraData: run,
    };
    if ("RT.Start" in this.cols) {
      const s = num(f[this.col("RT.Start")]) * 60;
      if (Number.isFinite(s)) ann.rtStart = s;
    }
    if ("RT.Stop" in this.cols) {
      const s = num(f[this.col("RT.Stop")]) * 60;
      if (Number.isFinite(s)) ann.rtStop = s;
    }
    if (calculated) ann.mzCalculated = true;
    if (!incomplete) {
      ann.charge = z;
      ann.seq = stripped;
      ann.modDeltas = mods.map((m) => [m.pos, m.mass] as [number, number]).sort((x, y) => x[0] - y[0]);
    } else if (this.hasMzCol) {
      // 3.1: the row keeps its label and m/z but gets no ions, counted per reason
      if (!zOk) bucket.noIon.charge++;
      if (badResidue) bucket.noIon.residue++;
      if (unknownMod !== null) bucket.noIon.mod++;
    }
    bucket.anns.push(ann);
  }

  /** the parse result; throws (3.10) when no run matches and the report has several */
  finish(): ParseResult {
    if (this.cols === null) throw new AnnotationError("the DIA-NN report has no header line");
    const warnings: string[] = [];
    let anns: Annotation[];
    let skipped: number;
    let noIon = { charge: 0, residue: 0, mod: 0 };
    let lines: string[] | null = null;
    if (this.targetHit) {
      anns = this.selected.anns;
      skipped = this.selected.skipped;
      noIon = this.selected.noIon;
      lines = this.selected.lines;
    } else if (this.provisional === null) {
      anns = [];
      skipped = this.orphanSkipped;
    } else if (this.runsSeen.size > 1) {
      const names = [...this.runsSeen].slice(0, 5).join(", ");
      const more = this.runsSeen.size > 5 ? ", ..." : "";
      throw new AnnotationError(`none of the runs in the DIA-NN report is this file's "${this.opts.runStem}" (the report has: ${names}${more})`);
    } else {
      anns = this.provisional.anns;
      skipped = this.provisional.skipped;
      noIon = this.provisional.noIon;
      lines = this.provisional.lines;
      warnings.push(`report run ${this.provisionalRun} does not match this file's name ${this.opts.runStem}`);
    }
    skipped += this.orphanSkipped;
    if (this.sawSilac) warnings.push("SILAC channel masses assumed: DIA-NN standard L/M/H");
    if (this.badModTotal > 0) warnings.push(`${this.badModTotal} rows skipped: no known mass for their modifications`);
    const result: ParseResult = { annotations: anns, format: "diann", rtUnit: "seconds", skipped, warnings, noIon };
    if (this.otherRuns > 0) result.otherRuns = this.otherRuns;
    if (lines !== null) result.companionText = [this.headerLine, ...lines].join("\n") + "\n";
    return result;
  }
}

function numOr(s: string | undefined, fallback: () => number): number {
  const v = num(s);
  return Number.isFinite(v) ? v : fallback();
}

/**
 * Parse a DIA-NN report that is already one string (the bytes path: a stored
 * companion copy reload, or any bytes input whose header says DIA-NN).
 */
export function parseDiannText(text: string, runStem: string, keepLines = false): ParseResult {
  const splitter = new LineSplitter();
  const collector = new DiannCollector({ runStem, keepLines });
  const CHUNK = 8 << 20; // feed in slices so the line array stays bounded
  for (let i = 0; i < text.length; i += CHUNK) {
    for (const line of splitter.push(i + CHUNK < text.length ? text.slice(i, i + CHUNK) : text.slice(i))) collector.row(line);
  }
  for (const line of splitter.flush()) collector.row(line);
  return collector.finish();
}

// ------------------------------------------------------------------------ streaming

export interface DiannProgress {
  bytesDone: number;
  bytesTotal: number | null;
  /** banner text; only the DIA-NN path sets it (3.10) */
  message?: string;
}

/** "Reading DIA-NN report: 1.2 of 2.8 GB" (3.10); decimal MB/GB, as the plan numbers say */
export function diannProgressMessage(bytesDone: number, bytesTotal: number | null): string {
  const fmt = (b: number): [string, string] => (b >= 1e9 ? [(b / 1e9).toFixed(1), "GB"] : [String(Math.round(b / 1e6)), "MB"]);
  if (bytesTotal === null) {
    const [v, u] = fmt(bytesDone);
    return `Reading DIA-NN report: ${v} ${u} read`;
  }
  const [dv, du] = fmt(bytesDone);
  const [tv, tu] = fmt(bytesTotal);
  const both = du === tu ? `${dv} of ${tv} ${du}` : `${dv} ${du} of ${tv} ${tu}`;
  return `Reading DIA-NN report: ${both}`;
}

export interface ByteStreamOptions {
  runStem: string;
  bytesTotal: number | null;
  keepLines?: boolean;
  /** test hook: bytes between progress reports (default DIA_PROGRESS_EVERY) */
  progressEveryBytes?: number;
  onProgress?: (p: DiannProgress) => void;
}

export type ByteStreamOutcome = { kind: "diann"; result: ParseResult } | { kind: "bytes"; bytes: Uint8Array };

/**
 * Read a whole annotation byte stream once (3.10). Peeks the first line: a DIA-NN
 * header collects the report through a `DiannCollector` with line splitting across
 * chunks and a progress message every 100 MB; anything else (including gzip, whose
 * magic is checked first) is returned as one byte array for `parseAnnotations`.
 * The stream may be a `File.stream()`, a `Response.body` or a transferred stream.
 */
export async function readAnnotationByteStream(stream: ReadableStream<Uint8Array>, opts: ByteStreamOptions): Promise<ByteStreamOutcome> {
  const reader = stream.getReader();
  // head: everything up to and including the first newline (or the whole file)
  const head: Uint8Array[] = [];
  let headLen = 0;
  let nl = -1; // index of the first newline inside the head bytes
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const idx = value.indexOf(0x0a);
    head.push(value);
    if (idx >= 0) {
      nl = headLen + idx;
      headLen += value.length;
      break;
    }
    headLen += value.length;
  }
  const headBytes = concat(head, headLen);
  const gzip = headBytes.length >= 2 && headBytes[0] === 0x1f && headBytes[1] === 0x8b;
  const firstLine = headBytes.length === 0 ? "" : new TextDecoder("utf-8", { fatal: false }).decode(nl < 0 ? headBytes : headBytes.subarray(0, nl));
  if (!gzip && isDiannHeader(firstLine)) {
    const collector = new DiannCollector({ runStem: opts.runStem, keepLines: opts.keepLines });
    collector.row(firstLine);
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const splitter = new LineSplitter();
    const feed = (lines: string[]): void => {
      for (const line of lines) collector.row(line);
    };
    feed(splitter.push(decoder.decode(nl < 0 ? new Uint8Array(0) : headBytes.subarray(nl + 1), { stream: true })));
    const every = opts.progressEveryBytes ?? DIA_PROGRESS_EVERY;
    let done = headLen;
    let lastReport = 0;
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      done += value.length;
      feed(splitter.push(decoder.decode(value, { stream: true })));
      if (done - lastReport >= every) {
        lastReport = done;
        opts.onProgress?.({ bytesDone: done, bytesTotal: opts.bytesTotal, message: diannProgressMessage(done, opts.bytesTotal) });
      }
    }
    decoder.decode(); // flush a split code point
    for (const line of splitter.flush()) collector.row(line);
    return { kind: "diann", result: collector.finish() };
  }
  // everything else (csv/tsv/mzTab/mzid/gzip): collect the bytes and parse as before
  const chunks = [headBytes];
  let total = headLen;
  const PLAIN_EVERY = 8 << 20;
  let lastReport = 0;
  for (;;) {
    const { done: end, value } = await reader.read();
    if (end) break;
    chunks.push(value);
    total += value.length;
    if (total - lastReport >= PLAIN_EVERY) {
      lastReport = total;
      // no message: only the DIA-NN path tells the user about progress (3.10)
      opts.onProgress?.({ bytesDone: total, bytesTotal: opts.bytesTotal });
    }
  }
  opts.onProgress?.({ bytesDone: total, bytesTotal: opts.bytesTotal }); // R0 behaviour: one report at the end
  return { kind: "bytes", bytes: concat(chunks, total) };
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
