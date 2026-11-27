import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const small = new URL("../public/fixtures/small.lcms", import.meta.url);
const smallC = new URL("../public/fixtures/small_c.lcms", import.meta.url);

test.skip(!existsSync(small) || !existsSync(smallC), "public/fixtures/small.lcms / small_c.lcms missing");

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

test("ground quad uses the live stretch sliders (R1)", async ({ page }) => {
  await page.goto("/?url=/fixtures/small.lcms");
  await waitStreamed(page);
  const project = async (): Promise<{ maxd: number; moved: number }> =>
    page.evaluate(() => {
      const s = window.lcmsState;
      const m = s.file!.meta;
      const gc = window.lcmsGroundCorners()!;
      const canvas = document.querySelector("#gl")!;
      const vp = s.camera.viewProjection(
        canvas.clientWidth,
        canvas.clientHeight,
      ) as unknown as Float32Array;
      const proj = (x: number, y: number, z: number): [number, number] => {
        const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
        return [(vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w, (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w];
      };
      // expected data-bbox corners under the CURRENT (stretched) transform
      const kx = 16 / 9 / (m.mz_max - m.mz_min);
      const kz = 1 / (m.rt_max - m.rt_min);
      const sxv = s.ui.sx < 0 ? 1 / (1 - s.ui.sx) : 1 + s.ui.sx;
      const szv = s.ui.sz < 0 ? 1 / (1 - s.ui.sz) : 1 + s.ui.sz;
      const bbox: [number, number][] = [
        [m.mz_min, m.rt_min],
        [m.mz_max, m.rt_min],
        [m.mz_max, m.rt_max],
        [m.mz_min, m.rt_max],
      ];
      const exp = bbox.map(([mz, rt]) => proj((mz - s.target.mz) * kx * sxv, 0, (rt - s.target.rt) * kz * szv));
      let maxd = 0;
      for (let i = 0; i < 4; i++) {
        const g = proj(gc[i * 3], gc[i * 3 + 1], gc[i * 3 + 2]);
        maxd = Math.max(maxd, Math.abs(g[0] - exp[i][0]), Math.abs(g[1] - exp[i][1]));
      }
      // how far the +x corner sits from where an unstretched transform would put it
      const u = proj((m.mz_max - s.target.mz) * kx, 0, (m.rt_max - s.target.rt) * kz);
      const st = proj(gc[3], gc[4], gc[5]);
      return { maxd, moved: Math.abs(st[0] - u[0]) + Math.abs(st[1] - u[1]) };
    });

  const at0 = await project();
  expect(at0.maxd).toBeLessThan(1e-4); // sanity: matches at sx=sz=0

  await page.evaluate(() => {
    window.lcmsUi.sx = 3;
    window.lcmsUi.sz = 3;
  });
  await page.waitForTimeout(400); // at least one rendered frame
  const at3 = await project();
  expect(at3.maxd).toBeLessThan(1e-4); // ground still equals the (stretched) data bbox
  expect(at3.moved).toBeGreaterThan(0.05); // ...and it really moved with the sliders
  await page.evaluate(() => {
    window.lcmsUi.sx = 0;
    window.lcmsUi.sz = 0;
  });
});

test("opening a second file frees the first file's grid layers (R6)", async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto("/");
  const fileInput = page.locator("#file");
  await fileInput.setInputFiles(new URL(small).pathname);
  await waitStreamed(page);
  const f1 = await page.evaluate(() => window.lcmsGridFreeLayers());
  expect(f1).toBeGreaterThanOrEqual(0);
  await fileInput.setInputFiles(new URL(smallC).pathname);
  await waitStreamed(page);
  await fileInput.setInputFiles(new URL(small).pathname);
  await waitStreamed(page);
  const f3 = await page.evaluate(() => window.lcmsGridFreeLayers());
  expect(f3).toBe(f1); // same file, same default view: no layers leaked into the replaced cache
});
