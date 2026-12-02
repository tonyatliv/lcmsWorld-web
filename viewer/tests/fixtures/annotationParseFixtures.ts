// The annotation parser fixture corpus (PLAN_FRAGMENTS R0): one place for the inputs
// used by tests/annotations.test.ts (direct parse) and tests/parseWorker.test.ts
// (worker vs direct), so the two compare over exactly the same files.
import { gzipSync, strToU8 } from "fflate";

/** a 30-minute run, in seconds (runRtMaxSec passed to the parsers) */
export const RUN = 30 * 60;

export const u8 = (s: string): Uint8Array => strToU8(s);

export interface ParseFixture {
  /** the file name the parser is called with */
  name: string;
  bytes: Uint8Array;
  runRtMaxSec: number;
}

export const CSV_MINUTES = "Peptide,m/z,RT,Score,Accession\nPEPTIDEK,500.25,12.5,80,P1\nSAMPLER,600.5,20,,P2\nbad,x,1,2,3\n";
export const CSV_SECONDS = "sequence,mz,retention time\nAAA,400,1500\nBBB,410,30\n";
export const TSV_MIN = "name\tm/z\tRT (min)\nX\t300\t2000\n";
export const TSV_SEC = "name\tm/z\tRT (s)\nX\t300\t2\n";
export const CSV_NO_COLS = "foo,bar\n1,2\n";
export const CSV_LONG_LABEL = `peptide,m/z,rt\n${"A".repeat(100)},500,10\n`;
export const CSV_PLAIN = "peptide,m/z,rt\nAAA,500,10\n";
export const EMPTY = "";
export const MZTAB_PSM = [
  "MTD\tmzTab-version\t1.0.0",
  "PSH\tsequence\tPSM_ID\taccession\texp_mass_to_charge\tretention_time\tmodifications\tsearch_engine_score[1]",
  "PSM\tPEPTIDE\t1\tP1\t500.5\t1234.5|1240\tnull\t55",
  "PSM\tOTHER\t2\tnull\t600\tnull\tnull\tnull",
].join("\n");
export const MZTAB_PEP = ["MTD\tx\ty", "PEH\tsequence\taccession\tmass_to_charge\tretention_time", "PEP\tAAK\tP9\t401.2\t60"].join("\n");

export const MZID = `<?xml version="1.0" encoding="UTF-8"?>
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

/** the same document with every element name namespace-prefixed */
export const MZID_NS = MZID.replace(/<(\/?)([A-Z])/g, "<$1mzid:$2");

/** the same document with a chargeState on every identification item (R1) */
export const MZID_CHARGE = MZID.replaceAll("<SpectrumIdentificationItem ", '<SpectrumIdentificationItem chargeState="2" ');

// R7 (3.8): Fragmentation/IonType. The first item's Fragmentation carries the m/z in
// the values attribute (PeptideShaker) and one IonType the 1.1 param form; a rank-2
// item and a failed-threshold one carry ions that must not be kept; the unknown
// accession (MS:1000042) is an "other" ion type that keeps its name.
export const MZID_IONS = `<?xml version="1.0" encoding="UTF-8"?>
<MzIdentML id="ions" xmlns="http://psidev.info/psi/pi/mzIdentML/1.1">
 <SequenceCollection>
  <DBSequence id="DB1" accession="sp|P1|X"/>
  <Peptide id="P1"><PeptideSequence>PEPTIDEK</PeptideSequence></Peptide>
  <Peptide id="P2"><PeptideSequence>LOWK</PeptideSequence></Peptide>
  <PeptideEvidence id="PE1" peptide_ref="P1" dBSequence_ref="DB1" isDecoy="false"/>
  <PeptideEvidence id="PE2" peptide_ref="P2" dBSequence_ref="DB1" isDecoy="false"/>
 </SequenceCollection>
 <DataCollection><AnalysisData><SpectrumIdentificationList id="SIL">
  <SpectrumIdentificationResult id="R1" spectrumID="scan=1">
   <cvParam accession="MS:1000894" name="retention time" value="600" unitName="second"/>
   <SpectrumIdentificationItem id="I1" rank="1" passThreshold="true" chargeState="2" experimentalMassToCharge="464.7347" peptide_ref="P1">
    <PeptideEvidenceRef peptideEvidence_ref="PE1"/>
    <Fragmentation>
     <IonType charge="1" index="2 3">
      <cvParam accession="MS:1001224" name="frag: b ion"/>
      <FragmentArray measure_ref="Measure_MZ" values="227.1026 324.1554"/>
     </IonType>
     <IonType charge="1" index="2">
      <cvParam accession="MS:1001229" name="frag: a ion"/>
      <FragmentArray measure_ref="Measure_MZ" values="199.1077"/>
     </IonType>
     <IonType charge="2" index="3">
      <cvParam accession="MS:1001220" name="frag: y ion"/>
      <FragmentArray measure_ref="Measure_MZ" values="297.13"/>
     </IonType>
     <IonType charge="2" index="0">
      <cvParam accession="MS:1000042" name="frag: precursor ion"/>
      <FragmentArray measure_ref="Measure_MZ" values="464.7347"/>
     </IonType>
    </Fragmentation>
    <cvParam accession="MS:1002049" name="MS-GF:RawScore" value="120"/>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>
  <SpectrumIdentificationResult id="R2" spectrumID="scan=2">
   <cvParam accession="MS:1000894" name="retention time" value="620" unitName="second"/>
   <SpectrumIdentificationItem id="I2" rank="1" passThreshold="true" chargeState="1" experimentalMassToCharge="461.3" peptide_ref="P2">
    <PeptideEvidenceRef peptideEvidence_ref="PE2"/>
   </SpectrumIdentificationItem>
   <SpectrumIdentificationItem id="I2b" rank="2" passThreshold="true" experimentalMassToCharge="461.3" peptide_ref="P2">
    <PeptideEvidenceRef peptideEvidence_ref="PE2"/>
    <Fragmentation>
     <IonType charge="1" index="1">
      <cvParam accession="MS:1001224" name="frag: b ion"/>
      <FragmentArray measure_ref="Measure_MZ" values="111.1"/>
     </IonType>
    </Fragmentation>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>
  <SpectrumIdentificationResult id="R3" spectrumID="scan=3">
   <cvParam accession="MS:1000894" name="retention time" value="640" unitName="second"/>
   <SpectrumIdentificationItem id="I3" rank="1" passThreshold="false" experimentalMassToCharge="462" peptide_ref="P2">
    <PeptideEvidenceRef peptideEvidence_ref="PE2"/>
    <Fragmentation>
     <IonType charge="1" index="1">
      <cvParam accession="MS:1001224" name="frag: b ion"/>
      <FragmentArray measure_ref="Measure_MZ" values="121.2"/>
     </IonType>
    </Fragmentation>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>
  <SpectrumIdentificationResult id="R4" spectrumID="scan=4">
   <cvParam accession="MS:1000894" name="retention time" value="700" unitName="second"/>
   <SpectrumIdentificationItem id="I4" rank="1" passThreshold="true" chargeState="1" experimentalMassToCharge="461.3" peptide_ref="P2">
    <PeptideEvidenceRef peptideEvidence_ref="PE2"/>
    <Fragmentation>
     <IonType charge="1" index="1">
      <cvParam accession="MS:1001224" name="frag: b ion"/>
      <fragmentIonMzValues><param value="147.1128"/></fragmentIonMzValues>
     </IonType>
    </Fragmentation>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>
 </SpectrumIdentificationList></AnalysisData></DataCollection>
