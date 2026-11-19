// V3 (PLAN_MS2_VIEW): the MS2 spectrum pane with the small_ms2 fixture.
import { expect, test } from "@playwright/test";

test("pane shows a spectrum, zooms and hides (small_ms2.lcms)", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/?url=/fixtures/small_ms2.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
  // the pane stays hidden until a spectrum is selected (user, 2026-11-18)
  await page.waitForFunction(() => window.lcmsState.ms2Avail, undefined, { timeout: 30_000 });
  await expect(page.locator("#ms2pane.on")).toHaveCount(0);

  await page.evaluate(() => window.lcmsSelectSpectrum(0));
  await expect(page.locator(".ms2-title")).toContainText("controllerType=0 controllerNumber=1 scan=2", {
    timeout: 10_000,
  });
  const pixels = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".ms2-canvas");
    if (!c) return 0;
    const g = c.getContext("2d")!;
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const bg = d.slice(0, 3).join(","); // first pixel is background
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (`${d[i]},${d[i + 1]},${d[i + 2]}` !== bg) n++;
    }
    return n;
  });
  expect(pixels).toBeGreaterThan(100);

  const snapshot = async (): Promise<number[]> =>
    page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>(".ms2-canvas")!;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 997) sum = (sum * 31 + d[i]) >>> 0;
      return [sum];
    });
  const before = await snapshot();

  // horizontal drag zoom changes the drawn axes/content
  const box = await page.locator(".ms2-canvas").boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 8 });
  await page.mouse.up();
  const zoomed = await snapshot();
  expect(zoomed[0]).not.toBe(before[0]);

  // double-click restores the original view
  await page.dblclick(".ms2-canvas");
  await expect(async () => expect((await snapshot())[0]).toBe(before[0])).toPass({ timeout: 5_000 });

  // drag-to-scroll: a long top line scrolls under a left-drag, without scrollbars
  const title = page.locator(".ms2-title");
  await title.evaluate((el) => {
    el.textContent =
      "controllerType=0 controllerNumber=1 scan=2  ·  RT 0.60 min  ·  precursor 501.17  ·  z 2  ·  " +
      "window 480.0-520.0  ·  CE 25  ·  peaks centroided  ·  extra text to make the line overflow";
  });
  const titleBox = await title.boundingBox();
  await page.mouse.move(titleBox.x + 90, titleBox.y + 8);
  await page.mouse.down();
  await page.mouse.move(titleBox.x + 20, titleBox.y + 8, { steps: 8 });
  await page.mouse.up();
  await expect(async () => expect(await title.evaluate((el) => (el as HTMLElement).scrollLeft)).toBeGreaterThan(0)).toPass({
    timeout: 2_000,
  });

  // close button: closes until another spectrum is selected
  await page.locator('.ms2-merge button[title="Close the spectrum pane"]').click();
  await expect(page.locator("#ms2pane")).not.toHaveClass(/on/);
  await page.evaluate(() => window.lcmsSelectSpectrum(0));
  await expect(page.locator("#ms2pane.on")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator(".ms2-title")).toContainText("controllerType=0 controllerNumber=1 scan=2", {
    timeout: 10_000,
  });

  // hide via View menu: the 3D canvas takes the full stage height again
  await page.click('.menu-top:has-text("View")');
  await page.click('.menu-row:has-text("MS2 spectrum pane")');
  await page.keyboard.press("Escape");
  await expect(page.locator("#ms2pane")).not.toHaveClass(/on/);
  const sizes = await page.evaluate(() => {
    const gl = document.querySelector<HTMLCanvasElement>("#gl")!;
    const stage = document.querySelector<HTMLElement>("#stage")!;
    return { gl: gl.clientHeight, stage: stage.clientHeight };
  });
  expect(sizes.gl).toBeGreaterThanOrEqual(sizes.stage - 1);
});
