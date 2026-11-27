import { describe, expect, it } from "vitest";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import type { WorldTransform } from "../src/coords.ts";
import type { TileIndex } from "../src/format/tidx.ts";
import {
  boxOutsideFrustum,
  BUDGET_FRACTION,
  frustumPlanes,
  CELL_PX_AT_DETAIL_1,
  select,
  SizeCache,
  tileBox,
  tileCost,
  visibleCellPx,
  type SelectBudgets,
  type Selection,
} from "../src/tiles/Selector.ts";

/**
 * Synthetic index shaped like a large real file built with the binary split rule
 * (PLAN_FIX4 H1): 6 roots; a binary pyramid down to 96 strips (full m/z width, thin in
 * time); each strip halved along m/z six times (64 slices), then halved along time,
 * m/z, time (8 levels of grid tiles below the strip root); leaves are exact tiles.
 */
const MZ0 = 300;
const MZ1 = 1700;
const RT0 = 0;
const RT1 = 16000;

interface Draft {
  kind: number;
  mz0: number;
  mz1: number;
  rt0: number;
  rt1: number;
  kids: Draft[];
}

function makeIndex(): TileIndex {
  const halve = (d: Draft, axis: "mz" | "rt", kind: number): void => {
    for (let i = 0; i < 2; i++) {
      d.kids.push({
        kind,
        mz0: axis === "mz" ? d.mz0 + ((d.mz1 - d.mz0) * i) / 2 : d.mz0,
        mz1: axis === "mz" ? d.mz0 + ((d.mz1 - d.mz0) * (i + 1)) / 2 : d.mz1,
        rt0: axis === "rt" ? d.rt0 + ((d.rt1 - d.rt0) * i) / 2 : d.rt0,
        rt1: axis === "rt" ? d.rt0 + ((d.rt1 - d.rt0) * (i + 1)) / 2 : d.rt1,
        kids: [],
      });
    }
  };
  // below a strip: m/z x6, then rt, m/z, rt; the last level is exact
  const STRIP_AXES: ("mz" | "rt")[] = ["mz", "mz", "mz", "mz", "mz", "mz", "rt", "mz", "rt"];
  const growStrip = (d: Draft, level: number): void => {
    if (level >= STRIP_AXES.length) return;
    halve(d, STRIP_AXES[level], level === STRIP_AXES.length - 1 ? 1 : 0);
    for (const k of d.kids) growStrip(k, level + 1);
  };
  const growPyramid = (d: Draft, level: number): void => {
    if (level >= 4) {
      growStrip(d, 0); // d is a strip root
      return;
    }
    halve(d, "rt", 0);
    for (const k of d.kids) growPyramid(k, level + 1);
  };
  const roots: Draft[] = [];
  for (let r = 0; r < 6; r++) {
    const root: Draft = { kind: 0, mz0: MZ0, mz1: MZ1, rt0: RT0 + ((RT1 - RT0) * r) / 6, rt1: RT0 + ((RT1 - RT0) * (r + 1)) / 6, kids: [] };
    growPyramid(root, 0);
    roots.push(root);
  }
  // breadth-first order, children contiguous
  const order: Draft[] = [];
  const firstChild: number[] = [];
  let queue = roots.slice();
  while (queue.length > 0) {
    const next: Draft[] = [];
    for (const d of queue) {
      order.push(d);
      next.push(...d.kids);
    }
    queue = next;
  }
  const pos = new Map<Draft, number>();
  order.forEach((d, i) => pos.set(d, i));
  for (const d of order) firstChild.push(d.kids.length > 0 ? pos.get(d.kids[0])! : 0xffffffff);
  const n = order.length;
  const f64 = (f: (d: Draft) => number) => Float64Array.from(order.map(f));
  return {
    tileCount: n,
    rootCount: roots.length,
    offset: Float64Array.from(order.map((_, i) => 64 + i * 100)),
    length: new Uint32Array(n).fill(100),
    rawLength: new Uint32Array(n).fill(100),
    kind: Uint8Array.from(order.map((d) => d.kind)),
    encoding: new Uint8Array(n).fill(1),
    level: new Uint16Array(n),
    firstChild: Uint32Array.from(firstChild),
    childCount: Uint16Array.from(order.map((d) => d.kids.length)),
    gridW: Uint16Array.from(order.map((d) => (d.kind === 0 ? 128 : 0))),
    gridH: Uint16Array.from(order.map((d) => (d.kind === 0 ? 64 : 0))),
    mzMin: f64((d) => d.mz0),
    mzMax: f64((d) => d.mz1),
    rtMin: f64((d) => d.rt0),
    rtMax: f64((d) => d.rt1),
    maxIntensity: new Float32Array(n).fill(1),
    nPoints: Uint32Array.from(order.map((d) => (d.kind === 1 ? 11000 : 1280000))),
  } as unknown as TileIndex;
}

