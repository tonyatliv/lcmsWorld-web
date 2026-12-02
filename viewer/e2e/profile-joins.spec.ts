import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const small = new URL("../public/fixtures/small.lcms", import.meta.url);

test.skip(!existsSync(small), "small fixtures missing");

interface Probe {
  rtMid: number;
  joinMz: number;
  runMz: number[];
  groundX: number[];
  topY: number[];
  groundY: number[];
}

async function streamed(page: import("@playwright/test").Page) {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 4000; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 4) return st;
    } else stable = 0;
    prev = st.draw;
    await page.waitForTimeout(400);
  }
  throw new Error("stream never settled");
}

async function rowIsColoured(page: import("@playwright/test").Page, row: number): Promise<boolean[]> {
  const shot = (await page.locator("#gl").screenshot()).toString("base64");
  return page.evaluate(
    async ([b64, r]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const out: boolean[] = [];
      for (let x = 0; x < img.width; x++) {
        const d = ctx.getImageData(x, r, 1, 1).data;
        const bg = Math.abs(d[0] - 20) < 6 && Math.abs(d[1] - 23) < 6 && Math.abs(d[2] - 28) < 6;
        const mx = Math.max(d[0], d[1], d[2]);
        const mn = Math.min(d[0], d[1], d[2]);
        out.push(!bg && mx - mn > 40);
      }
      return out;
    },
    [shot, row] as const,
  );
}

