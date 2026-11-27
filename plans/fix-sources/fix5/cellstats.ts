// Prints, for a .lcms file at several zoom levels, how many tiles the selector draws and the
// widest / deepest on-screen grid cell among them (PLAN_FIX5). Run from the viewer folder:
//   node scripts/cellstats.ts ../testdata/out/datasetB_noncent.lcms
import fs from "node:fs";
import { openFile } from "../src/format/open.ts";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import { makeTransform } from "../src/coords.ts";
import { select, tileScreenSize } from "../src/tiles/Selector.ts";

const path = process.argv[2];
const fd = fs.openSync(path, "r");
const source = {
  async read(offset: number, length: number): Promise<ArrayBuffer> {
    const b = Buffer.alloc(length);
    fs.readSync(fd, b, 0, length, offset);
    return b.buffer.slice(b.byteOffset, b.byteOffset + length) as ArrayBuffer;
  },
};
const file = await openFile(source);
const t = file.tidx;
const m = file.meta;
const W = 1600;
const H = 900;
const transform = makeTransform(m, 0, 0);
const target = { mz: (m.mz_min + m.mz_max) / 2, rt: (m.rt_min + m.rt_max) / 2 };
const budgets = { gridLayers: 2048, exactBytes: 256 * 2 ** 20 };
console.log(`${path}: ${t.tileCount} tiles, ${t.rootCount} roots`);
// what the roots alone look like at the opening view
{
  const cam = new OrbitCamera();
  cam.setAzimuth(0.175);
  cam.setElevation(0.7);
  cam.setDistance(3);
  const vp = cam.viewProjection(W, H) as unknown as Float32Array;
  let cw = 0;
  let cd = 0;
  for (let i = 0; i < t.rootCount; i++) {
    const s = tileScreenSize(t, i, transform, target, vp, W, H);
    cw = Math.max(cw, s[0] / (t.gridW[i] || 128));
    cd = Math.max(cd, s[1] / (t.gridH[i] || 64));
  }
  console.log(`roots only, opening view: widest cell ${cw.toFixed(1)} px, deepest ${cd.toFixed(1)} px`);
}
for (const d of [3, 2, 1.5, 1, 0.7, 0.5, 0.3, 0.15, 0.05]) {
  const cam = new OrbitCamera();
  cam.setAzimuth(0.175);
  cam.setElevation(0.7);
  cam.setDistance(d);
  const vp = cam.viewProjection(W, H) as unknown as Float32Array;
  const s = select({ tidx: t, transform, target, vp, viewW: W, viewH: H, detail: 5, maxHeight: 0.35, isResident: () => true, prevRefined: new Set(), budgets });
  let cw = 0;
  let cd = 0;
  let grid = 0;
  const levels = new Map<number, number>();
  for (const item of s.draw) {
    levels.set(t.level[item.idx], (levels.get(t.level[item.idx]) ?? 0) + 1);
    if (t.kind[item.idx] !== 0) continue;
    grid++;
    const sz = tileScreenSize(t, item.idx, transform, target, vp, W, H);
    cw = Math.max(cw, sz[0] / t.gridW[item.idx]);
    cd = Math.max(cd, sz[1] / t.gridH[item.idx]);
  }
  const lv = [...levels.entries()].sort((a, b) => a[0] - b[0]).map(([l, n]) => `L${l}:${n}`).join(" ");
  console.log(`distance ${d}: draw ${s.draw.length} (${grid} grid), widest cell ${cw.toFixed(1)} px, deepest ${cd.toFixed(1)} px | ${lv}`);
}