const tidx = makeIndex();
const W = 1600;
const H = 900;
const transform: WorldTransform = { kx: 16 / 9 / (MZ1 - MZ0), kz: 1 / (RT1 - RT0), sx: 1, sz: 1 };
const target = { mz: (MZ0 + MZ1) / 2, rt: (RT0 + RT1) / 2 };
const DEFAULT: SelectBudgets = { gridLayers: 2048, exactBytes: 256 * 2 ** 20 };

function vpAt(distance: number): Float32Array {
  const cam = new OrbitCamera();
  cam.setAzimuth(0.175);
  cam.setElevation(0.7);
  cam.setDistance(distance);
  return cam.viewProjection(W, H) as unknown as Float32Array;
}

function run(vp: Float32Array, isResident: (i: number) => boolean, prev: Set<number>, budgets = DEFAULT): Selection {
  return select({ tidx, transform, target, vp, viewW: W, viewH: H, detail: 5, maxHeight: 0.35, isResident, prevRefined: prev, budgets });
}

function drawCost(s: Selection): { grid: number; exact: number } {
  let grid = 0;
  let exact = 0;
  for (const idx of new Set([...s.used, ...s.want.map((w) => w.idx)])) {
    const c = tileCost(tidx, idx);
    grid += c.grid;
    exact += c.exact;
  }
  return { grid, exact };
}

