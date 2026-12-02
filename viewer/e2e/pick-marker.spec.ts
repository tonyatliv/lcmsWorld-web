import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const small = new URL("../public/fixtures/small.lcms", import.meta.url);

test.skip(!existsSync(small), "small fixtures missing");

async function streamed(page: import("@playwright/test").Page) {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 1500; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 4) return st;
    } else stable = 0;
    prev = st.draw;
    await page.waitForTimeout(400);
  }
  throw new Error("stream never settled");
}

interface Pt {
  x: number; // projection of the point's top: the hover position and the marker target
  y: number;
  mz: number;
  scan: number;
}

test("D2 marker: the cross jumps between exact points; hidden over a grid tile @slow", async ({ page }) => {
  test.setTimeout(1_800_000); // exact streaming at this zoom takes minutes
  await page.goto("/?url=/fixtures/small.lcms");
  await expect(page.locator("#ip-file")).toContainText("small.lcms");
  await page.evaluate(() => {
    const s = window.lcmsState;
    s.camera.distance = 0.35; // neighbouring points sit >= 2 px apart (they were sub-pixel at 1.5)
    s.camera.elevation = 0.4;
    s.detail = 10; // revision 2 selector: exact tiles at this zoom need detail 10
    window.lcmsUi.gain = 4;
  });
  await streamed(page);
  const st = await page.evaluate(() => window.lcmsStats());
  expect(st.exact).toBeGreaterThan(0);

  // runs of three consecutive same-scan points that project on screen (up to 12 candidates;
  // a run can be hidden behind a taller peak in front, which the cursor then rightly picks)
  const runs = await page.evaluate<Pt[][]>(() => {
    const out: Pt[][] = [];
    const s = window.lcmsState;
    for (const idx of s.lastDraw) {
      const e = s.cache!.get(idx);
      if (e?.kind !== "exact") continue;
      const sc = s.file!.scans;
      for (let sl = 0; sl < e.cpu!.scanIds.length; sl++) {
        const ord = e.cpu!.scanIds[sl];
        const rtMid = (sc.rt[ord] + sc.rtEnd[ord]) / 2;
        const off = e.cpu!.scanOff[sl];
        const cnt = e.cpu!.scanCount[sl];
        const run: Pt[] = [];
        for (let p = off; p < off + cnt; p++) {
          const h = window.lcmsSurfaceAt(e.cpu!.mz[p], rtMid) ?? 0;
          const g = window.lcmsProject(e.cpu!.mz[p], rtMid, h);
          const cv = document.querySelector("#gl")!;
          // stage can be taller than the viewport: the mouse cannot reach
          // below it, so only consider points visible in the window too
          const hw = Math.min(cv.clientWidth, window.innerWidth);
          const hh = Math.min(cv.clientHeight, window.innerHeight);
          if (g && g[0] > 20 && g[0] < hw - 20 && g[1] > 20 && g[1] < hh - 20) {
            run.push({ x: g[0], y: g[1], mz: e.cpu!.mz[p], scan: ord });
          } else run.length = 0;
          if (run.length >= 5) {
            out.push([run[0], run[2], run[4]]);
            if (out.length >= 12) return out;
            run.length = 0; // the next candidate starts after this one
          }
        }
      }
    }
    return out;
  });
  expect(runs.length, "no five consecutive exact points project on screen").toBeGreaterThan(0);
  const marker = page.locator("#pick-marker");
  const cbox = (await page.locator("#gl").boundingBox())!;

  // the first candidate that is visible: hovering its first point's top picks a point of its
  // own scan (the cursor picks the point whose drawn shape it is on, so a run behind a
  // taller peak, or behind the next scan's block of the same peak, picks that instead)
  let pts: Pt[] | null = null;
  for (const run of runs) {
    await page.mouse.move(cbox.x + run[0].x, cbox.y + run[0].y);
    await page.waitForTimeout(400);
    const scan = await page.evaluate(() => window.lcmsState.pick?.scanId ?? null);
    if (scan === run[0].scan) {
      pts = run;
      break;
    }
  }
  expect(pts, "every candidate run is hidden behind other data").not.toBeNull();

  // hovering each point's top moves the marker to the projection of the picked point
  const picked: { mz: number; x: number; y: number; scan: number }[] = [];
  for (const pt of pts!) {
    await page.mouse.move(cbox.x + pt.x, cbox.y + pt.y);
    await page.waitForTimeout(400);
    await expect(marker, `hidden hovering m/z ${pt.mz}`).toBeVisible({ timeout: 15000 });
    const want = await page.evaluate(() => {
      const p = window.lcmsState.pick!;
      return { mz: p.mz, scan: p.scanId!, proj: window.lcmsProject(p.mz, p.rt, p.world[1]) };
    });
    const box = (await marker.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    expect(want.proj, `point ${want.mz} does not project on screen`).not.toBeNull();
    expect(Math.abs(cx - (cbox.x + want.proj![0])), `marker x for m/z ${want.mz}`).toBeLessThanOrEqual(1);
    expect(Math.abs(cy - (cbox.y + want.proj![1])), `marker y for m/z ${want.mz}`).toBeLessThanOrEqual(1);
    picked.push({ mz: want.mz, x: cbox.x + want.proj![0], y: cbox.y + want.proj![1], scan: want.scan });
  }
  // three distinct positions (the cross jumps between neighbouring points)
  expect(new Set(picked.map((p) => `${p.mz}`)).size).toBe(3);
  for (let i = 0; i < picked.length; i++)
    for (let j = i + 1; j < picked.length; j++)
      expect(Math.hypot(picked[i].x - picked[j].x, picked[i].y - picked[j].y), "marker positions too close").toBeGreaterThan(0.5);
  // the information panel shows the picked point
  await expect(page.locator("#ip-cursor")).toContainText(`${picked[2].scan} (spectrum_index`);

  // over a grid tile (zoomed out) the marker is hidden
  await page.evaluate(() => {
    window.lcmsState.camera.distance = 8;
    window.lcmsUi.gain = 1;
  });
  await page.waitForTimeout(600);
  await page.mouse.move(640, 360);
  await page.waitForTimeout(300);
  await expect(marker).toBeHidden();
});
