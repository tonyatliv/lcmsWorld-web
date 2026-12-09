/**
 * Annotation file parsers (PLAN_ANNOTATIONS L1). Pure functions: no DOM, no globals, so
 * they run in Node (unit tests) and in the browser alike.
 *
 * Formats, chosen by name and content (see detectFormat):
 *   - CSV / TSV with a header row (column names as in the C++ lcmsWorld loader)
 *   - mzTab (PSM section preferred, else PEP section)
 *   - mzIdentML (.mzid), optionally gzip-compressed (.mzid.gz)
 * Any of them may be gzip-compressed; that is detected from the first two bytes.
 *
 * Retention times are returned in SECONDS.
 */
import { gunzipSync, strFromU8 } from "fflate";
import { RESIDUE_MASS, unimodMass } from "./masses.ts";
import { isDiannHeader, parseDiannText } from "./diann.ts";
import type { FragIonStore, FragTolerance, Ion } from "./fragments.ts";
import { AnnotationError } from "./annotationError.ts";

export { AnnotationError };

export interface Annotation {
  mz: number;
  /** retention time, seconds */
  rt: number;
  /** what is shown on screen: the peptide sequence or name */
  label: string;
  /** higher = more important; null when the file has no usable score */
  score: number | null;
  /** protein accession(s), "" when unknown */
  accession: string;
  /** modifications as text, "" when none */
  mods: string;
  /** MS2 view 1.5: the spectrum this identification came from (native ID) */
  spectrumId?: string;
  /** the SpectraData the result refers to (name, else file name from location) */
  spectraData?: string;
  /** set by placeBySpectrum: the M2IX row to select when the label is clicked */
  spectrumIndex?: number;
  /** (3.6) which link placed it: native ID (a) or scan= in the ID (b); rule c is
   * answered lazily by annotations/matchSpectra.ts and never stored here */
  placedBy?: "native" | "scan";
  // PLAN_FRAGMENTS 3.1. charge, seq and modDeltas are set TOGETHER, only when all of
  // them are known (a row that misses one gets none of them and thus no ions); the
  // per-reason counts land in ParseResult.noIon.
  /** peptide charge */
  charge?: number;
  /** full stripped sequence, upper case, never cut */
  seq?: string;
  /** (position, mass delta in Da); 0 = N-terminus, 1..n = residue, n+1 = C-terminus,
   * as in mzid; sorted by position; several entries may share a position */
  modDeltas?: [number, number][];
  /** "#rrggbb" set by an embedding host: the 3D label's dot, stem and border, and a
   * stripe on its panel row. Absent = the viewer's own colours. */
  color?: string;
  /** "#rrggbb" set by an embedding host: the 3D label's text. Absent = the ink colour. */
  labelColor?: string;
  /** fragment ions sent by an embedding host (`ions` message): used instead of the
   * stored or calculated ones. File parsers never set it. */
  hostIons?: Ion[];
  /** elution limits, seconds (DIA-NN reports only, R2) */
  rtStart?: number;
  rtStop?: number;
  /** the m/z was computed from the sequence, not read (R2) */
  mzCalculated?: true;
  /** (R7, 3.8) this row's stored ions in ParseResult.fragIons: offset and length.
   * Set only for rows whose file gave Fragmentation/IonType data. */
  ionStart?: number;
  ionCount?: number;
}

/** "host": identifications set by an embedding application over the embed protocol
 * (PLAN_EMBED 3.7) - no file format, so no parser ran */
export type AnnotationFormat = "csv" | "tsv" | "mztab" | "mzid" | "diann" | "host";