describe("Selector (PLAN_FIX2 E1, PLAN_FIX4 H2)", () => {
  it("never asks for more than 70 % of the budgets, at any zoom", () => {
    for (const d of [3, 1.5, 1, 0.5, 0.3, 0.15, 0.05]) {
      const s = run(vpAt(d), () => true, new Set());
      const c = drawCost(s);
      expect(c.grid).toBeLessThanOrEqual(DEFAULT.gridLayers * BUDGET_FRACTION);
      expect(c.exact).toBeLessThanOrEqual(DEFAULT.exactBytes * BUDGET_FRACTION);
      expect(s.draw.length).toBeLessThan(3000);
      expect(s.want).toHaveLength(0);
    }
  });

  it("no blocky tiles: drawn grid tiles have small on-screen cells at every zoom", () => {
    const threshold = CELL_PX_AT_DETAIL_1 / 5;
    for (const d of [3, 2, 1.5, 1, 0.7, 0.5, 0.3, 0.15, 0.05]) {
      const vp = vpAt(d);
      const s = run(vp, () => true, new Set());
      let worst = 0;
      for (const item of s.draw) {
        if (tidx.kind[item.idx] !== 0 || tidx.childCount[item.idx] === 0) continue;
        worst = Math.max(worst, visibleCellPx(tidx, item.idx, transform, target, vp, W, H, 0.35));
      }
      // far out the size rule alone decides; closer in the budget may stop refinement,
      // but because the blockiest tiles are refined first the worst case stays small
      expect(worst, `distance ${d}`).toBeLessThanOrEqual(d >= 2 ? threshold : threshold * 2);
    }
  });

  it("a long thin tile is refined when its columns are wide on screen, however thin it is", () => {
    // strips at the opening view are a few pixels tall but hundreds wide
    const s = run(vpAt(3), () => true, new Set());
    const strips = [...s.refined].filter((i) => tidx.mzMax[i] - tidx.mzMin[i] === MZ1 - MZ0 && tidx.rtMax[i] - tidx.rtMin[i] < (RT1 - RT0) / 90);
    expect(strips.length).toBeGreaterThan(0);
  });

  for (const scale of [1, 0.1]) {
    it(`settles and then stays still (budgets x${scale})`, () => {
      const budgets: SelectBudgets = { gridLayers: Math.floor(2048 * scale), exactBytes: 256 * 2 ** 20 * scale };
      const resident = new Map<number, number>(); // idx -> last used frame
      let grid = 0;
      let exact = 0;
      let frame = 0;
      let prev = new Set<number>();
      for (let i = 0; i < tidx.rootCount; i++) {
        resident.set(i, 0);
        grid++;
      }
      const hasResidentChild = (i: number): boolean => {
        for (let c = tidx.firstChild[i]; c < tidx.firstChild[i] + tidx.childCount[i]; c++) if (resident.has(c)) return true;
        return false;
      };
      for (const d of [3, 1, 0.3, 0.05, 0.5, 3]) { // zoom in, then back out
        const vp = vpAt(d);
        let settledAt = -1;
        let settledList = "";
        const after = { evictions: 0, wants: 0, changes: 0 };
        for (let f = 0; f < 6000; f++) {
          frame++;
          const s = run(vp, (i) => resident.has(i), prev, budgets);
          prev = s.refined;
          for (const u of s.used) resident.set(u, frame);
          // the loader: install up to 6 wanted tiles per frame, best first
          const wants = s.want.slice().sort((a, b) => b.priority - a.priority).slice(0, 6);
          for (const w of wants) {
            const c = tileCost(tidx, w.idx);
            if (grid + c.grid > budgets.gridLayers || exact + c.exact > budgets.exactBytes) {
              // the cache: evict least recently used tiles not used in the last 30 frames
              const candidates = [...resident.entries()]
                .filter(([i, used]) => i >= tidx.rootCount && !hasResidentChild(i) && used < frame - 30)
                .sort((a, b) => a[1] - b[1]);
              for (const [i] of candidates) {
                if (grid + c.grid <= budgets.gridLayers * 0.9 && exact + c.exact <= budgets.exactBytes * 0.9) break;
                const ci = tileCost(tidx, i);
                resident.delete(i);
                grid -= ci.grid;
                exact -= ci.exact;
                if (settledAt >= 0) after.evictions++;
              }
              if (grid + c.grid > budgets.gridLayers || exact + c.exact > budgets.exactBytes) continue;
            }
            resident.set(w.idx, frame);
            grid += c.grid;
            exact += c.exact;
          }
          const list = s.draw.map((x) => `${x.idx}${x.clip ? "c" : ""}`).join(",");
          if (settledAt < 0) {
            if (s.want.length === 0) {
              settledAt = f;
              settledList = list;
            }
          } else {
            if (s.want.length > 0) after.wants++;
            if (list !== settledList) after.changes++;
            if (f >= settledAt + 200) break;
          }
        }
        expect(settledAt, `distance ${d} never settled`).toBeGreaterThanOrEqual(0);
        expect(after, `distance ${d}`).toEqual({ evictions: 0, wants: 0, changes: 0 });
        expect(grid).toBeLessThanOrEqual(budgets.gridLayers);
        expect(exact).toBeLessThanOrEqual(budgets.exactBytes);
      }
    });
  }

  it("draws loaded children at once and fills a missing child from its parent, clipped", () => {
    const vp = vpAt(0.3);
    const full = run(vp, () => true, new Set());
    // a refined tile with at least two visible children
    const planes = frustumPlanes(vp);
    const isVisible = (i: number): boolean => {
      const b = tileBox(tidx, i, transform, target, 0.35);
      return !boxOutsideFrustum(planes, b[0], b[1], b[2], b[3], b[4], b[5]);
    };
    let parent = -1;
    let missing = -1;
    for (const p of full.refined) {
      const kids: number[] = [];
      for (let c = tidx.firstChild[p]; c < tidx.firstChild[p] + tidx.childCount[p]; c++) if (isVisible(c)) kids.push(c);
      if (kids.length >= 2 && kids.every((k) => tidx.childCount[k] === 0)) {
        parent = p;
        missing = kids[0];
        break;
      }
    }
    expect(parent).toBeGreaterThanOrEqual(0);
    const s = run(vp, (i) => i !== missing, full.refined);
    expect(s.want.map((w) => w.idx)).toEqual([missing]);
    const clipped = s.draw.filter((x) => x.clip !== null);
    expect(clipped).toHaveLength(1);
    expect(clipped[0].idx).toBe(parent);
    // the clip rectangle covers the missing child's box
    const b = tileBox(tidx, missing, transform, target, 0.35);
    const clip = clipped[0].clip!;
    expect(clip[0]).toBeLessThanOrEqual(b[0]);
    expect(clip[1]).toBeGreaterThanOrEqual(b[1]);
    expect(clip[2]).toBeLessThanOrEqual(b[4]);
    expect(clip[3]).toBeGreaterThanOrEqual(b[5]);
    // the other visible children are still drawn whole
    const whole = new Set(s.draw.filter((x) => x.clip === null).map((x) => x.idx));
    for (let c = tidx.firstChild[parent]; c < tidx.firstChild[parent] + tidx.childCount[parent]; c++) {
      if (c !== missing && isVisible(c)) expect(whole.has(c)).toBe(true);
    }
    expect(whole.has(parent)).toBe(false);
  });

  it("never asks for a tile that is off screen", () => {
    for (const d of [1, 0.3, 0.05]) {
      const vp = vpAt(d);
      const planes = frustumPlanes(vp);
      // nothing loaded except the roots: collect wants over a full load
      const resident = new Set<number>();
      for (let i = 0; i < tidx.rootCount; i++) resident.add(i);
      let prev = new Set<number>();
      for (let f = 0; f < 4000; f++) {
        const s = run(vp, (i) => resident.has(i), prev);
        prev = s.refined;
        if (s.want.length === 0) break;
        for (const w of s.want) {
          const b = tileBox(tidx, w.idx, transform, target, 0.35);
          expect(boxOutsideFrustum(planes, b[0], b[1], b[2], b[3], b[4], b[5])).toBe(false);
          resident.add(w.idx);
        }
      }
    }
  });

  it("hysteresis: a small zoom-out does not undo refinement", () => {
    let shown = false;
    for (const d of [3.4, 3.2, 3, 2.8, 2.6, 2.4, 2.2, 2]) { // distances where the budget is not the limit
      const r0 = run(vpAt(d), () => true, new Set()).refined;
      const out = vpAt(d * 1.06);
      const withMemory = run(out, () => true, r0).refined;
      for (const idx of r0) expect(withMemory.has(idx)).toBe(true);
      const withoutMemory = run(out, () => true, new Set()).refined;
      if ([...r0].some((idx) => !withoutMemory.has(idx))) shown = true;
    }
    expect(shown, "no distance where hysteresis made a difference: test is not exercising it").toBe(true);
  });
});

