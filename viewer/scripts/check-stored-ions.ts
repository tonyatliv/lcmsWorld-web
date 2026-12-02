// R7 (PLAN_FRAGMENTS 3.8) gate: the parser's stored-ion count must equal a count taken
// independently over the raw SILAC mzid XML, with the plan's numbers reproduced there
// (300,649 ions in all; 193,985 in SpectrumIdentificationItems that pass the threshold).
// The store can only hold ions of items the viewer keeps as annotations: every ion on a
// passing rank-1 item whose evidence is all decoy is counted out separately, so the
// books balance exactly. The packed store must stay under 5 MB; the file's ion-type
// accession/name agreement is recorded. Read-only over $LCMS_TESTDATA; writes nothing.
// Run from viewer/: /usr/bin/node scripts/check-stored-ions.ts
import fs from "node:fs";
import path from "node:path";
import { parseAnnotations } from "../src/annotations/parse.ts";

const PLAN_ALL = 300649;
const PLAN_PASS = 193985;

const src = process.env.LCMS_TESTDATA ?? "/mnt/d/mzml";
const file = path.join(src, "datasetD.mzid");
if (!fs.existsSync(file)) {
  console.log(`not run: ${file} is missing (read-only test data, $LCMS_TESTDATA)`);
  process.exit(2);
}
const bytes = new Uint8Array(fs.readFileSync(file));
console.log(`${path.basename(file)}: ${(bytes.byteLength / 2 ** 20).toFixed(0)} MB, parsing…`);
const t0 = Date.now();
const parsed = parseAnnotations(path.basename(file), bytes, 1800);
console.log(`parsed in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${parsed.annotations.length} annotations, ${parsed.skipped} skipped`);

let stored = 0;
let storedRows = 0;
for (const a of parsed.annotations) {
  if (a.ionCount !== undefined) {
    stored += a.ionCount;
    storedRows++;
  }
}
const store = parsed.fragIons ?? null;
if (store === null || store.mz.length !== stored) {
  console.log(`FAIL: stored ions inconsistent (${stored} counted over rows, store holds ${store?.mz.length ?? 0})`);
  process.exit(1);
}
console.log(`parser: ${stored} stored ions over ${storedRows} rows; names table [${store.names.join(", ")}]`);

// the independent count: raw XML, no parser code. An ion is a FragmentArray m/z value
// token (what the plan's 300,649 counts - the index attributes carry extra positions);
// chunk by SpectrumIdentificationItem, since a Fragmentation belongs to its item only.
const text = Buffer.from(bytes).toString("utf8");
const toks = (s: string): number => (s.trim() === "" ? 0 : s.trim().split(/\s+/).length);
const ionsOf = (s: string): number => {
  let n = 0;
  for (const m of s.matchAll(/<IonType\b[\s\S]*?(?:<\/IonType>|(?<=\/)>)/g)) for (const f of m[0].matchAll(/<FragmentArray\b[^>]*>/g)) if (/MZ/i.test(f[0])) n += toks(/values="([^"]*)"/.exec(f[0])?.[1] ?? "");
  return n;
};
const allIons = ionsOf(text);
// decoy knowledge (the viewer keeps no decoy annotation, so a decoy item's ions cannot
// enter the store) and the item loop for the passing count
const decoyOf = new Map<string, boolean>();
for (const m of text.matchAll(/<PeptideEvidence\b[^>]*>/g)) decoyOf.set(/id="([^"]*)"/.exec(m[0])?.[1] ?? "", (/isDecoy="([^"]*)"/.exec(m[0])?.[1] ?? "").toLowerCase() === "true");
let passIons = 0;
let decoyPassIons = 0;
for (const m of text.matchAll(/<SpectrumIdentificationItem\b[^>]*>/g)) {
  const tag = m[0];
  if ((/rank="(\d+)"/.exec(tag)?.[1] ?? "1") !== "1") continue; // only rank-1 can become an annotation
  if (/passThreshold="false"/i.test(tag)) continue;
  const start = m.index + tag.length;
  const next = text.indexOf("<SpectrumIdentificationItem", start);
  let chunk = text.slice(start, next < 0 ? text.length : next);
  const close = chunk.indexOf("</SpectrumIdentificationItem");
  if (close >= 0) chunk = chunk.slice(0, close);
  const ions = ionsOf(chunk);
  if (ions === 0) continue;
  passIons += ions;
  const refs = [...chunk.matchAll(/<PeptideEvidenceRef\b[^>]*peptideEvidence_ref="([^"]*)"/g)].map((r) => decoyOf.get(r[1]));
  const known = refs.filter((d) => d !== undefined);
  if (known.length > 0 && known.every((d) => d === true)) decoyPassIons += ions;
}
const retained = passIons - decoyPassIons;
console.log(`independent: ${allIons} ions in all; ${passIons} in passing rank-1 items, of which ${decoyPassIons} on all-decoy items the viewer drops -> ${retained} ions the store can hold`);

// accession <-> name agreement for the ion types the file names
const EXPECTED: Record<string, string> = { "MS:1001229": "frag: a ion", "MS:1001224": "frag: b ion", "MS:1001220": "frag: y ion" };
const pairs = new Map<string, Set<string>>();
for (const m of text.matchAll(/<cvParam\b[^>]*>/g)) {
  const tag = m[0];
  const name = /name="([^"]*)"/.exec(tag)?.[1] ?? "";
  if (!name.startsWith("frag: ")) continue;
  const acc = /accession="([^"]*)"/.exec(tag)?.[1] ?? "";
  const set = pairs.get(acc) ?? new Set<string>();
  set.add(name);
  pairs.set(acc, set);
}
for (const [acc, names] of [...pairs].sort()) {
  const known = EXPECTED[acc];
  const mark = known === undefined ? "other" : names.size === 1 && names.has(known) ? "ok" : "MISMATCH";
  console.log(`accession ${acc} -> ${[...names].join(" | ")}  [${mark}]`);
}

const mem = store.mz.byteLength + store.info.byteLength;
const okAll = allIons === PLAN_ALL;
const okPass = passIons === PLAN_PASS;
const okStored = stored === retained;
const okMem = mem < 5 * 1024 * 1024;
console.log(`${okAll ? "PASS" : "FAIL"}  all ions: independent ${allIons}, plan's ${PLAN_ALL.toLocaleString("en-US")}`);
console.log(`${okPass ? "PASS" : "FAIL"}  passing items: independent ${passIons}, plan's ${PLAN_PASS.toLocaleString("en-US")} (= retained ${retained} + ${decoyPassIons} on decoy-only items)`);
console.log(`${okStored ? "PASS" : "FAIL"}  stored ions: parser ${stored} = independent storeable ${retained}`);
console.log(`${okMem ? "PASS" : "FAIL"}  memory: ${(mem / 2 ** 20).toFixed(2)} MB (mz + info), under 5 MB`);
process.exit(okAll && okPass && okStored && okMem ? 0 : 1);
