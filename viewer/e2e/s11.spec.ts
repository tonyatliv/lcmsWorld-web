import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const fixture = new URL("../public/fixtures/small.lcms", import.meta.url);

test.skip(!existsSync(fixture), "public/fixtures/small.lcms missing (copy from testdata/synth)");

async function waitStreamed(page: import("@playwright/test").Page): Promise<void> {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 400; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 4) return;
    } else {
      stable = 0;
    }
    prev = st.draw;
    await page.waitForTimeout(400);
  }
  throw new Error("tile streaming never settled");
}

test.describe("S11 picking + read-out", () => {

  test("hover picks a point and the read-out shows data values", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);

    const canvas = page.locator("#gl");
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width * 0.5, box!.y + box!.height * 0.55);
    const readout = page.locator("#ip-cursor"); // F3: read-out moved into the information panel
    await expect(readout).toContainText("m/z", { timeout: 10_000 });
    const text = await readout.textContent();
    expect(text).toContain("time");
    // F3: a grid (non-exact) pick must not show intensity as a real value
    expect(text).not.toContain("intensity");
    const mz = Number(text!.match(/m\/z\s*([\d.]+)/)?.[1]);
    const meta = await page.evaluate(() => {
      const f = (window as { lcmsState?: { file?: { meta: { mz_min: number; mz_max: number } } } }).lcmsState?.file?.meta;
      return f;
    });
    expect(mz).toBeGreaterThanOrEqual(meta!.mz_min);
    expect(mz).toBeLessThanOrEqual(meta!.mz_max);
    // at the default (grid) zoom the read-out must declare itself approximate
    expect(text).toContain("approximate");
  });

  test("double-click retargets the camera to the picked data point", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);

    const canvas = page.locator("#gl");
    const box = await canvas.boundingBox();
    const cx = box!.x + box!.width * 0.5;
    const cy = box!.y + box!.height * 0.55;
    await page.mouse.move(cx, cy);
    const readout = page.locator("#ip-cursor"); // F3: read-out moved into the information panel
    await expect(readout).toContainText("m/z", { timeout: 10_000 });
    const text = await readout.textContent();
    const mz = Number(text!.match(/m\/z\s*([\d.]+)/)?.[1]);

    const before = await page.evaluate(() => (window as { lcmsState?: { target: { mz: number } } }).lcmsState!.target.mz);
    await page.mouse.dblclick(cx, cy);
    await page.waitForFunction(
      (prev: number) => (window as { lcmsState?: { target: { mz: number } } }).lcmsState!.target.mz !== prev,
      before,
    );
    const after = await page.evaluate(() => (window as { lcmsState?: { target: { mz: number } } }).lcmsState!.target.mz);
    // target moved toward the picked point (not the old ground-only behaviour)
    expect(Math.abs(after - mz)).toBeLessThan(Math.abs(before - mz) + 1e-9);
  });
});

  test("deep zoom reads out a real data point (scan number, exact)", { tag: "@slow" }, async ({ page }) => {
    test.setTimeout(900_000); // F3: window-filling canvas -> deep-zoom settle takes minutes (see s10 note)
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    await page.evaluate(() => {
      const s = window.lcmsState;
      s.camera.distance = 1.2;
      s.camera.elevation = 0.4;
      s.detail = 10; // revision 2 selector: exact tiles at this zoom need detail 10
      window.lcmsUi.gain = 1; // kick a render so the selector sees the new view
    });
    await waitStreamed(page);
    expect(await page.evaluate(() => window.lcmsStats().exact)).toBeGreaterThan(0);

    const canvas = page.locator("#gl");
    const box = await canvas.boundingBox();
    await page.mouse.move(box!.x + box!.width * 0.5, box!.y + box!.height * 0.55);
    const readout = page.locator("#ip-cursor");
    await expect(readout).toContainText("spectrum_index", { timeout: 10_000 });
    const text = await readout.textContent();
    expect(text).not.toContain("approximate");
    expect(text).toMatch(/m\/z\s*\d+\.\d{5}/);
    expect(text).toMatch(/spectrum_index \d+/);
  });