test("profile: one continuous coloured run across an exact-tile join", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(1_800_000); // window-filling canvas: the exact stream at this zoom takes ~15 min
  page.on("pageerror", (e) => console.error(e.message));
  await page.goto("/?url=/fixtures/small.lcms");
  await expect(page.locator("#ip-file")).toContainText("small.lcms");
  await page.evaluate(() => {
    const s = window.lcmsState;
    s.camera.setDistance(0.35); // deep enough that neighbouring points sit >= 3 px apart
    s.camera.setElevation(0.4);
    s.detail = 10; // revision 2 refines when a grid cell exceeds 16.5/detail px;
    // on this canvas size detail 5 stops at level-1 grids, so ask for the deepest
    window.lcmsUi.gain = 4; // tall joined runs: room to sample between top and ground (also forces a render)
  });
  const st = await streamed(page);
  expect(st.exact).toBeGreaterThan(1); // a join must exist

  const probe = await page.evaluate<Probe | null>(() => {
    const s = window.lcmsState;
    const tidx = s.file!.tidx;
    const ex: { idx: number; mzMin: number; mzMax: number }[] = [];
    for (const idx of s.lastDraw) {
      const e = s.cache!.get(idx);
      if (e?.kind === "exact") ex.push({ idx, mzMin: tidx.mzMin[idx], mzMax: tidx.mzMax[idx] });
    }
    // all adjacent tile pairs; score each by the tallest continuous run of
    // same-scan points crossing the join (a tall run is easier to sample)
    const sc = s.file!.scans;
    let best: { rtMid: number; joinMz: number; runMz: number[]; groundX: number[]; topY: number[]; groundY: number[] } | null = null;
    let bestScore = -1;
    for (const a of ex) {
      for (const b of ex) {
        if (a.idx === b.idx || a.idx > b.idx) continue;
        if (Math.abs(b.mzMin - a.mzMax) > 0.5 && Math.abs(a.mzMin - b.mzMax) > 0.5) continue; // adjacent (tile bounds come from data)
        const left = a.mzMin < b.mzMin ? a : b;
        const right = a.mzMin < b.mzMin ? b : a;
        if (right.mzMin - left.mzMax > 1) continue; // real gap: nothing joins here
        const joinMz = (left.mzMax + right.mzMin) / 2;
        // revision 2: neighbours join when their gap is within the zero gap
        const half = s.ui.zeroGap;
        const ea = s.cache!.get(left.idx)!, eb = s.cache!.get(right.idx)!;
        const sa = Array.from(ea.cpu!.scanIds), sb = new Set(Array.from(eb.cpu!.scanIds));
        for (const scan of sa) {
          if (!sb.has(scan)) continue;
          const rtMid = (sc.rt[scan] + sc.rtEnd[scan]) / 2;
          const run: { mz: number; inten: number }[] = [];
          for (const e of [ea, eb]) {
            const pos = (e.cpu!.scanIds as Int32Array).indexOf(scan);
            if (pos < 0) continue;
            const off = e.cpu!.scanOff[pos];
            const cnt = e.cpu!.scanCount[pos];
            for (let p = off; p < off + cnt; p++) {
              if (e.cpu!.mz[p] >= joinMz - half && e.cpu!.mz[p] <= joinMz + half) run.push({ mz: e.cpu!.mz[p], inten: e.cpu!.inten[p] });
            }
          }
          if (run.length < 4) continue;
          run.sort((x, y) => x.mz - y.mz);
          const minH = Math.min(...run.map((r) => r.inten));
          if (best && minH <= bestScore) continue;
          bestScore = minH;
          const groundX: number[] = [];
          const topY: number[] = [];
          const groundY: number[] = [];
          let ok = true;
          const cv = document.querySelector("#gl")!;
          const onStage = (u: number, v: number) => u > 2 && u < cv.clientWidth - 2 && v > 2 && v < cv.clientHeight - 2;
          for (const r of run) {
            const h = window.lcmsSurfaceAt(r.mz, rtMid) ?? 0;
            const g = window.lcmsProject(r.mz, rtMid, 0);
            const t = window.lcmsProject(r.mz, rtMid, h);
            if (!g || !t) { ok = false; break; }
            if (!onStage(g[0], g[1]) || !onStage(t[0], t[1])) { ok = false; break; }
            groundX.push(g[0]);
            topY.push(t[1]);
            groundY.push(g[1]);
          }
          if (!ok) continue;
          best = { rtMid, joinMz, runMz: run.map((r) => r.mz), groundX, topY, groundY };
        }
      }
    }
    if (!best) return null;
    return best;
    // (bestScore declared just above the loops)
  });
  expect(probe, "no adjacent exact tiles with a common scan near the centre").not.toBeNull();
  const p = probe!;

  // E4: within ~10% of the ground the face colour equals the plane colour, so
  // sample 12% of the run's own height above the ground line, where the ramp
  // is saturated; every column between neighbouring points must be coloured
  // (the joined run / ghost blocks meet across the join).
  const ground = Math.min(...p.groundY);
  const minPairH = Math.min(
    ...p.groundY.slice(0, -1).map((_, k) => (p.groundY[k] + p.groundY[k + 1]) / 2 - Math.max(p.topY[k], p.topY[k + 1])),
  );
  expect(minPairH).toBeGreaterThan(20); // peak is tall enough to test
  const row = Math.round(ground - 0.12 * minPairH);
  const coloured = await rowIsColoured(page, row);
  for (let k = 0; k + 1 < p.groundX.length; k++) {
    const xa = Math.ceil(Math.min(p.groundX[k], p.groundX[k + 1]));
    const xb = Math.floor(Math.max(p.groundX[k], p.groundX[k + 1]));
    if (xb - xa < 3) continue; // sub-pixel spacing: nothing to prove
    for (let x = xa + 1; x <= xb - 1; x++) {
      expect(coloured[x], `background gap at x=${x} between points at ${p.runMz[k].toFixed(2)} and ${p.runMz[k + 1].toFixed(2)} (row ${row})`).toBe(true);
    }
  }
});

