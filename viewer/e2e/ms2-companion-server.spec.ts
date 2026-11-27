// V7 (PLAN_MS2_VIEW): the N6 companion auto-load carries an mzid with spectrum IDs
// through both server read paths (k6 patterns). No new menu items.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page, type Route } from "@playwright/test";

const lcmsPath = fileURLToPath(new URL("../public/fixtures/small_ms2.lcms", import.meta.url));
test.skip(!existsSync(lcmsPath), "small_ms2 fixture missing");
const lcms = readFileSync(lcmsPath);

// three real spectrum IDs of the fixture (verified by v3/v6), no RT, no m/z:
// the m/z and RT come entirely from the placement step
const MZID = `<?xml version="1.0" encoding="UTF-8"?>
<MzIdentML id="t" version="1.1.0">
 <SequenceCollection>
  <Peptide id="PEP_0"><PeptideSequence>AAAALK</PeptideSequence></Peptide>
  <Peptide id="PEP_1"><PeptideSequence>BBBBBK</PeptideSequence></Peptide>
  <Peptide id="PEP_2"><PeptideSequence>CCCCCCCK</PeptideSequence></Peptide>
  <DBSequence id="DB1" accession="sp|P0|X" searchDatabase_ref="SDB1"/>
  <PeptideEvidence id="PE_0" peptide_ref="PEP_0" dBSequence_ref="DB1" isDecoy="false"/>
  <PeptideEvidence id="PE_1" peptide_ref="PEP_1" dBSequence_ref="DB1" isDecoy="false"/>
  <PeptideEvidence id="PE_2" peptide_ref="PEP_2" dBSequence_ref="DB1" isDecoy="false"/>
 </SequenceCollection>
 <DataCollection><AnalysisData><SpectrumIdentificationList id="SIL">
${[2, 3, 4]
  .map(
    (s, i) =>
      `  <SpectrumIdentificationResult id="R${i}" spectrumID="controllerType=0 controllerNumber=1 scan=${s}" spectraData_ref="SD1">
   <SpectrumIdentificationItem id="I${i}" rank="1" passThreshold="true" peptide_ref="PEP_${i}">
    <PeptideEvidenceRef peptideEvidence_ref="PE_${i}"/>
   </SpectrumIdentificationItem>
  </SpectrumIdentificationResult>`,
  )
  .join("\n")}
 </SpectrumIdentificationList></AnalysisData>
 <AnalysisCollection/>
 <Run><SpectrumIdentificationSection/>
  <DataFile location="x" id="DF1"/>
  <SpectraData id="SD1" name="small_dda.mzML">
   <FileRef location="small_dda.mzML"/>
   <SpectrumFileFormatParam cvParamRef="MS:1000566"/>
  </SpectraData>
 </Run></DataCollection>
</MzIdentML>`;

function serveWithRange(body: Buffer): (route: Route) => void {
  return (route) => {
    const range = route.request().headers()["range"];
    if (!range) {
      route.fulfill({ body, contentType: "application/octet-stream" });
      return;
    }
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) {
      route.fulfill({ status: 416, body: "" });
      return;
    }
    const start = m[1] === "" ? Math.max(0, body.length - Number(m[2])) : Number(m[1]);
    const end = m[2] === "" ? body.length - 1 : Number(m[2]);
    route.fulfill({
      status: 206,
      body: body.subarray(start, end + 1),
      contentType: "application/octet-stream",
      headers: { "Content-Range": `bytes ${start}-${end}/${body.length}` },
    });
  };
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

function serverJson(useApiRead: boolean): string {
  return JSON.stringify({ api: "api.php", data: "data/", useApiRead });
}

async function waitForMzidLabels(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      window.lcmsState.annotations !== null &&
      window.lcmsState.annotations.format === "mzid" &&
      window.lcmsState.annotations.set.list.every((a) => Number.isFinite(a.rt) && Number.isFinite(a.mz)) &&
      [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].some((e) => e.style.display !== "none"),
    undefined,
    { timeout: 60_000 },
  );
}

test("?file=small_ms2.lcms with data/small_ms2.mzid: companion loads and places by ID", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.route("**/server.json", (r) => r.fulfill({ body: serverJson(false), contentType: "application/json" }));
  await page.route("**/data/small_ms2.lcms", serveWithRange(lcms));
  await page.route("**/data/small_ms2.mzid", (r) => r.fulfill({ body: MZID, contentType: "text/xml" }));
  await page.goto("/?file=small_ms2.lcms");
  await waitForMzidLabels(page);
  const list = await page.evaluate(() => window.lcmsState.annotations!.set.list.map((a) => [a.label, a.rt]));
  expect(list).toHaveLength(3);
  expect(errors).toEqual([]);
});

test("?file=small_ms2.lcms with useApiRead: companion at api.php?action=read", async ({ page }) => {
  const errors = watchErrors(page);
  await page.route("**/server.json", (r) => r.fulfill({ body: serverJson(true), contentType: "application/json" }));
  await page.route(
    (u) => u.pathname.endsWith("/api.php") && u.searchParams.get("action") === "read",
    (route) => {
      const file = new URL(route.request().url()).searchParams.get("file") ?? "";
      if (file === "small_ms2.lcms") serveWithRange(lcms)(route);
      else if (file === "small_ms2.mzid") route.fulfill({ body: MZID, contentType: "text/xml" });
      else route.fulfill({ status: 404, body: '{"error":"no such file"}' });
    },
  );
  await page.goto("/?file=small_ms2.lcms");
  await waitForMzidLabels(page);
  expect(errors).toEqual([]);
});