describe("cell size measure (visibleCellPx)", () => {
  function low(azimuth: number, elevation: number, distance: number): { cam: OrbitCamera; vp: Float32Array } {
    const cam = new OrbitCamera();
    cam.setAzimuth(azimuth);
    cam.setElevation(elevation);
    cam.setDistance(distance);
    return { cam, vp: cam.viewProjection(W, H) as unknown as Float32Array };
  }
  const measure = (i: number, vp: Float32Array): number => visibleCellPx(tidx, i, transform, target, vp, W, H, 0.35);
  const reachesBehind = (i: number, vp: Float32Array): boolean => {
    const b = tileBox(tidx, i, transform, target, 0);
    return [b[0], b[1]].some((x) => [b[4], b[5]].some((z) => vp[3] * x + vp[11] * z + vp[15] <= 0));
  };

  // user report (low-resolution block mid-screen): looking along m/z at a low angle, a tile
  // running away from the camera was rated by its average cell and left unrefined
  for (const [azimuth, elevation, distance] of [[1.56144, 0.3578, 0.0435], [1.56, 0.1, 0.05], [1.56, 0.3, 0.3], [0.175, 0.15, 0.3]]) {
    it(`no blocky place anywhere on the ground in view (${azimuth}, ${elevation}, ${distance})`, () => {
      const { cam, vp } = low(azimuth, elevation, distance);
      const s = run(vp, () => true, new Set());
      const threshold = CELL_PX_AT_DETAIL_1 / 5;
      let sampled = 0;
      for (let a = 0.5; a < 40; a++) {
        for (let b = 0.5; b < 24; b++) {
          const px = (a / 40) * W;
          const py = (b / 24) * H;
          const g = cam.rayToGround(px, py, W, H);
          if (!g) continue;
          const mz = target.mz + g.x / transform.kx;
          const rt = target.rt + g.z / transform.kz;
          const item = s.draw.find(
            ({ idx }) => mz >= tidx.mzMin[idx] && mz <= tidx.mzMax[idx] && rt >= tidx.rtMin[idx] && rt <= tidx.rtMax[idx],
          );
          if (!item || tidx.kind[item.idx] !== 0 || tidx.childCount[item.idx] === 0) continue;
          // the cell there, measured by projecting both its sides
          const project = (x: number, z: number): [number, number] => {
            const w = vp[3] * x + vp[11] * z + vp[15];
            return [((vp[0] * x + vp[8] * z + vp[12]) / w) * (W / 2), ((vp[1] * x + vp[9] * z + vp[13]) / w) * (H / 2)];
          };
          const box = tileBox(tidx, item.idx, transform, target, 0);
          const hx = (box[1] - box[0]) / 128 / 2;
          const hz = (box[5] - box[4]) / 64 / 2;
          const x0 = project(g.x - hx, g.z);
          const x1 = project(g.x + hx, g.z);
          const z0 = project(g.x, g.z - hz);
          const z1 = project(g.x, g.z + hz);
          const cell = Math.max(Math.hypot(x1[0] - x0[0], x1[1] - x0[1]), Math.hypot(z1[0] - z0[0], z1[1] - z0[1]));
          expect(cell).toBeLessThanOrEqual(threshold * 1.05);
          sampled++;
        }
      }
      expect(sampled).toBeGreaterThan(100);
    });
  }

  it("tiles reaching behind the camera have a finite load priority, in order with the others", () => {
    const { vp } = low(0.175, 0.12, 0.3);
    const resident = new Set<number>();
    for (let i = 0; i < tidx.rootCount; i++) resident.add(i);
    const seen = new Map<number, number>();
    let prev = new Set<number>();
    for (let f = 0; f < 500; f++) {
      const s = run(vp, (i) => resident.has(i), prev);
      prev = s.refined;
      if (s.want.length === 0) break;
      for (const w of s.want) {
        seen.set(w.idx, w.priority);
        resident.add(w.idx);
      }
    }
    const behind = [...seen.keys()].filter((i) => reachesBehind(i, vp));
    const front = [...seen.keys()].filter((i) => !reachesBehind(i, vp));
    expect(behind.length, "the test is not exercising it").toBeGreaterThan(0);
    for (const [i, priority] of seen) {
      expect(Number.isFinite(priority)).toBe(true);
      expect(priority).toBeLessThanOrEqual(measure(i, vp));
    }
    expect(front.some((f) => behind.some((b) => seen.get(f)! > seen.get(b)!))).toBe(true);
  });

  it("is 0 for a tile with no part of its box in view", () => {
    const deep = vpAt(0.05);
    const planes = frustumPlanes(deep);
    let checked = 0;
    for (let i = 0; i < tidx.tileCount; i += 97) {
      const b = tileBox(tidx, i, transform, target, 0.35);
      if (!boxOutsideFrustum(planes, b[0], b[1], b[2], b[3], b[4], b[5])) continue;
      expect(measure(i, deep)).toBe(0);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe("tile sizes kept while the view stays the same (SizeCache)", () => {
  interface View {
    az: number;
    d: number;
    mz: number;
    w: number;
    maxHeight: number;
    sx: number;
  }
  const base: View = { az: 0.2, d: 0.2, mz: 900, w: W, maxHeight: 0.35, sx: 1 };
  const go = (v: View, sizes?: SizeCache, index: TileIndex = tidx): Selection => {
    const cam = new OrbitCamera();
    cam.setAzimuth(v.az);
    cam.setElevation(0.3);
    cam.setDistance(v.d);
    return select({
      tidx: index, transform: { ...transform, sx: v.sx }, target: { mz: v.mz, rt: 8000 }, vp: cam.viewProjection(v.w, H) as unknown as Float32Array,
      viewW: v.w, viewH: H, detail: 5, maxHeight: v.maxHeight, isResident: () => true, prevRefined: new Set(), budgets: DEFAULT, sizes,
    });
  };

  it("a still view is measured once, with the same result", () => {
    const sizes = new SizeCache();
    const first = go(base, sizes);
    expect(sizes.measured).toBeGreaterThan(0);
    const again = go(base, sizes);
    expect(sizes.measured).toBe(0);
    expect(again.draw).toEqual(first.draw);
    expect(again.draw).toEqual(go(base).draw);
  });
  for (const change of [{ az: 0.2001 }, { d: 0.2001 }, { mz: 900.01 }, { w: W - 1 }, { maxHeight: 0.36 }, { sx: 1.01 }] as Partial<View>[]) {
    it(`any change of the view is measured afresh: ${Object.keys(change)[0]}`, () => {
      const sizes = new SizeCache();
      go(base, sizes);
      const v = { ...base, ...change };
      const s = go(v, sizes);
      expect(sizes.measured).toBeGreaterThan(0);
      const fresh = go(v);
      expect(s.draw).toEqual(fresh.draw);
      expect([...s.refined]).toEqual([...fresh.refined]);
    });
  }
  it("another file's tiles (or a checkpoint's) are measured afresh in the same view", () => {
    const sizes = new SizeCache();
    go(base, sizes);
    go(base, sizes, { ...tidx });
    expect(sizes.measured).toBeGreaterThan(0);
  });
});

describe("render distance (detailDistance)", () => {
  const view = (el: number, d: number) => {
    const cam = new OrbitCamera();
    cam.setAzimuth(0.175);
    cam.setElevation(el);
    cam.setDistance(d);
    return { vp: cam.viewProjection(W, H) as unknown as Float32Array, eye: cam.eye() };
  };
  const go = (v: { vp: Float32Array; eye: ArrayLike<number> }, far?: number): Selection =>
    select({ tidx, transform, target, vp: v.vp, viewW: W, viewH: H, detail: 5, maxHeight: 0.35, isResident: () => true, prevRefined: new Set(), budgets: DEFAULT, detailDistance: far, eye: v.eye });
  const points = (s: Selection): number => s.draw.reduce((n, x) => n + (tidx.kind[x.idx] === 0 ? 0 : tidx.nPoints[x.idx]), 0);

  it("no limit is the same as before, and a view from above is not touched by any limit", () => {
    for (const v of [view(0.7, 0.3), view(0.05, 0.05)]) expect(go(v, Infinity).draw).toEqual(go(v).draw);
    const above = view(1.2, 0.3);
    expect(go(above, 3).draw).toEqual(go(above).draw);
  });
  it("a draw limit: nothing whose nearest point is further away is drawn or asked for", () => {
    const v = view(0.05, 0.03);
    const cam = Math.hypot(v.eye[0], v.eye[1], v.eye[2]);
    const s = select({ tidx, transform, target, vp: v.vp, viewW: W, viewH: H, detail: 5, maxHeight: 0.35, isResident: (i) => i % 5 !== 0, prevRefined: new Set(), budgets: DEFAULT, detailDistance: 3, drawDistance: 8, eye: v.eye });
    const ids = [...s.draw.map((x) => x.idx), ...s.want.map((w) => w.idx)];
    expect(ids.length).toBeGreaterThan(0);
    for (const i of ids) {
      const b = tileBox(tidx, i, transform, target, 0.35);
      const dx = Math.max(b[0] - v.eye[0], 0, v.eye[0] - b[1]);
      const dy = Math.max(b[2] - v.eye[1], 0, v.eye[1] - b[3]);
      const dz = Math.max(b[4] - v.eye[2], 0, v.eye[2] - b[5]);
      expect(Math.hypot(dx, dy, dz) / cam).toBeLessThanOrEqual(8 + 1e-9);
    }
    expect(s.draw.length).toBeLessThan(go(v, 3).draw.length);
  });
  it("at a shallow angle close in, less is drawn far away; what is near is as before", () => {
    const v = view(0.05, 0.003);
    const full = go(v);
    const short = go(v, 3);
    expect(points(short)).toBeLessThan(points(full) * 0.5); // 440 k -> 165 k on this synthetic file
    // within the render distance nothing changes: every tile drawn there is drawn the same
    const cam = Math.hypot(v.eye[0], v.eye[1], v.eye[2]);
    const nearest = (i: number): number => {
      const b = tileBox(tidx, i, transform, target, 0.35);
      const dx = Math.max(b[0] - v.eye[0], 0, v.eye[0] - b[1]);
      const dy = Math.max(b[2] - v.eye[1], 0, v.eye[1] - b[3]);
      const dz = Math.max(b[4] - v.eye[2], 0, v.eye[2] - b[5]);
      return Math.hypot(dx, dy, dz) / cam;
    };
    const near = full.draw.filter((x) => nearest(x.idx) <= 3).map((x) => x.idx);
    expect(near.length).toBeGreaterThan(0);
    const drawnShort = new Set(short.draw.map((x) => x.idx));
    for (const i of near) expect(drawnShort.has(i)).toBe(true);
    // and nothing goes missing: the drawn tiles still cover the same ground
    const area = (s: Selection): number => s.draw.filter((x) => x.clip === null).reduce((a, x) => a + (tidx.mzMax[x.idx] - tidx.mzMin[x.idx]) * (tidx.rtMax[x.idx] - tidx.rtMin[x.idx]), 0);
    expect(area(short)).toBeGreaterThan(area(full) * 0.98);
  });
});

describe("unknown tiles (PLAN_SERVER K2b A4)", () => {
  it("a tile of unknown kind/encoding is never drawn or requested, nor are its children", () => {
    // BFS order, roots first: [0 root grid kind 9 (unknown), 1 root grid,
    // 2 child of 0 (grid), 3 child of 1 (exact)]
    const t = {
      tileCount: 4,
      rootCount: 2,
      offset: Float64Array.from([0, 100, 200, 300]),
      length: Uint32Array.from([10, 10, 10, 10]),
      rawLength: Uint32Array.from([10, 10, 10, 10]),
      kind: Uint8Array.from([9, 0, 0, 1]),
      encoding: Uint8Array.from([1, 1, 1, 1]),
      level: new Uint16Array(4),
      firstChild: Uint32Array.from([2, 3, 0, 0]),
      childCount: Uint16Array.from([1, 1, 0, 0]),
      gridW: Uint16Array.from([128, 128, 128, 0]),
      gridH: Uint16Array.from([64, 64, 64, 0]),
      mzMin: Float64Array.from([MZ0, MZ0, MZ0, MZ0]),
      mzMax: Float64Array.from([MZ1, MZ1, MZ1, MZ1]),
      rtMin: Float64Array.from([RT0, RT0, RT0, RT0]),
      rtMax: Float64Array.from([RT1, RT1, RT1, RT1]),
      maxIntensity: new Float32Array(4).fill(1),
      nPoints: Uint32Array.from([1280000, 1280000, 11000, 11000]),
    } as unknown as TileIndex;
    for (const d of [3, 1, 0.2]) {
      const s = select({
        tidx: t,
        transform,
        target,
        vp: vpAt(d),
        viewW: W,
        viewH: H,
        detail: 5,
        maxHeight: 0.35,
        isResident: () => true,
        prevRefined: new Set(),
        budgets: DEFAULT,
      });
      const seen = new Set<number>([...s.used, ...s.want.map((w) => w.idx), ...s.draw.map((x) => x.idx)]);
      expect(seen.has(0)).toBe(false); // unknown root
      expect(seen.has(2)).toBe(false); // child of the unknown root
      expect(seen.has(1)).toBe(true); // known root
      expect(seen.has(3)).toBe(true); // its child
    }
    // an unknown encoding is treated the same way
    const t2 = { ...t, kind: Uint8Array.from([0, 0, 0, 1]), encoding: Uint8Array.from([7, 1, 1, 1]) };
    // now tile 0 has a known kind but an unknown encoding (7); its child is 2
    const s2 = select({
      tidx: t2 as unknown as TileIndex,
      transform,
      target,
      vp: vpAt(1),
      viewW: W,
      viewH: H,
      detail: 5,
      maxHeight: 0.35,
      isResident: () => true,
      prevRefined: new Set(),
      budgets: DEFAULT,
    });
    const seen2 = new Set<number>([...s2.used, ...s2.want.map((w) => w.idx), ...s2.draw.map((x) => x.idx)]);
    expect(seen2.has(0)).toBe(false); // root with unknown encoding
    expect(seen2.has(2)).toBe(false); // its child
    expect(seen2.has(1)).toBe(true);
    expect(seen2.has(3)).toBe(true);
  });
});