</MzIdentML>`;

// R1 (3.1): the delimited and mzTab sequence styles and the ion fields
export const PEAKS_CSV =
  "Peptide,m/z,Z,RT\n" +
  "PEPTIDEK(+6.02),600.3,2,10\n" +
  "K.DEVGNNITFSK.R,700.4,3,11\n" +
  "PEAK1,300.2,2,9\n" + // digit: residue outside the 20
  "XX(5.0)PEPT,500.1,2,8\n"; // X: residue outside the 20 (the delta itself is known)
export const MZTAB_OPENMS = [
  "MTD\tmzTab-version\t1.0.0",
  "PSH\tsequence\tcharge\texp_mass_to_charge\tretention_time\tmodifications",
  "PSM\tPEPT[UNIMOD:35]MDEFGK[UNIMOD:188]\t3\t600.3\t100\tUNIMOD:35|UNIMOD:188",
  "PSM\t[UNIMOD:27]PEPTIDE\t2\t400.2\t120\tUNIMOD:27",
  "PSM\tPEPT[CHEBI:1234]K\t1\t500.1\t130\tCHEBI:1234", // no known mass
].join("\n");

/** every fixture file the parsers must agree on */
export const PARSE_FIXTURES: ParseFixture[] = [
  { name: "a.csv", bytes: u8(CSV_MINUTES), runRtMaxSec: RUN },
  { name: "a.csv", bytes: u8(CSV_SECONDS), runRtMaxSec: RUN },
  { name: "a.tsv", bytes: u8(TSV_MIN), runRtMaxSec: RUN },
  { name: "a.tsv", bytes: u8(TSV_SEC), runRtMaxSec: RUN },
  { name: "a.csv", bytes: u8(CSV_NO_COLS), runRtMaxSec: RUN }, // error: missing columns
  { name: "a.csv", bytes: u8(CSV_LONG_LABEL), runRtMaxSec: RUN },
  { name: "a.csv.gz", bytes: gzipSync(u8(CSV_PLAIN)), runRtMaxSec: RUN },
  { name: "a.csv", bytes: u8(EMPTY), runRtMaxSec: RUN }, // error: empty file
  { name: "a.mztab", bytes: u8(MZTAB_PSM), runRtMaxSec: RUN },
  { name: "a.mztab", bytes: u8(MZTAB_PEP), runRtMaxSec: RUN },
  { name: "a.mzid", bytes: u8(MZID), runRtMaxSec: RUN },
  { name: "a.mzid.gz", bytes: gzipSync(u8(MZID_NS)), runRtMaxSec: RUN },
  { name: "a.mzid", bytes: u8(MZID_IONS), runRtMaxSec: RUN }, // R7: stored Fragmentation ions
  { name: "peaks.csv", bytes: u8(PEAKS_CSV), runRtMaxSec: RUN }, // R1
  { name: "a.mztab", bytes: u8(MZTAB_OPENMS), runRtMaxSec: RUN }, // R1
  { name: "a.mzid", bytes: u8(MZID_CHARGE), runRtMaxSec: RUN }, // R1
];
