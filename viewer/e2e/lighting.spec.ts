import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const fixture = new URL("../public/fixtures/small_c.lcms", import.meta.url);

test.skip(!existsSync(fixture), "public/fixtures/small_c.lcms missing");

const RAMP_BASE: [number, number, number] = [0x94, 0xa5, 0xbc];

async function waitStreamed(page: import("@playwright/test").Page): Promise<void> {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 3000; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 4) return;
    } else {
      stable = 0;
    }
    prev = st.draw;
    await page.waitForTimeout(200);
  }
  throw new Error("tile stream never settled");
}

async function settled(page: import("@playwright/test").Page): Promise<void> {
  for (let round = 0; round < 10; round++) {
    await waitStreamed(page);
    const f0 = await page.evaluate(() => window.lcmsState.frame);
    // eslint-disable-next-line no-self-assign
    await page.evaluate(() => { window.lcmsUi.flatLighting = window.lcmsUi.flatLighting; });
    await page.waitForFunction((f) => window.lcmsState.frame > f, f0, { timeout: 120_000 });
    const statStr = () =>
      page.evaluate(() => {
        const s = window.lcmsStats();
        return `${s.grid}|${s.exact}|${s.draw}|${s.inFlight}|${s.queued}`;
      });
    const now = await statStr();
    await page.waitForTimeout(400);
    const again = await statStr();
    if (now === again) return;
  }
  throw new Error("scene never settled");
}

async function shot(page: import("@playwright/test").Page, pts: [number, number][]): Promise<[number, number, number][]> {
  const b64 = (await page.locator("#gl").screenshot()).toString("base64");
  return page.evaluate(
    async ([b, points]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      return points.map(([x, y]) => {
        const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
        return [d[0], d[1], d[2]] as [number, number, number];
      });
    },
    [b64, pts] as const,
  );
}

const near = (want: [number, number, number], got: [number, number, number], tol: number): boolean =>
  want.every((v, i) => Math.abs(v - got[i]) <= tol);

test("H4 lighting: lit ground at the plane centre, bright tops, darker sides", async ({ page }) => {
  test.setTimeout(900_000);
  // deviation from the plan (which says demo/small.lcms): that file is a
  // continuous profile with no zero-height ground gap inside the data (the
  // same deviation ground-and-sky.spec.ts makes); small_c.lcms has the gaps this test needs.
  // this test reads ground and face colours: no wireframe lines over them
  await page.addInitScript(() => localStorage.setItem("lcmsworld.settings", JSON.stringify({ wireframe: false })));
  await page.goto("/?url=/fixtures/small_c.lcms");
  await expect(page.locator("#ip-file")).toContainText("small_c.lcms");
  await page.evaluate(() => { window.lcmsUi.flatLighting = true; }); // the default is off
  await settled(page);

  const spot = await page.evaluate<[number, number] | null>(() => {
    const zero = (mz: number, rt: number) => (window.lcmsSurfaceAt(mz, rt) ?? 0) === 0;
    for (let mz = 105; mz <= 295; mz += 2) {
      for (let rt = 50; rt <= 1150; rt += 20) {
        if (!zero(mz, rt)) continue;
        let clear = true;
        for (const [dm, dr] of [[-4, 0], [4, 0], [0, -10], [0, 10]] as const) {
          if (!zero(mz + dm, rt + dr)) { clear = false; break; }
        }
        if (!clear) continue;
        const p = window.lcmsProject(mz, rt, 0);
        if (!p) continue;
        const cv = document.querySelector("#gl")!;
        if (p[0] < 20 || p[0] > cv.clientWidth - 20 || p[1] < 20 || p[1] > cv.clientHeight - 20) continue;
        return [p[0], p[1]];
      }
    }
    return null;
  });
  expect(spot, "no empty ground position found").not.toBeNull();

  // uniform lighting on: the lit ground program returns the plain ramp base
  let got = await shot(page, [spot!]);
  expect(near(RAMP_BASE, got[0], 3), `flat ground pixel ${got[0]}`).toBe(true);
  const flatGround = got[0];

  // uniform lighting off: the same pixel is lit (ambient + point light, see
  // LIGHTING_CONFIG in render/shaders.ts); the numbers are configurable, so only
  // the direction of the change is checked
  await page.evaluate(() => { window.lcmsUi.flatLighting = false; });
  await settled(page);
  got = await shot(page, [spot!]);
  expect(got[0].every((v, i) => v >= flatGround[i] - 3), "lit ground must not be darker than flat").toBe(true);
  expect(got[0].some((v, i) => v > flatGround[i] + 3), "lit ground must be brighter than flat").toBe(true);

  // top face vs side face of a tall block: demo/small.lcms (profile) has wide
  // joined columns whose faces are resolvable; on small_c the sticks are a
  // couple of pixels deep and a 3 px side sample lands off the block.
  await page.goto("/?url=/demo/small.lcms");
  await expect(page.locator("#ip-file")).toContainText("small.lcms");
  await page.evaluate(() => { window.lcmsUi.flatLighting = false; });
  await settled(page);
  const block = await page.evaluate<{ mz: number; rt: number; rtEnd: number; y: number } | null>(() => {
    let best: { mz: number; rt: number; rtEnd: number; y: number } | null = null;
    for (let mz = 105; mz <= 295; mz += 1) {
      for (let rt = 50; rt <= 1150; rt += 10) {
        const y = window.lcmsSurfaceAt(mz, rt) ?? 0;
        if (y < 0.3) continue;
        const hi = (0.8 * y);
        let a = rt;
        let b = rt;
        while ((window.lcmsSurfaceAt(mz, a - 2) ?? 0) >= hi && a > rt - 60) a -= 2;
        while ((window.lcmsSurfaceAt(mz, b + 2) ?? 0) >= hi && b < rt + 60) b += 2;
        const depth = b - a;
        if (depth < 12) continue; // side faces at least a few pixels wide
        if (!best || y > best.y) best = { mz, rt, rtEnd: b, y };
      }
    }
    return best;
  });
  expect(block, "no tall wide block found").not.toBeNull();
  // top face centre (a hair above the plane of the top quad); front side face
  // at half height, half-way between the front and back edges (the eye sits at +rt, az 0)
  const topPx = await page.evaluate((b) => window.lcmsProject(b.mz, b.rt, b.y + 0.0005), block!);
  const sidePx = await page.evaluate(
    (b) => window.lcmsProject(b.mz, b.rt + (b.rtEnd - b.rt) * 0.5, b.y * 0.25),
    block!,
  );
  expect(topPx, "block top not on screen").not.toBeNull();
  expect(sidePx, "block side not on screen").not.toBeNull();
  const got2 = await shot(page, [topPx!, sidePx!]);
  const [top, side] = got2;
  const bright = (c: [number, number, number]) => Math.max(c[0], c[1], c[2]);
  expect(
    bright(top) - bright(side) >= 25,
    `top ${top} (brightest ${bright(top)}) vs side ${side} (brightest ${bright(side)})`,
  ).toBe(true);
});
