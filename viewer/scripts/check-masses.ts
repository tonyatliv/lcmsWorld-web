// Prints, for each identification file, what PLAN_FRAGMENTS R1 needs to know: the rows
// loaded, the rows with complete data (3.1: charge, sequence and modification masses
// all known) and, of those, the rows passing the mass check (3.5). Run from the viewer
// folder:
//   node scripts/check-masses.ts [file ...]
// With no arguments it reads the files of the plan's Part 2 table from $LCMS_TESTDATA
// (default /mnt/d/mzml) and testdata/ms2/dda_PXD000001; files that are not there are
// reported as missing, not guessed about.
import fs from "node:fs";
import path from "node:path";
import { parseAnnotations } from "../src/annotations/parse.ts";
import { massExplainsPrecursor } from "../src/annotations/masses.ts";

const TESTDATA = process.env.LCMS_TESTDATA ?? "/mnt/d/mzml";
const DEFAULT_FILES = [
  path.join(TESTDATA, "datasetD.mzid"),
  path.join("..", "testdata", "ms2", "dda_PXD000001", "TMT_Erwinia_1uLSike_Top10HCD_isol2_45stepped_60min_01-20141210.mzid"),
  path.join(TESTDATA, "DB search psm.csv"),
  path.join(TESTDATA, "de novo only peptides.csv"),
  path.join(TESTDATA, "protein-peptides.csv"),
  path.join(TESTDATA, "peptide.csv"),
];

const files = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_FILES;
for (const file of files) {
  if (!fs.existsSync(file)) {
    console.log(`${path.basename(file)}: missing (${file}), not checked`);
    continue;
  }
  const bytes = new Uint8Array(fs.readFileSync(file));
  const r = parseAnnotations(path.basename(file), bytes, 0);
  let complete = 0;
  let passed = 0;
  for (const a of r.annotations) {
    if (a.seq === undefined || a.charge === undefined || a.modDeltas === undefined) continue;
    complete++;
    if (massExplainsPrecursor(a.seq, a.modDeltas, a.charge, a.mz)) passed++;
  }
  const pct = complete > 0 ? ` (${((100 * passed) / complete).toFixed(3)} % of complete)` : " (no complete rows)";
  const ni = r.noIon;
  console.log(
    `${path.basename(file)}: rows ${r.annotations.length} (skipped ${r.skipped}); no ions: charge ${ni.charge}, residues ${ni.residue}, modifications ${ni.mod}; ` +
      `complete ${complete}; mass check passed ${passed}${pct}`,
  );
}
