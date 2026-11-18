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
}

export type AnnotationFormat = "csv" | "tsv" | "mztab" | "mzid";

export interface ParseResult {
  annotations: Annotation[];
  format: AnnotationFormat;
  /** rows or identifications that could not be used (missing or bad values, decoys, failed threshold) */
  skipped: number;
  /** the unit the file's retention times were read in */
  rtUnit: "seconds" | "minutes";
  warnings: string[];
}

export class AnnotationError extends Error {}

/** Labels longer than this are cut (C++: 60). */
export const MAX_LABEL = 60;

export function parseAnnotations(name: string, bytes: Uint8Array, runRtMaxSec: number): ParseResult {
  let data = bytes;
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data);
  let text = strFromU8(data);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // byte order mark
  const format = detectFormat(name.replace(/\.gz$/i, ""), text);
  if (format === "mzid") return parseMzid(text);
  if (format === "mztab") return parseMztab(text);
  return parseDelimited(text, format === "tsv" ? "\t" : ",", runRtMaxSec, format);
}

export function detectFormat(name: string, text: string): AnnotationFormat {
  const n = name.toLowerCase();
  const head = text.slice(0, 4096);
  if (n.endsWith(".mzid") || /<MzIdentML[\s>]/.test(head)) return "mzid";
  if (n.endsWith(".mztab") || /^MTD\t/m.test(head)) return "mztab";
  const firstLine = head.split(/\r?\n/, 1)[0] ?? "";
  if (n.endsWith(".tsv") || firstLine.includes("\t")) return "tsv";
  return "csv";
}

// --------------------------------------------------------------------------- shared

function cutLabel(s: string): string {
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
    rows.push({
      mz,
      rt,
      label: cutLabel(label),
      score: Number.isFinite(score) ? score : null,
      accession: c.accession >= 0 ? (cells[c.accession] ?? "").trim() : "",
      mods: c.mods >= 0 ? (cells[c.mods] ?? "").trim() : "",
      ...(idRaw === "" ? {} : { spectrumId: /^\d+$/.test(idRaw) ? `scan=${idRaw}` : idRaw }),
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
  return { annotations: rows, format, skipped, rtUnit: unit, warnings };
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
    if (cSeq < 0 || cMz < 0 || (cRt < 0 && cRef < 0)) continue;
    const out: Annotation[] = [];
    let skipped = 0;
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
      out.push({
        mz,
        rt, // mzTab retention_time is in seconds
        label: cutLabel(label),
        score: Number.isFinite(score) ? score : null,
        accession: cAcc >= 0 ? (cells[cAcc] ?? "").trim().replace(/^null$/, "") : "",
        mods: mods === "null" ? "" : mods,
        ...(specId === "" ? {} : { spectrumId: specId }),
      });
    }
    return { annotations: out, format: "mztab", skipped, rtUnit: "seconds", warnings: [] };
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
  /** MS2 view 1.5: the SpectrumIdentificationResult's spectrumID and spectraData_ref */
  spectrumId: string;
  spectraDataRef: string;
  peptideRef: string;
  evidenceRefs: string[];
  score: number | null;
  /** index in SCORE_ACCESSIONS of the score taken (lower = preferred) */
  scoreRank: number;
  pass: boolean;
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
  const evidence = new Map<string, { dbRef: string; decoy: boolean }>();
  const dbAccession = new Map<string, string>();
  const spectraData = new Map<string, { name: string; location: string }>();
  const psms: Psm[] = [];
  let skipped = 0;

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
      case "cvParam":
      case "userParam": {
        const acc = a.accession ?? "";
        if (parent === "Modification" && a.name) {
          const list = peptideMods.get(peptideId) ?? [];
          list.push(a.name);
          peptideMods.set(peptideId, list);
        } else if (parent === "SpectrumIdentificationResult" && RT_ACCESSIONS.includes(acc)) {
          let v = num(a.value);
          if (/min/i.test(a.unitName ?? "") || a.unitAccession === "UO:0000031") v *= 60;
          if (Number.isFinite(v) && !Number.isFinite(sirRt)) sirRt = v;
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
    } else {
      stack.push(name);
    }
  }

  const out: Annotation[] = [];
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
    out.push({
      mz: p.mz,
      rt: p.rt,
      label: cutLabel(seq),
      score: p.score,
      accession: acc,
      mods: (peptideMods.get(p.peptideRef) ?? []).join(", "),
      ...(p.spectrumId === "" ? {} : { spectrumId: p.spectrumId }),
      ...(sdName === "" ? {} : { spectraData: sdName }),
    });
  }
  return { annotations: out, format: "mzid", skipped, rtUnit: "seconds", warnings: [] };
}
