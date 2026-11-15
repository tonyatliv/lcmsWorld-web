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
    s.camera.distance = 1.5; // a shallower deep zoom that settles on this VM; still several adjacent exact tiles
    s.camera.elevation = 0.4;
    window.lcmsUi.gain = 4; // tall joined runs: room to sample between top and ground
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
    const meta = s.file!.meta;
    const half = meta.gap_mz; // 5 x median spacing: neighbours cross the join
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
          for (const r of run) {
            const h = window.lcmsSurfaceAt(r.mz, rtMid) ?? 0;
            const g = window.lcmsProject(r.mz, rtMid, 0);
            const t = window.lcmsProject(r.mz, rtMid, h);
            if (!g || !t) { ok = false; break; }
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

  // a row just above the ground line: every column between neighbouring
  // points must be coloured (the joined run / caps meet - D1).
  const row = Math.round(Math.min(...p.groundY)) - 3;
  expect(row).toBeGreaterThan(Math.max(...p.topY) + 4); // peak is tall enough to test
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
