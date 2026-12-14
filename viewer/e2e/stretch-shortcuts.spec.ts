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

const ui = (page: import("@playwright/test").Page) =>
  page.evaluate(() => ({ sx: window.lcmsUi.sx, sy: window.lcmsUi.sy, sz: window.lcmsUi.sz }));

test.describe("F6 stretch shortcuts (D3)", () => {
  test("each input moves the right field in the right direction", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    const canvas = page.locator("#gl");
    const box = await canvas.boundingBox();
    await page.mouse.move(box!.x + 400, box!.y + 300);

    let u = await ui(page);
    await page.keyboard.press("Control+ArrowRight");
    expect((await ui(page)).sx).toBeGreaterThan(u.sx); // m/z up
    u = await ui(page);
    await page.keyboard.press("Control+ArrowLeft");
    expect((await ui(page)).sx).toBeLessThan(u.sx); // m/z down

    u = await ui(page);
    await page.keyboard.press("Control+ArrowUp");
    expect((await ui(page)).sy).toBeGreaterThan(u.sy); // intensity up
    u = await ui(page);
    await page.keyboard.press("Control+ArrowDown");
    expect((await ui(page)).sy).toBeLessThan(u.sy); // intensity down

    u = await ui(page);
    await page.keyboard.press("Control+Shift+ArrowUp");
    expect((await ui(page)).sz).toBeGreaterThan(u.sz); // time up
    u = await ui(page);
    await page.keyboard.press("Control+Shift+ArrowDown");
    expect((await ui(page)).sz).toBeLessThan(u.sz); // time down

    u = await ui(page);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
    expect((await ui(page)).sx).toBeGreaterThan(u.sx); // Ctrl+wheel m/z up

    u = await ui(page);
    await page.keyboard.down("Control");
    await page.keyboard.down("Shift");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Shift");
    await page.keyboard.up("Control");
    expect((await ui(page)).sz).toBeGreaterThan(u.sz); // Ctrl+Shift+wheel time up
  });

  test("values clamp at +/-10", async ({ page }) => {
    // real key events would take minutes here (each stretch re-rates the LOD
    // selector on this VM); drive the same handler with many keydowns.
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    const send = (n: number, key: string) =>
      page.evaluate(([count, k]) => {
        for (let i = 0; i < count; i++) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: k, ctrlKey: true, bubbles: true }));
        }
      }, [n, key]);
    await send(30, "ArrowRight"); // real + synthetic path identical (handler-level)
    await page.keyboard.press("Control+ArrowRight");
    expect(await page.evaluate(() => window.lcmsUi.sx)).toBeCloseTo(3.1, 6);
    await send(500, "ArrowRight");
    expect(await page.evaluate(() => window.lcmsUi.sx)).toBe(10);
    await send(800, "ArrowLeft");
    expect(await page.evaluate(() => window.lcmsUi.sx)).toBe(-10);
    await send(300, "ArrowUp"); // intensity clamps too
    expect(await page.evaluate(() => window.lcmsUi.sy)).toBe(10);
    await send(300, "ArrowUp"); // (shift-less: sy stays clamped)
    expect(await page.evaluate(() => window.lcmsUi.sy)).toBe(10);
  });

  test("plain arrows still pan; the page never scrolls", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    const before = await page.evaluate(() => ({ ...window.lcmsState.target }));
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    const after = await page.evaluate(() => ({ ...window.lcmsState.target }));
    expect(after.mz).not.toBe(before.mz);
    expect(after.rt).not.toBe(before.rt);
    const scrolled = await page.evaluate(() => [window.scrollX, window.scrollY, document.documentElement.scrollTop]);
    expect(scrolled).toEqual([0, 0, 0]);
  });

  test("the Main view sliders follow the keyboard changes", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    await page.keyboard.press("Control+ArrowUp"); // intensity stretch up
    await page.click('.menu-top:has-text("View")');
    await page.click('.menu-row:has-text("Main view")');
    // the intensity stretch slider, found by its label (View > Main view also has the Small-value decimals slider)
    const val = Number(await page.locator('.menu-slider:has-text("Intensity stretch") input[type=range]').inputValue());
    expect(val).toBeGreaterThan(0);
  });
});