export interface ParseResult {
  annotations: Annotation[];
  format: AnnotationFormat;
  /** rows or identifications that could not be used (missing or bad values, decoys, failed threshold) */
  skipped: number;
  /** the unit the file's retention times were read in */
  rtUnit: "seconds" | "minutes";
  warnings: string[];
  /** (3.1) annotation rows that keep their label but get no ions, counted per reason;
   * a row with two reasons is counted in both */
  noIon: { charge: number; residue: number; mod: number };
  /** (3.4, mzid) the file's FragmentTolerance: the ion-matching tolerance it searched with */
  fragTolerance?: FragTolerance;
  /** (3.10, DIA-NN) rows belonging to other runs of the report, skipped */
  otherRuns?: number;
  /** (N6, DIA-NN) header + kept lines of this run, what gets stored next to a stored .lcms */
  companionText?: string;
  /** (R7, 3.8) ions stored by the file (mzid Fragmentation), shared by the rows that have them */
  fragIons?: FragIonStore;
}

/** Labels longer than this are cut (C++: 60). */
export const MAX_LABEL = 60;

export function parseAnnotations(name: string, bytes: Uint8Array, runRtMaxSec: number, runStem = ""): ParseResult {
  let data = bytes;
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data);
  let text = strFromU8(data);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // byte order mark
  const format = detectFormat(name.replace(/\.gz$/i, ""), text);
  if (format === "mzid") return parseMzid(text);
  if (format === "mztab") return parseMztab(text);
  if (format === "diann") return parseDiannText(text, runStem);
  return parseDelimited(text, format === "tsv" ? "\t" : ",", runRtMaxSec, format);
}

export function detectFormat(name: string, text: string): AnnotationFormat {
  const n = name.toLowerCase();
  const head = text.slice(0, 4096);
  if (n.endsWith(".mzid") || /<MzIdentML[\s>]/.test(head)) return "mzid";
  if (n.endsWith(".mztab") || /^MTD\t/m.test(head)) return "mztab";
  const firstLine = head.split(/\r?\n/, 1)[0] ?? "";
  if (isDiannHeader(firstLine)) return "diann"; // (3.10) before the generic CSV/TSV choice
  if (n.endsWith(".tsv") || firstLine.includes("\t")) return "tsv";
  return "csv";
}

// --------------------------------------------------------------------------- shared

/** exported for PLAN_EMBED 3.7: host items cut their label exactly like a file row */
export function cutLabel(s: string): string {
  const t = s.trim();
  return t.length > MAX_LABEL ? t.slice(0, MAX_LABEL - 1) + "…" : t;
}

function num(s: string | undefined): number {
  if (s === undefined) return NaN;
  const t = s.trim();
  if (t === "") return NaN;
  return Number(t);
}

/** Split one CSV/TSV line; double quotes group a field and "" is a literal quote. */
export function splitLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cur += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === delim) {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

/**
 * Parse a sequence field into a stripped sequence and modification deltas
 * (PLAN_FRAGMENTS R1). Understands the two in-sequence styles:
 *   - PEAKS: residues each optionally followed by "(+6.02)" (a delta in Da), and the
 *     cleavage context "K.PEPTIDEK.G" (a single residue before a leading dot and after
 *     a trailing dot is not part of the peptide).
 *   - mzTab (OpenMS): "(UNIMOD:4)" or "[UNIMOD:4]" after the modified residue;
 *     before the first residue it is the N-terminus (position 0).
 * Never throws; reports why a sequence cannot give ions (3.1): residues outside the 20
 * (badResidue) or modification specs with no known mass (unknownMod). The sequence is
 * upper case; a badResidue sequence may still contain the offending characters.
 */
export function parseSeqField(text: string): { seq: string; modDeltas: [number, number][]; badResidue: boolean; unknownMod: boolean } {
  const s = text.trim().toUpperCase();
  const tokens: ({ kind: "residue"; ch: string } | { kind: "dot" } | { kind: "mod"; spec: string })[] = [];
  let unknownMod = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "[") {
      const close = c === "(" ? ")" : "]";
      const end = s.indexOf(close, i);
      if (end < 0) {
        unknownMod = true; // an unbalanced bracket is not a modification we can use
        continue;
      }
      tokens.push({ kind: "mod", spec: s.slice(i + 1, end).trim() });
      i = end;
    } else if (c === ".") {
      tokens.push({ kind: "dot" });
    } else if (c !== " " && c !== "-") {
      // PEAKS tags use "-" as a placeholder for "no peptide" (a whole field of "-")
      tokens.push({ kind: "residue", ch: c });
    }
  }
  if (tokens.length === 0) return { seq: "", modDeltas: [], badResidue: true, unknownMod };
  // cleavage context: a single residue around a leading/trailing dot
  const drop = (a: number, b: number): void => {
    tokens.splice(a, b - a);
  };
  if (tokens.length > 2 && tokens[0].kind === "residue" && tokens[1].kind === "dot") drop(0, 2);
  if (tokens.length > 2 && tokens[tokens.length - 2].kind === "dot" && tokens[tokens.length - 1].kind === "residue") drop(tokens.length - 2, tokens.length);
  let seq = "";
  const modDeltas: [number, number][] = [];
  let badResidue = false;
  for (const t of tokens) {
    if (t.kind === "residue") {
      if (RESIDUE_MASS[t.ch] === undefined) badResidue = true;
      seq += t.ch;
    } else if (t.kind === "dot") {
      badResidue = true; // a dot that is not a context separator: not a sequence
    } else {
      const uni = unimodMass(t.spec);
      const delta = /^[-+]?\d+(\.\d+)?$/.test(t.spec) ? Number(t.spec) : Number.NaN;
      if (uni !== null) modDeltas.push([seq.length, uni]);
      else if (Number.isFinite(delta)) modDeltas.push([seq.length, delta]);
      else unknownMod = true;
    }
  }
  modDeltas.sort((a, b) => a[0] - b[0]);
  return { seq, modDeltas, badResidue, unknownMod };
}

