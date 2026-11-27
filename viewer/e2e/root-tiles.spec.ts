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

async function nonBackgroundFraction(page: import("@playwright/test").Page): Promise<number> {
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
    for (let i = 0; i < d.length; i += 4) {
      const bg = Math.abs(d[i] - 20) < 6 && Math.abs(d[i + 1] - 23) < 6 && Math.abs(d[i + 2] - 28) < 6;
      if (!bg) nb++;
    }
    return nb / (d.length / 4);
  }, shot);
}

test("root grid tiles render; console uniforms repaint without reload", async ({ page }) => {
  await page.goto("/?url=/fixtures/small.lcms");
  await expect(page.locator("#ip-file")).toContainText("small.lcms"); // F3: open marker is the panel name row
  await page.evaluate(() => {
    window.lcmsState.detail = 1; // coarse LOD: keep this test about uniforms, not refinement
    window.lcmsUi.gain = 1;
  });
  await waitStreamed(page);

  // canvas not blank: > 5 % non-background pixels
  expect(await nonBackgroundFraction(page)).toBeGreaterThan(0.05);

  // every console uniform repaints immediately, no tile reload
  const start = await page.evaluate(() => window.lcmsStats());
  for (const [key, value] of [
    ["gain", 4],
    ["clampN", 0.3],
    ["mode", 2],
    ["sx", 4],
    ["sz", 4],
    ["sy", 4],
    ["flatLighting", false],
  ] as [string, number | boolean][]) {
    await page.evaluate(([k, v]) => {
      window.lcmsUi[k] = v;
    }, [key, value]);
    await page.waitForTimeout(120);
    expect(await nonBackgroundFraction(page)).toBeGreaterThan(0.05);
    // no reload: bytes fetched never rewound and existing tiles stay resident
    const st = await page.evaluate(() => window.lcmsStats());
    expect(st.bytes).toBeGreaterThanOrEqual(start.bytes);
    expect(st.grid).toBeGreaterThanOrEqual(start.grid);
  }
});

const datasetA = new URL("../public/fixtures/datasetA.lcms", import.meta.url);

test("no visible ground gaps between adjacent root tiles (datasetA, 7 roots)", async ({ page }) => {
  test.skip(!existsSync(datasetA), "public/fixtures/datasetA.lcms missing (copy from testdata/out)");
  await page.goto("/?url=/fixtures/datasetA.lcms");
  await expect(page.locator("#ip-file")).toContainText("datasetA"); // F3: "roots N" tile dump is gone; the gap test below is the 7-root check (J2 sliced builder: datasetA has 7 roots)
  await page.waitForTimeout(800);

  // top-down view so tile silhouettes lie side by side without perspective tricks
  await page.evaluate(() => {
    const s = window.lcmsState;
    const m = s.file!.meta;
    s.target = { mz: (m.mz_min + m.mz_max) / 2, rt: (m.rt_min + m.rt_max) / 2 };
    s.camera.elevation = 1.5; // ~86 deg
    s.camera.azimuth = 0;
    s.camera.distance = 1.6;
    window.lcmsUi.gain = 1; // triggers a repaint
  });
  await page.waitForTimeout(400);

  const shot = (await page.locator("#gl").screenshot()).toString("base64");
  const gaps = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    const bg = (x: number, y: number) => {
      const i = (y * width + x) * 4;
      return Math.abs(data[i] - 20) < 6 && Math.abs(data[i + 1] - 23) < 6 && Math.abs(data[i + 2] - 28) < 6;
    };
    const interior = (line: boolean[]) => {
      const first = line.findIndex((v) => !v);
      const last = line.map((v) => (v ? 0 : 1)).lastIndexOf(1);
      let g = 0;
      if (first >= 0) for (let i = first; i <= last; i++) if (line[i]) g++;
      return g;
    };
    const row: boolean[] = [];
    for (let x = 0; x < width; x++) row.push(bg(x, height >> 1));
    const col: boolean[] = [];
    for (let y = 0; y < height; y++) col.push(bg(width >> 1, y));
    return interior(row) + interior(col);
  }, shot);
  expect(gaps).toBe(0);
});
