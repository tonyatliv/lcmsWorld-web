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

// as e2e/grid-lines-axes.spec.ts: force no-op re-renders until a full render+drain cycle changes nothing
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

// compositor-stable read: two identical 1.5 s-apart grabs
async function stablePixels(page: import("@playwright/test").Page, pts: [number, number][]): Promise<[number, number, number][]> {
  let prev = await shot(page, pts);
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const next = await shot(page, pts);
    if (JSON.stringify(prev) === JSON.stringify(next)) return next;
    prev = next;
  }
  return prev;
}

const near = (want: [number, number, number], got: [number, number, number]): boolean =>
  want.every((v, i) => Math.abs(v - got[i]) <= 3);

test("ground plane is the ramp base, sky is the background, and the two differ", async ({ page }) => {
  test.setTimeout(900_000); // streaming exact tiles on this VM takes a couple of minutes
  // deviation from the plan (which says demo/small.lcms): that file is a
  // continuous profile, every point has positive intensity, and lcmsSurfaceAt
  // never reports 0 anywhere inside the data. small_c.lcms (centroid) has
  // zero-height gaps between sticks, which is what this test needs.
  // this test reads ground and face colours: no wireframe lines over them
  await page.addInitScript(() => localStorage.setItem("lcmsworld.settings", JSON.stringify({ wireframe: false })));
  await page.goto("/?url=/fixtures/small_c.lcms");
  await expect(page.locator("#ip-file")).toContainText("small_c.lcms");
  await page.evaluate(() => {
    window.lcmsUi.flatLighting = true; // uniform lighting: the plane is exactly the ramp base
  });
  await settled(page);

  // (a) a ground pixel at a position with no data, clear of any skirt: the
  // height must be 0 over a +-4 m/z x +-10 s neighbourhood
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

  let got = await stablePixels(page, [spot!, [4, 4]]);
  const ground = got[0];
  const sky = got[1];
  expect(near(RAMP_BASE, ground), `ground pixel ${ground}`).toBe(true);

  // (b) the sky at the default view equals the background setting and differs from the ground
  const bgHex = await page.evaluate(() => document.documentElement.style.getPropertyValue("--bg").trim());
  const bg = [parseInt(bgHex.slice(1, 3), 16), parseInt(bgHex.slice(3, 5), 16), parseInt(bgHex.slice(5, 7), 16)] as [
    number,
    number,
    number,
  ];
  expect(near(bg, sky), `sky pixel ${sky} vs ${bgHex}`).toBe(true);
  expect(ground.some((v, i) => Math.abs(v - sky[i]) > 3), "ground and sky must be visibly different").toBe(true);

  // (c) changing the background preset moves the sky, not the plane
  await page.click('.menu-top:has-text("View")');
  await page.locator(".menu-popup").last().locator('.menu-row:has-text("Both views")').hover();
  await page.click('.menu-row:has-text("Background colour")');
  await page.locator(".menu-popup").last().locator('.menu-row:has-text("Dark")').click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  got = await stablePixels(page, [spot!, [4, 4]]);
  const dark = [0x14, 0x16, 0x1a] as [number, number, number];
  expect(near(dark, got[1]), `sky after Dark ${got[1]}`).toBe(true);
  expect(near(RAMP_BASE, got[0]), `ground after Dark ${got[0]}`).toBe(true);
});