// ------------------------------------------------------------------ CSV / TSV

/** Accepted column names (compared lower-case, trimmed). First match wins. From the C++
 * loader (Annotations.cpp loadTextBased), without its TOC-only names. */
const COLS = {
  label: ["peptide", "sequence", "name", "modified sequence", "label"],
  mz: ["m/z", "mz", "precursor m/z", "mass to charge", "mass_to_charge"],
  rt: ["rt", "retention time", "retention_time", "rt (min)", "rt [min]", "retention time (min)", "rt (s)", "rt (sec)", "retention time (s)"],
  score: ["score", "-10lgp", "local confidence(%)"],
  accession: ["accession", "protein accession", "proteins", "protein"],
  mods: ["ptm", "modifications", "mods"],
  id: ["spectrum id", "spectrumid", "scan", "scan number"],
  charge: ["charge", "z", "precursor charge"], // PEAKS: Z or z
};

function findCol(header: string[], names: string[]): number {
  for (const n of names) {
    const i = header.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

function parseDelimited(text: string, delim: string, runRtMaxSec: number, format: AnnotationFormat): ParseResult {
  const lines = text.split(/\r?\n/);
  let h = 0;
  while (h < lines.length && lines[h].trim() === "") h++;
  if (h >= lines.length) throw new AnnotationError("the file is empty");
  const header = splitLine(lines[h], delim).map((s) => s.trim().toLowerCase());
  const c = {
    label: findCol(header, COLS.label),
    mz: findCol(header, COLS.mz),
    rt: findCol(header, COLS.rt),
    score: findCol(header, COLS.score),
    accession: findCol(header, COLS.accession),
    mods: findCol(header, COLS.mods),
    id: findCol(header, COLS.id),
    charge: findCol(header, COLS.charge),
  };
  if (c.label < 0 || c.mz < 0 || c.rt < 0) {
    throw new AnnotationError(
      "this file does not have the required columns: a name (peptide, sequence or name), m/z, and RT " +
        `(found: ${header.join(", ")})`,
    );
  }
  const rtHeader = header[c.rt];
  let unit: "seconds" | "minutes" | null = null;
  if (/min/.test(rtHeader)) unit = "minutes";
  else if (/\((s|sec)\)/.test(rtHeader)) unit = "seconds";

  const rows: Annotation[] = [];
  let skipped = 0;
  let maxRt = 0;
  const noIon = { charge: 0, residue: 0, mod: 0 };
  for (let i = h + 1; i < lines.length; i++) {
    if (lines[i].trim() === "") continue;
    const cells = splitLine(lines[i], delim);
    const mz = num(cells[c.mz]);
    const rt = num(cells[c.rt]);
    const label = cells[c.label]?.trim() ?? "";
    if (!Number.isFinite(mz) || !Number.isFinite(rt) || mz <= 0 || rt < 0 || label === "") {
      skipped++;
      continue;
    }
    const score = c.score >= 0 ? num(cells[c.score]) : NaN;
    const idRaw = c.id >= 0 ? (cells[c.id] ?? "").trim() : "";
    const charge = c.charge >= 0 ? num(cells[c.charge]) : NaN;
    const okCharge = Number.isInteger(charge) && charge >= 1;
    const sq = parseSeqField(label);
    if (!okCharge) noIon.charge++;
    if (sq.badResidue) noIon.residue++;
    if (sq.unknownMod) noIon.mod++;
    const complete = okCharge && !sq.badResidue && !sq.unknownMod;
    rows.push({
      mz,
      rt,
      label: cutLabel(label),
      score: Number.isFinite(score) ? score : null,
      accession: c.accession >= 0 ? (cells[c.accession] ?? "").trim() : "",
      mods: c.mods >= 0 ? (cells[c.mods] ?? "").trim() : "",
      ...(idRaw === "" ? {} : { spectrumId: /^\d+$/.test(idRaw) ? `scan=${idRaw}` : idRaw }),
      ...(complete ? { charge, seq: sq.seq, modDeltas: sq.modDeltas } : {}),
    });
    maxRt = Math.max(maxRt, rt);
  }
  const warnings: string[] = [];
  if (unit === null) {
    // C++ rule: values above 1.3 x the run length in minutes must be seconds
    unit = runRtMaxSec > 0 && maxRt > (runRtMaxSec / 60) * 1.3 ? "seconds" : "minutes";
    warnings.push(`retention time unit not stated in the header; read as ${unit}`);
  }
  if (unit === "minutes") for (const r of rows) r.rt *= 60;
  return { annotations: rows, format, skipped, rtUnit: unit, warnings, noIon };
}

// ---------------------------------------------------------------------- mzTab

function parseMztab(text: string): ParseResult {
  const lines = text.split(/\r?\n/);
  // PSM section first (one row per identified spectrum), else the peptide section
  for (const [hdr, row, mzName] of [
    ["PSH", "PSM", "exp_mass_to_charge"],
    ["PEH", "PEP", "mass_to_charge"],
  ] as const) {
    const hi = lines.findIndex((l) => l.startsWith(hdr + "\t"));
    if (hi < 0) continue;
    const header = lines[hi].split("\t");
    const col = (n: string) => header.indexOf(n);
    const cSeq = col("sequence");
    const cMz = col(mzName) >= 0 ? col(mzName) : col("mass_to_charge");
    const cRt = col("retention_time");
    const cAcc = col("accession");
    const cMods = col("modifications");
    const cScore = header.findIndex((h) => h.startsWith("search_engine_score[1]") || h.startsWith("best_search_engine_score[1]"));
    const cRef = col("spectra_ref");
    const cCharge = col("charge"); // the PSM section has it; the peptide section usually does not
    if (cSeq < 0 || cMz < 0 || (cRt < 0 && cRef < 0)) continue;
    const out: Annotation[] = [];
    let skipped = 0;
    const noIon = { charge: 0, residue: 0, mod: 0 };
    for (const l of lines) {
      if (!l.startsWith(row + "\t")) continue;
      const cells = l.split("\t");
      const mz = num(cells[cMz]);
      const rt = cRt >= 0 ? num((cells[cRt] ?? "").split("|")[0]) : NaN; // a list of times: take the first
      const label = (cells[cSeq] ?? "").trim();
      // MS2 view 1.5: no retention_time is OK when spectra_ref gives a spectrum ID
      const ref = cRef >= 0 ? (cells[cRef] ?? "").trim() : "";
      const specId = ref.includes(":") ? ref.slice(ref.indexOf(":") + 1) : "";
      if (!Number.isFinite(mz) || (!Number.isFinite(rt) && specId === "") || label === "" || label === "null") {
        skipped++;
        continue;
      }
      const score = cScore >= 0 ? num(cells[cScore]) : NaN;
      const mods = cMods >= 0 ? (cells[cMods] ?? "").trim() : "";
      const charge = cCharge >= 0 ? num(cells[cCharge]) : NaN;
      const okCharge = Number.isInteger(charge) && charge >= 1;
      const sq = parseSeqField(label); // "[UNIMOD:35]" in the sequence gives positions and names
      if (!okCharge) noIon.charge++;
      if (sq.badResidue) noIon.residue++;
      if (sq.unknownMod) noIon.mod++;
      const complete = okCharge && !sq.badResidue && !sq.unknownMod;
      out.push({
        mz,
        rt, // mzTab retention_time is in seconds
        label: cutLabel(label),
        score: Number.isFinite(score) ? score : null,
        accession: cAcc >= 0 ? (cells[cAcc] ?? "").trim().replace(/^null$/, "") : "",
        mods: mods === "null" ? "" : mods,
        ...(specId === "" ? {} : { spectrumId: specId }),
        ...(complete ? { charge, seq: sq.seq, modDeltas: sq.modDeltas } : {}),
      });
    }
    return { annotations: out, format: "mztab", skipped, rtUnit: "seconds", warnings: [], noIon };
  }
  throw new AnnotationError("invalid mzTab file: no PSM or peptide section with sequence, m/z and retention_time");
}

// ------------------------------------------------------------------- mzIdentML

/** PSM score accessions, in order of preference (the C++ list). Higher is better for all. */
const SCORE_ACCESSIONS = ["MS:1002255", "MS:1002356", "MS:1002360", "MS:1002049", "MS:1002545"];
/** retention time / scan start time */
const RT_ACCESSIONS = ["MS:1000016", "MS:1000894", "MS:1000895", "MS:1000826", "MS:1000916", "MS:1001114"];

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) out[m[1]] = decodeXml(m[2]);
  return out;
}

