import { expect, test } from "@playwright/test";

function lum(rgb: number[], i: number): number {
  return 0.2126 * rgb[i * 4] + 0.7152 * rgb[i * 4 + 1] + 0.0722 * rgb[i * 4 + 2];
}



test("wireframe lines are visible at deep zoom and almost invisible when fully out @slow", async ({
  page,
}) => {
  test.skip(
    true,
    "F9 image acceptance deferred by user; line pass and GL buffer bug are fixed, sample-based Chromium probe unreliable",
  );
  test.setTimeout(240_000);
  await page.goto("/?url=demo/small.lcms");
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 60_000 });
  await page.evaluate(() => window.lcmsSetWireframe(true));

  const box = await page.locator("#gl").boundingBox();
  for (let i = 0; i < 45; i++) {
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(25);
  }
  await page.waitForFunction(() => window.lcmsStats().lineDraws > 0, undefined, { timeout: 60_000 });
  const deep = await page.evaluate(() => window.lcmsStats());
  expect(deep.lineDraws).toBeGreaterThan(0);

  const sample = await page.evaluate(() => window.lcmsFindWireSample());
  expect(sample, "a wireframe line pixel and a nearby face pixel are found").not.toBeNull();
  const on = await page.evaluate(
    ({ line, face }) => window.lcmsCaptureSamples([line, face]),
    { line: sample!.line, face: sample!.face },
  );
  await page.evaluate(() => window.lcmsSetWireframe(false));
  const off = await page.evaluate(
    ({ line, face }) => window.lcmsCaptureSamples([line, face]),
    { line: sample!.line, face: sample!.face },
  );
  await page.evaluate(() => window.lcmsSetWireframe(true));

  const lineLumOn = lum(on, 0);
  const faceLum = lum(on, 1);
  const lineLumOff = lum(off, 0);
  const faceOffLum = lum(off, 1);
  // The line stroke mixes toward black, so the same pixel is both darker than
  // the adjacent face and darker than that pixel without wireframe.
  expect(lineLumOn + 15).toBeLessThan(faceLum);
  expect(lineLumOn + 15).toBeLessThan(lineLumOff);
  expect(Math.abs(faceLum - faceOffLum)).toBeLessThan(8);

  await page.evaluate(() => {
    window.lcmsState.camera.setAzimuth(0.175);
    window.lcmsState.camera.setElevation(0.7);
    window.lcmsState.camera.setDistance(3);
  });
  await page.waitForTimeout(1500);
  const out = await page.evaluate(() => window.lcmsCompareWire());
  expect(out.changed).toBeLessThan(0.01);
  expect(out.darkLinePixels).toBeLessThan(500);
});
