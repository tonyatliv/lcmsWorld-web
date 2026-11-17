// Writes a small demonstration annotation file for a .lcms file: the highest local maxima
// of its top-level grid tiles, labelled "Peak 1", "Peak 2", ... (PLAN_ANNOTATIONS L4).
// Run from the viewer folder:
//   node scripts/make-demo-annotations.ts public/demo/small.lcms public/demo/small-annotations.csv
import fs from "node:fs";
import { openFile } from "../src/format/open.ts";
import { decodeGridTile } from "../src/format/payloads.ts";

const [inPath, outPath, countArg] = process.argv.slice(2);
if (!inPath || !outPath) {
  console.error("usage: node scripts/make-demo-annotations.ts <file.lcms> <out.csv> [count=12]");
  process.exit(2);
}
const count = Number(countArg ?? 12);
const fd = fs.openSync(inPath, "r");
const file = await openFile({
  async read(offset: number, length: number): Promise<ArrayBuffer> {
    const b = Buffer.alloc(length);
    fs.readSync(fd, b, 0, length, offset);
    return b.buffer.slice(b.byteOffset, b.byteOffset + length) as ArrayBuffer;
  },
});
const t = file.tidx;
const found: { mz: number; rt: number; v: number }[] = [];
for (let i = 0; i < t.rootCount; i++) {
  if (t.kind[i] !== 0) continue;
  const g = decodeGridTile(await file.tilePayload(i));
  const at = (r: number, c: number) => (r < 0 || c < 0 || r >= g.h || c >= g.w ? -Infinity : g.value[r * g.w + c]);
  for (let r = 0; r < g.h; r++) {
    for (let c = 0; c < g.w; c++) {
      const v = at(r, c);
      if (!(v > 0)) continue;
      let max = true;
      for (let dr = -2; dr <= 2 && max; dr++) for (let dc = -2; dc <= 2; dc++) if ((dr || dc) && at(r + dr, c + dc) > v) { max = false; break; }
      if (!max) continue;
      const mz = t.mzMin[i] + ((c + 0.5) * (t.mzMax[i] - t.mzMin[i])) / g.w;
      found.push({ mz, rt: t.rtMin[i] + g.rowRt[r], v });
    }
  }
}
found.sort((a, b) => b.v - a.v);
const lines = ["label,m/z,RT (s),score"];
found.slice(0, count).forEach((p, k) => lines.push(`Peak ${k + 1},${p.mz.toFixed(4)},${p.rt.toFixed(2)},${p.v.toPrecision(4)}`));
fs.writeFileSync(outPath, lines.join("\n") + "\n");
console.log(`${outPath}: ${Math.min(count, found.length)} annotations`);
