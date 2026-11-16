// Prints what the tile selector wants to draw for a .lcms file at several zoom levels,
// with every tile assumed loaded. Run from the viewer folder:
//   node scripts/selstats.ts ../testdata/out/datasetB_noncent.lcms
// Every row must be inside the budgets (PLAN_FIX2 G1).
import fs from "node:fs";
import { openFile } from "../src/format/open.ts";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import { makeTransform } from "../src/coords.ts";
import { BUDGET_FRACTION, select, tileCost } from "../src/tiles/Selector.ts";

const path = process.argv[2];
if (!path) {
  console.error("usage: node scripts/selstats.ts <file.lcms>");
  process.exit(2);
}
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
let bad = 0;
console.log(`${path}: ${t.tileCount} tiles, ${t.rootCount} roots`);
for (const d of [3, 2, 1.5, 1, 0.7, 0.5, 0.3, 0.15, 0.05, 0.01]) {
  const cam = new OrbitCamera();
  cam.setAzimuth(0.175);
  cam.setElevation(0.7);
  cam.setDistance(d);
  const vp = cam.viewProjection(W, H) as unknown as Float32Array;
  const s = select({ tidx: t, transform, target, vp, viewW: W, viewH: H, detail: 5, maxHeight: 0.35, isResident: () => true, prevRefined: new Set(), budgets });
  let grid = 0;
  let exact = 0;
  for (const idx of s.used) {
    const c = tileCost(t, idx);
    grid += c.grid;
    exact += c.exact;
  }
  const ok = grid <= budgets.gridLayers * BUDGET_FRACTION && exact <= budgets.exactBytes * BUDGET_FRACTION;
  if (!ok) bad++;
  console.log(
    `distance ${d}: draw items ${s.draw.length}, loaded tiles needed ${grid} grid + ${(exact / 2 ** 20).toFixed(0)} MB exact ` +
      `(limits ${Math.floor(budgets.gridLayers * BUDGET_FRACTION)} / ${Math.floor((budgets.exactBytes * BUDGET_FRACTION) / 2 ** 20)} MB) ${ok ? "ok" : "OVER"}`,
  );
}
process.exit(bad > 0 ? 1 : 0);