function decodeXml(s: string): string {
  return s.indexOf("&") < 0
    ? s
    : s.replace(/&(lt|gt|amp|quot|apos);/g, (_, e: string) => ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" })[e] ?? "");
}

function localName(tag: string): string {
  const i = tag.indexOf(":");
  return i >= 0 ? tag.slice(i + 1) : tag;
}

interface Psm {
  rt: number;
  mz: number;
  /** the chargeState attribute; NaN when the file omits it (then: no ions, 3.1) */
  charge: number;
  /** MS2 view 1.5: the SpectrumIdentificationResult's spectrumID and spectraData_ref */
  spectrumId: string;
  spectraDataRef: string;
  peptideRef: string;
  evidenceRefs: string[];
  score: number | null;
  /** index in SCORE_ACCESSIONS of the score taken (lower = preferred) */
  scoreRank: number;
  pass: boolean;
  /** (R7) interleaved stored ions [mz, type, charge, position, nameIdx] (3.8) */
  ions?: number[];
}

/**
 * A small streaming tag scanner instead of a DOM parser: mzIdentML files can be hundreds
 * of megabytes, and DOMParser does not exist in workers or in Node.
 * One annotation per SpectrumIdentificationResult: its rank-1 item.
 */
function parseMzid(text: string): ParseResult {
  if (!/<(\w+:)?MzIdentML[\s>]/.test(text.slice(0, 65536))) throw new AnnotationError("not an mzIdentML file");
  const peptideSeq = new Map<string, string>();
  const peptideMods = new Map<string, string[]>();
  /** (position, monoisotopicMassDelta) of each Modification of a Peptide (3.1) */
  const peptideDeltas = new Map<string, [number, number][]>();
  /** peptides with a Modification whose position or mass the file does not give */
  const peptideBadMod = new Set<string>();
  const evidence = new Map<string, { dbRef: string; decoy: boolean }>();
  const dbAccession = new Map<string, string>();
  const spectraData = new Map<string, { name: string; location: string }>();
  const psms: Psm[] = [];
  let skipped = 0;
  let fragTol: FragTolerance | null = null;
  const warnings: string[] = [];
  // (R7, 3.8) Fragmentation/IonType. Ion types by accession (plan R7); any other
  // accession is "other", labelled with the cvParam name minus its "frag: " prefix.
  const ION_ACC: Record<string, number> = { "MS:1001229": 0, "MS:1001224": 1, "MS:1001220": 2 }; // a, b, y
  const ionNames: string[] = [""]; // spare-byte name table, index 0 = none
  const ionNameIdx = new Map<string, number>();
  let ionType: { charge: number[]; pos: number[]; mz: number[]; acc: string; name: string } | null = null;
  let ionEncWarned = false;
  const splitNums = (s: string): number[] => s.trim().split(/\s+/).map(Number);

  /** the current IonType element is complete: append its ions to the open item */
  const finishIonType = (): void => {
    if (ionType !== null && item !== null) {
      const code = ION_ACC[ionType.acc] ?? 3;
      const n = Math.min(ionType.pos.length, ionType.mz.length);
      // ions the scanner cannot read (an m/z encoding outside the two attribute forms):
      // report it once, and those rows fall back to calculated ions through 3.3
      if (n === 0 && ionType.pos.length > 0 && ionType.mz.length === 0 && !ionEncWarned) {
        warnings.push("stored ion m/z in an encoding this viewer does not read; those ions are calculated instead");
        ionEncWarned = true;
      }
      let nameIdx = 0;
      if (code === 3) {
        const nm = ionType.name.replace(/^frag:\s*/i, "");
        nameIdx = ionNameIdx.get(nm) ?? 0;
        if (nameIdx === 0 && ionNames.length < 256) {
          nameIdx = ionNames.length;
          ionNames.push(nm);
          ionNameIdx.set(nm, nameIdx);
        }
      }
      for (let i = 0; i < n; i++) {
        const c = ionType.charge.length === 1 ? ionType.charge[0] : (ionType.charge[i] ?? ionType.charge[0] ?? NaN);
        const mz = ionType.mz[i];
        if (!Number.isInteger(c) || c < 1 || !Number.isFinite(mz) || mz <= 0) continue;
        (item.ions ??= []).push(mz, code, c, Math.min(255, Math.max(0, Math.round(ionType.pos[i]))), nameIdx);
      }
    }
    ionType = null;
  };

  const stack: string[] = [];
  let peptideId = "";
  let inSeq = false;
  let seqText = "";
  // current SpectrumIdentificationResult: its RT may come before or after its items
  let sirRt = NaN;
  let sirSpecId = "";
  let sirDataRef = "";
  let sirItems: Psm[] = [];
  let item: Psm | null = null;

  const finishItem = (): void => {
    if (item) sirItems.push(item);
    item = null;
  };
  const finishResult = (): void => {
    for (const p of sirItems) {
      p.rt = sirRt;
      p.spectrumId = sirSpecId;
      p.spectraDataRef = sirDataRef;
      psms.push(p);
    }
    sirItems = [];
    sirRt = NaN;
    sirSpecId = "";
    sirDataRef = "";
  };

  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"]|"[^"]*")*?)(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (inSeq) seqText += text.slice(last, m.index);
    last = re.lastIndex;
    if (m[2] === undefined) continue; // comment or processing instruction
    const name = localName(m[2]);
    if (m[1] === "/") {
      if (name === "PeptideSequence") {
        inSeq = false;
        peptideSeq.set(peptideId, seqText.trim());
      } else if (name === "SpectrumIdentificationItem") {
        finishItem();
      } else if (name === "SpectrumIdentificationResult") {
        finishResult();
      } else if (name === "IonType") {
        finishIonType();
      }
      stack.pop();
      continue;
    }
    const a = attrs(m[3]);
    const parent = stack[stack.length - 1] ?? "";
    switch (name) {
      case "Peptide":
        peptideId = a.id ?? "";
        break;
      case "PeptideSequence":
        inSeq = true;
        seqText = "";
        break;
      case "Modification": {
        // location + monoisotopicMassDelta give the ion masses; a modification without
        // them (e.g. location="null", unlocalised) cannot explain ions -> count it (3.1)
        const pos = num(a.location);
        const delta = num(a.monoisotopicMassDelta);
        if (Number.isInteger(pos) && pos >= 0 && Number.isFinite(delta)) {
          const list = peptideDeltas.get(peptideId) ?? [];
          list.push([pos, delta]);
          peptideDeltas.set(peptideId, list);
        } else {
          peptideBadMod.add(peptideId);
        }
        break;
      }
      case "PeptideEvidence":
        if (a.id) evidence.set(a.id, { dbRef: a.dBSequence_ref ?? "", decoy: (a.isDecoy ?? "").toLowerCase() === "true" });
        break;
      case "DBSequence":
        if (a.id) dbAccession.set(a.id, a.accession ?? a.id);
        break;
      case "SpectraData":
        if (a.id) spectraData.set(a.id, { name: a.name ?? "", location: a.location ?? "" });
        break;
      case "SpectrumIdentificationResult":
        sirItems = [];
        sirRt = NaN;
        sirSpecId = a.spectrumID ?? "";
        sirDataRef = a.spectraData_ref ?? "";
        break;
      case "SpectrumIdentificationItem":
        item = null;
        // rank 1 only, and only the first rank-1 item of the result
        if ((a.rank === undefined || a.rank === "1") && sirItems.length === 0) {
          item = {
            rt: NaN,
            mz: num(a.experimentalMassToCharge),
            charge: num(a.chargeState),
            spectrumId: "",
            spectraDataRef: "",
            peptideRef: a.peptide_ref ?? "",
            evidenceRefs: [],
            score: null,
            scoreRank: SCORE_ACCESSIONS.length,
            pass: (a.passThreshold ?? "true").toLowerCase() !== "false",
          };
        }
        break;
      case "PeptideEvidenceRef":
        if (item && a.peptideEvidence_ref) item.evidenceRefs.push(a.peptideEvidence_ref);
        break;
      case "IonType": {
        // (R7) one element holds k ions: k index tokens, k m/z values, one charge
        ionType = item !== null ? { charge: [], pos: [], mz: [], acc: "", name: "" } : null;
        if (ionType !== null) {
          for (const t of (a.charge ?? "").trim().split(/\s+/)) if (t !== "") ionType.charge.push(Number(t));
          for (const t of (a.index ?? "").trim().split(/\s+/)) if (t !== "") ionType.pos.push(Number(t));
        }
        break;
      }
      case "FragmentArray": // PeptideShaker: the m/z list in the values attribute
        if (ionType !== null && /MZ/i.test(a.measure_ref ?? "") && a.values) ionType.mz = splitNums(a.values);
        break;
      case "param": // mzid 1.1: a param under fragmentIonMzValues or a FragmentArray
        if (ionType !== null && ionType.mz.length === 0 && (parent === "fragmentIonMzValues" || parent === "FragmentArray") && a.value) ionType.mz = splitNums(a.value);
        break;
      case "cvParam":
      case "userParam": {
        const acc = a.accession ?? "";
        if (parent === "FragmentTolerance" && fragTol === null && (acc === "MS:1001412" || acc === "MS:1001413") && a.value) {
          // 3.4: the fragment tolerance the search used, Da or ppm (MS:1001412 "plus")
          const v = Number(a.value);
          const unit = a.unitAccession === "UO:0000169" ? "ppm" : a.unitAccession === "UO:0000221" ? "da" : null;
          if (unit !== null && Number.isFinite(v) && v > 0) fragTol = { unit, value: v };
        } else if (parent === "Modification" && a.name) {
          const list = peptideMods.get(peptideId) ?? [];
          list.push(a.name);
          peptideMods.set(peptideId, list);
        } else if (parent === "SpectrumIdentificationResult" && RT_ACCESSIONS.includes(acc)) {
          let v = num(a.value);
          if (/min/i.test(a.unitName ?? "") || a.unitAccession === "UO:0000031") v *= 60;
          if (Number.isFinite(v) && !Number.isFinite(sirRt)) sirRt = v;
        } else if (parent === "IonType" && ionType !== null) {
          // R7: the ion type; prefer a known accession over an earlier unknown one
          if (a.name) ionType.name = a.name;
          if (acc !== "" && (ionType.acc === "" || ION_ACC[acc] !== undefined)) ionType.acc = acc;
        } else if (parent === "SpectrumIdentificationItem" && item) {
          const rank = SCORE_ACCESSIONS.indexOf(acc);
          const v = num(a.value);
          if (rank >= 0 && rank < item.scoreRank && Number.isFinite(v)) {
            item.score = v;
            item.scoreRank = rank;
          }
        }
        break;
      }
    }
    if (m[4] === "/") {
      // self-closing element: it opens and closes here
      if (name === "SpectrumIdentificationItem") finishItem();
      else if (name === "SpectrumIdentificationResult") finishResult();
      else if (name === "IonType") finishIonType();
    } else {
      stack.push(name);
    }
  }

  const out: Annotation[] = [];
  const noIon = { charge: 0, residue: 0, mod: 0 };
  // (R7) the shared stored-ion arrays, filled as kept rows are appended
  const ionsMz: number[] = [];
  const ionsInfo: number[] = [];
  for (const p of psms) {
    const seq = peptideSeq.get(p.peptideRef);
    const evs = p.evidenceRefs.map((r) => evidence.get(r)).filter((e) => e !== undefined);
    // MS2 view 1.5: no RT (or no m/z) is OK when a spectrumID can place it later
    const placeable = p.spectrumId !== "";
    if (!p.pass || (!placeable && (!Number.isFinite(p.rt) || !Number.isFinite(p.mz))) || !seq || (evs.length > 0 && evs.every((e) => e.decoy))) {
      skipped++;
      continue;
    }
    const acc = [...new Set(evs.filter((e) => !e.decoy).map((e) => dbAccession.get(e.dbRef) ?? e.dbRef))].join("; ");
    const sd = spectraData.get(p.spectraDataRef);
    const sdName = sd ? sd.name || (sd.location.split(/[\\/]/).pop() ?? "") : "";
    const seqFull = seq.toUpperCase();
    const okCharge = Number.isInteger(p.charge) && p.charge >= 1;
    const okResidues = [...seqFull].every((ch) => RESIDUE_MASS[ch] !== undefined);
    const badMod = peptideBadMod.has(p.peptideRef);
    if (!okCharge) noIon.charge++;
    if (!okResidues) noIon.residue++;
    if (badMod) noIon.mod++;
    const deltas = (peptideDeltas.get(p.peptideRef) ?? []).slice().sort((a, b) => a[0] - b[0]);
    const rec: Annotation = {
      mz: p.mz,
      rt: p.rt,
      label: cutLabel(seq),
      score: p.score,
      accession: acc,
      mods: (peptideMods.get(p.peptideRef) ?? []).join(", "),
      ...(p.spectrumId === "" ? {} : { spectrumId: p.spectrumId }),
      ...(sdName === "" ? {} : { spectraData: sdName }),
      ...(okCharge && okResidues && !badMod ? { charge: p.charge, seq: seqFull, modDeltas: deltas } : {}),
    };
    if (p.ions !== undefined && p.ions.length > 0) {
      rec.ionStart = ionsMz.length;
      rec.ionCount = p.ions.length / 5;
      for (let i = 0; i < p.ions.length; i += 5) {
        ionsMz.push(p.ions[i]);
        ionsInfo.push(p.ions[i + 1], p.ions[i + 2], p.ions[i + 3], p.ions[i + 4]);
      }
    }
    out.push(rec);
  }
  const result: ParseResult = { annotations: out, format: "mzid", skipped, rtUnit: "seconds", warnings, noIon };
  if (fragTol !== null) result.fragTolerance = fragTol;
  if (ionsMz.length > 0) result.fragIons = { mz: Float32Array.from(ionsMz), info: Uint8Array.from(ionsInfo), names: ionNames };
  return result;
}