// G2: the ghost join at a tile boundary. Take an exact tile with a real ghost
// point; the scan line from the tile's last real point of that scan to the
// ghost m/z (at the scan's mid-time, half the smaller height) must be solid:
// every pixel between the projected endpoints is peak colour, never ground.
test("a scan's last point joins its ghost across the tile boundary", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(1_800_000);
  page.on("pageerror", (e) => console.error(e.message));
  await page.goto("/?url=/demo/small.lcms");
  await expect(page.locator("#ip-file")).toContainText("small.lcms");
  await page.evaluate(() => {
    const s = window.lcmsState;
    // deep enough that a 0.2-0.5 m/z join spans a few pixels: at 0.35 the widest on screen
    // was 2.5 px, under the 3 px this test needs to check anything (2026-11-28)
    s.camera.setDistance(0.25);
    s.camera.setElevation(0.4);
    s.detail = 10; // see above: deepest refinement needs detail 10 on a small canvas
    window.lcmsUi.gain = 4;
  });
  const st = await streamed(page);
  expect(st.exact).toBeGreaterThan(0);

  const seg = await page.evaluate<[number, number, number, number] | null>(() => {
    const s = window.lcmsState;
    let best: [number, number, number, number] | null = null;
    for (const idx of s.lastDraw) {
      const e = s.cache!.get(idx);
      if (e?.kind !== "exact" || !e.cpu?.hasGhosts) continue;
      const gm = e.cpu.ghostMz, gi = e.cpu.ghostInten;
      if (!gm || !gi) continue;
      for (let slot = 0; slot < e.cpu.scanIds.length; slot++) {
        if (Number.isNaN(gm[slot])) continue;
        const off = e.cpu.scanOff[slot], cnt = e.cpu.scanCount[slot];
        if (cnt < 1) continue;
        const scan = e.cpu.scanIds[slot];
        const lastMz = e.cpu.mz[off + cnt - 1];
        if (gm[slot] - lastMz > s.ui.zeroGap) continue; // beyond the zero gap: a shoulder, not a join
        const rtMid = (s.file!.scans.rt[scan] + s.file!.scans.rtEnd[scan]) / 2;
        const hA = window.lcmsSurfaceAt(lastMz, rtMid) ?? 0;
        const hB = window.lcmsSurfaceAt(gm[slot], rtMid) ?? 0;
        if (Math.min(hA, hB) < 0.02) continue;
        const y = Math.min(hA, hB) * 0.5;
        const A = window.lcmsProject(lastMz, rtMid, y);
        const B = window.lcmsProject(gm[slot], rtMid, y);
        if (!A || !B) continue;
        const cv = document.querySelector("#gl")!;
        const onStage = (p: [number, number]) => p[0] > 2 && p[0] < cv.clientWidth - 2 && p[1] > 2 && p[1] < cv.clientHeight - 2;
        if (!onStage(A) || !onStage(B)) continue;
        const dx = Math.abs(B[0] - A[0]);
        if (!best || dx > Math.abs(best[2] - best[0])) best = [A[0], A[1], B[0], B[1]];
      }
    }
    if (best && Math.abs(best[2] - best[0]) < 3) return null; // sub-pixel join: nothing to prove
    return best;
  });
  expect(seg, "no exact tile with a usable ghost point on screen").not.toBeNull();
  const [ax, ay, bx, by] = seg!;
  const shot = (await page.locator("#gl").screenshot()).toString("base64");
  const misses = await page.evaluate(
    async ([b64, ax, ay, bx, by]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const steps = Math.ceil(Math.hypot(bx - ax, by - ay));
      const bad: number[] = [];
      for (let k = 0; k <= steps; k++) {
        const x = Math.round(ax + ((bx - ax) * k) / steps);
        const y = Math.round(ay + ((by - ay) * k) / steps);
        const d = ctx.getImageData(x, y, 1, 1).data;
        const bg = Math.abs(d[0] - 20) < 6 && Math.abs(d[1] - 23) < 6 && Math.abs(d[2] - 28) < 6;
        const mx = Math.max(d[0], d[1], d[2]);
        const mn = Math.min(d[0], d[1], d[2]);
        if (bg || mx - mn <= 40) bad.push(k);
      }
      return bad;
    },
    [shot, ax, ay, bx, by] as const,
  );
  expect(misses, `ground-coloured pixels along the ghost join at [${ax},${ay}] -> [${bx},${by}]`).toEqual([]);
});

// G2: the m/z stretch doubles the on-screen spacing of neighbouring points
// (no fixed pixel width asserted: the ratio of the two spacings is the point).
test("doubling the m/z stretch doubles the on-screen width between neighbouring points", async ({ page }) => {
  await page.goto("/?url=/fixtures/small.lcms");
  await expect(page.locator("#ip-file")).toContainText("small.lcms");
  await streamed(page);
  const widths = await page.evaluate(() => {
    const widthAt = (sx: number): [number, number] | null => {
      window.lcmsUi.sx = sx;
      const a = window.lcmsProject(199.9, 450, 1);
      const b = window.lcmsProject(200.1, 450, 1);
      return a && b ? [Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])] : null;
    };
    const w1 = widthAt(0);
    const w2 = widthAt(1);
    window.lcmsUi.sx = 0;
    return w1 && w2 ? { w1, w2 } : null;
  });
  expect(widths).not.toBeNull();
  const dx1 = widths!.w1[0], dx2 = widths!.w2[0];
  expect(dx1).toBeGreaterThan(0.2);
  expect(dx2).toBeGreaterThan(dx1 * 1.8);
  expect(dx2).toBeLessThan(dx1 * 2.2);
});
