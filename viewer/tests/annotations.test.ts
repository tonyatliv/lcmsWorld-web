import { describe, expect, it } from "vitest";
import { gzipSync, strToU8 } from "fflate";
import { AnnotationError, detectFormat, parseAnnotations, splitLine } from "../src/annotations/parse.ts";
import { layoutLabels, matchesFilter } from "../src/annotations/layout.ts";
import type { Annotation } from "../src/annotations/parse.ts";

const RUN = 30 * 60; // a 30-minute run, in seconds
const u8 = (s: string) => strToU8(s);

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
    const r = parseAnnotations(
      "a.csv",
      u8("Peptide,m/z,RT,Score,Accession\nPEPTIDEK,500.25,12.5,80,P1\nSAMPLER,600.5,20,,P2\nbad,x,1,2,3\n"),
      RUN,
    );
    expect(r.format).toBe("csv");
    expect(r.rtUnit).toBe("minutes");
    expect(r.skipped).toBe(1);
    expect(r.annotations).toHaveLength(2);
    expect(r.annotations[0]).toEqual({ mz: 500.25, rt: 750, label: "PEPTIDEK", score: 80, accession: "P1", mods: "" });
    expect(r.annotations[1].score).toBeNull();
    expect(r.warnings.length).toBe(1);
  });

  it("CSV, RT in seconds (values larger than the run in minutes)", () => {
    const r = parseAnnotations("a.csv", u8("sequence,mz,retention time\nAAA,400,1500\nBBB,410,30\n"), RUN);
    expect(r.rtUnit).toBe("seconds");
    expect(r.annotations.map((a) => a.rt)).toEqual([1500, 30]);
  });

  it("the header names the unit", () => {
    const m = parseAnnotations("a.tsv", u8("name\tm/z\tRT (min)\nX\t300\t2000\n"), RUN);
    expect(m.rtUnit).toBe("minutes");
    expect(m.annotations[0].rt).toBe(120000);
    expect(m.warnings).toEqual([]);
    const s = parseAnnotations("a.tsv", u8("name\tm/z\tRT (s)\nX\t300\t2\n"), RUN);
    expect(s.rtUnit).toBe("seconds");
    expect(s.annotations[0].rt).toBe(2);
  });

  it("missing columns give a clear error", () => {
    expect(() => parseAnnotations("a.csv", u8("foo,bar\n1,2\n"), RUN)).toThrow(AnnotationError);
  });

  it("long labels are cut", () => {
    const r = parseAnnotations("a.csv", u8(`peptide,m/z,rt\n${"A".repeat(100)},500,10\n`), RUN);
    expect(r.annotations[0].label.length).toBe(60);
  });

  it("gzip-compressed input is detected by its first bytes", () => {
    const r = parseAnnotations("a.csv.gz", gzipSync(u8("peptide,m/z,rt\nAAA,500,10\n")), RUN);
    expect(r.annotations).toHaveLength(1);
  });

  it("mzTab: PSM section, RT in seconds, first of a list", () => {
    const text = [
      "MTD\tmzTab-version\t1.0.0",
      "PSH\tsequence\tPSM_ID\taccession\texp_mass_to_charge\tretention_time\tmodifications\tsearch_engine_score[1]",
      "PSM\tPEPTIDE\t1\tP1\t500.5\t1234.5|1240\tnull\t55",
      "PSM\tOTHER\t2\tnull\t600\tnull\tnull\tnull",
    ].join("\n");
    const r = parseAnnotations("a.mztab", u8(text), RUN);
    expect(r.format).toBe("mztab");
    expect(r.annotations).toEqual([{ mz: 500.5, rt: 1234.5, label: "PEPTIDE", score: 55, accession: "P1", mods: "" }]);
    expect(r.skipped).toBe(1);
  });

  it("mzTab: peptide section when there is no PSM section", () => {
    const text = ["MTD\tx\ty", "PEH\tsequence\taccession\tmass_to_charge\tretention_time", "PEP\tAAK\tP9\t401.2\t60"].join("\n");
    expect(parseAnnotations("a.mztab", u8(text), RUN).annotations[0]).toMatchObject({ mz: 401.2, rt: 60, label: "AAK" });
  });

  const MZID = `<?xml version="1.0" encoding="UTF-8"?>
<MzIdentML id="test" xmlns="http://psidev.info/psi/pi/mzIdentML/1.1">
 <SequenceCollection>
  <DBSequence id="DB1" accession="sp|P12345|PROT_HUMAN"/>
  <DBSequence id="DB2" accession="DECOY_P12345"/>
  <Peptide id="PEP_1"><PeptideSequence>PEPTIDEK</PeptideSequence>
   <Modification location="2" monoisotopicMassDelta="15.99"><cvParam accession="UNIMOD:35" name="Oxidation"/></Modification>
  </Peptide>
  <Peptide id="PEP_2"><PeptideSequence>DECOYK</PeptideSequence></Peptide>
  <Peptide id="PEP_3"><PeptideSequence>LOWK</PeptideSequence></Peptide>
  <PeptideEvidence id="PE_1" peptide_ref="PEP_1" dBSequence_ref="DB1" isDecoy="false"/>
  <PeptideEvidence id="PE_2" peptide_ref="PEP_2" dBSequence_ref="DB2" isDecoy="true"/>
  <PeptideEvidence id="PE_3" peptide_ref="PEP_3" dBSequence_ref="DB1" isDecoy="false"/>
 </SequenceCollection>
 <DataCollection><AnalysisData><SpectrumIdentificationList id="SIL">
  <SpectrumIdentificationResult id="R1" spectrumID="scan=1">
   <SpectrumIdentificationItem id="I1" rank="1" passThreshold="true" experimentalMassToCharge="500.25" peptide_ref="PEP_1">
    <PeptideEvidenceRef peptideEvidence_ref="PE_1"/>
    <cvParam accession="MS:1002049" name="MS-GF:RawScore" value="120"/>
   </SpectrumIdentificationItem>
   <SpectrumIdentificationItem id="I1b" rank="2" passThreshold="true" experimentalMassToCharge="500.25" peptide_ref="PEP_3">
    <PeptideEvidenceRef peptideEvidence_ref="PE_3"/>
   </SpectrumIdentificationItem>
   <cvParam accession="MS:1000016" name="scan start time" value="12.5" unitName="minute"/>
  </SpectrumIdentificationResult>
  <SpectrumIdentificationResult id="R2" spectrumID="scan=2">
   <cvParam accession="MS:1000894" name="retention time" value="900" unitName="second"/>
   <SpectrumIdentificationItem id="I2" rank="1" passThreshold="true" experimentalMassToCharge="450" peptide_ref="PEP_2">
    <PeptideEvidenceRef peptideEvidence_ref="PE_2"/>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>
  <SpectrumIdentificationResult id="R3" spectrumID="scan=3">
   <cvParam accession="MS:1000016" name="scan start time" value="1000" unitName="second"/>
   <SpectrumIdentificationItem id="I3" rank="1" passThreshold="false" experimentalMassToCharge="460" peptide_ref="PEP_3">
    <PeptideEvidenceRef peptideEvidence_ref="PE_3"/>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>
  <SpectrumIdentificationResult id="R4" spectrumID="scan=4">
   <SpectrumIdentificationItem id="I4" rank="1" passThreshold="true" experimentalMassToCharge="470" peptide_ref="PEP_3">
    <PeptideEvidenceRef peptideEvidence_ref="PE_3"/>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>
  <SpectrumIdentificationResult id="R5">
   <SpectrumIdentificationItem id="I5" rank="1" passThreshold="true" experimentalMassToCharge="480" peptide_ref="PEP_3">
    <PeptideEvidenceRef peptideEvidence_ref="PE_3"/>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>
 </SpectrumIdentificationList></AnalysisData></DataCollection>
</MzIdentML>`;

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
    const prefixed = MZID.replace(/<(\/?)([A-Z])/g, "<$1mzid:$2");
    const r = parseAnnotations("a.mzid.gz", gzipSync(u8(prefixed)), RUN);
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
