import { expect, test } from "@playwright/test";

async function canvasPixelHash(page: import("@playwright/test").Page): Promise<string> {
  const shot = (await page.locator("#gl").screenshot()).toString("base64");
  return page.evaluate(
    async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let h = 0;
      const colors = new Set<number>();
      for (let i = 0; i < d.length; i += 4) {
        h = (h * 31 + d[i] * 7 + d[i + 1] * 3 + d[i + 2]) >>> 0;
        colors.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      }
      return `${h}:${c.width}x${c.height}:${colors.size}`;
    },
    shot,
  );
}

test("ground rectangle is visible and all controls move the view", async ({ page }) => {
  await page.goto("/?url=/fixtures/tiny.lcms");
  await expect(page.locator("#ip-file")).toContainText("7676"); // F3: points row in the information panel
  await page.waitForTimeout(300); // first render

  const base = await canvasPixelHash(page);
  // background + ground fill + outline must all appear
  expect(Number(base.split(":")[2])).toBeGreaterThanOrEqual(3);

  // wheel zoom
  await page.mouse.move(400, 500);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(150);
  const afterWheel = await canvasPixelHash(page);
  expect(afterWheel).not.toBe(base);

  // left drag rotates
  await page.mouse.move(400, 500);
  await page.mouse.down();
  await page.mouse.move(520, 540, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const afterRotate = await canvasPixelHash(page);
  expect(afterRotate).not.toBe(afterWheel);

  // right drag pans (target moves, clamped to the data bbox)
  const beforeTarget = await page.evaluate(() => ({ ...window.lcmsState.target }));
  await page.mouse.move(400, 500);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(300, 440, { steps: 8 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(150);
  const afterPan = await canvasPixelHash(page);
  expect(afterPan).not.toBe(afterRotate);
  const afterTarget = await page.evaluate(() => ({ ...window.lcmsState.target }));
  expect(afterTarget).not.toEqual(beforeTarget);
  const bbox = await page.evaluate(() => {
    const m = window.lcmsState.file!.meta;
    return { mz_min: m.mz_min, mz_max: m.mz_max, rt_min: m.rt_min, rt_max: m.rt_max };
  });
  expect(afterTarget.mz).toBeGreaterThanOrEqual(bbox.mz_min);
  expect(afterTarget.mz).toBeLessThanOrEqual(bbox.mz_max);

  // double-click sets the target to the ground point under the cursor
  await page.mouse.dblclick(300, 420);
  await page.waitForTimeout(150);
  const afterDbl = await page.evaluate(() => ({ ...window.lcmsState.target }));
  expect(afterDbl).not.toEqual(afterTarget);
  expect(afterDbl.mz).toBeGreaterThanOrEqual(bbox.mz_min);
  expect(afterDbl.mz).toBeLessThanOrEqual(bbox.mz_max);

  // keyboard: arrows move target, W zooms
  const dBefore = await page.evaluate(() => window.lcmsState.camera.distance);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(80);
  const t2 = await page.evaluate(() => window.lcmsState.target.mz);
  expect(t2).toBeGreaterThan(afterDbl.mz);
  await page.keyboard.press("w");
  await page.waitForTimeout(80);
  expect(await page.evaluate(() => window.lcmsState.camera.distance)).toBeLessThan(dBefore);

  // resize keeps the canvas aspect matched to the viewport
  await page.setViewportSize({ width: 620, height: 900 });
  await page.waitForTimeout(250);
  const dims = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>("#gl")!;
    return { cw: c.width, ch: c.height, lw: c.clientWidth, lh: c.clientHeight };
  });
  expect(Math.abs(dims.cw / dims.ch - dims.lw / dims.lh)).toBeLessThan(0.05);
  const afterResize = await canvasPixelHash(page);
  expect(afterResize.split(":")[1]).not.toBe(base.split(":")[1]);
});
