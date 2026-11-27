import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const small = new URL("../public/fixtures/small.lcms", import.meta.url);
const smallC = new URL("../public/fixtures/small_c.lcms", import.meta.url);

async function pixelFractions(page: import("@playwright/test").Page) {
  const shot = (await page.locator("#gl").screenshot()).toString("base64");
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let nb = 0;
    let colored = 0;
    for (let i = 0; i < d.length; i += 4) {
      const bg = Math.abs(d[i] - 20) < 6 && Math.abs(d[i + 1] - 23) < 6 && Math.abs(d[i + 2] - 28) < 6;
      if (!bg) {
        nb++;
        const mx = Math.max(d[i], d[i + 1], d[i + 2]);
        const mn = Math.min(d[i], d[i + 1], d[i + 2]);
        if (mx - mn > 40) colored++;
      }
    }
    const n = d.length / 4;
    return { nb: nb / n, colored: colored / n };
  }, shot);
}

async function streamed(page: import("@playwright/test").Page) {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 400; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 4) return st;
    } else stable = 0;
    prev = st.draw;
    await page.waitForTimeout(400);
  }
  throw new Error("stream never settled");
}

test.skip(!existsSync(small), "small fixtures missing");

test("deep zoom on profile file draws exact blocks (no GL errors)", { tag: "@slow" }, async ({ page }) => {
  // F3: window-filling canvas (was 70vh) -> deep zoom streams ~3x the tiles;
  // this VM decodes ~0.7 tiles/s, so settle needs minutes, not ~100 s.
  test.setTimeout(900_000);
  let glerr = 0;
  page.on("console", (m) => {
    if (m.text().includes("GL_INVALID")) glerr++;
  });
  page.on("pageerror", (e) => console.error(e.message));
  await page.goto("/?url=/fixtures/small.lcms");
  await expect(page.locator("#ip-file")).toContainText("small.lcms");
  await page.evaluate(() => {
    const s = window.lcmsState;
    s.camera.distance = 1.2; // deep zoom: exact tiles take over
    s.camera.elevation = 0.4;
    window.lcmsUi.gain = 1;
  });
  const st = await streamed(page);
  expect(st.exact).toBeGreaterThan(0);
  expect(glerr).toBe(0);
  const px = await pixelFractions(page);
  expect(px.colored).toBeGreaterThan(0.05);
});

test("centroid file draws as exact tiles", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(900_000); // see note above
  test.skip(!existsSync(smallC), "small_c.lcms missing");
  let glerr = 0;
  page.on("console", (m) => {
    if (m.text().includes("GL_INVALID")) glerr++;
  });
  await page.goto("/?url=/fixtures/small_c.lcms");
  await expect(page.locator("#ip-file")).toContainText("small_c.lcms");
  await page.evaluate(() => {
    const s = window.lcmsState;
    s.camera.distance = 1.4;
    s.camera.elevation = 0.4;
    window.lcmsUi.gain = 1;
  });
  const st = await streamed(page);
  expect(st.exact).toBeGreaterThan(0);
  expect(glerr).toBe(0);
  expect((await pixelFractions(page)).nb).toBeGreaterThan(0.05);
});

test("exact layer changes the picture and can be toggled off (grid parents return)", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(900_000); // see note above
  await page.goto("/?url=/fixtures/small.lcms");
  await expect(page.locator("#ip-file")).toContainText("small.lcms");
  await page.evaluate(() => {
    const s = window.lcmsState;
    s.camera.distance = 1.2;
    s.camera.elevation = 0.4;
    window.lcmsUi.gain = 1;
  });
  await streamed(page);
  const withExact = await page.locator("#gl").screenshot();
  await page.evaluate(() => {
    window.lcmsState.showExact = false;
    window.lcmsState.showGrid = false; // force ground-only baseline
    window.lcmsUi.gain = 1.0001; // repaint
  });
  await page.waitForTimeout(400);
  const off = await page.locator("#gl").screenshot();
  expect(Buffer.compare(withExact, off)).not.toBe(0);
  await page.evaluate(() => {
    window.lcmsState.showExact = true;
    window.lcmsState.showGrid = true;
    window.lcmsUi.gain = 1.0002;
  });
  await page.waitForTimeout(400);
  expect((await pixelFractions(page)).colored).toBeGreaterThan(0.05);
});
