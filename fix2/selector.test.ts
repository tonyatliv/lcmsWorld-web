import { describe, expect, it } from "vitest";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import type { WorldTransform } from "../src/coords.ts";
import type { TileIndex } from "../src/format/tidx.ts";
import {
  boxOutsideFrustum,
  BUDGET_FRACTION,
  frustumPlanes,
  select,
  tileBox,
  tileCost,
  type SelectBudgets,
  type Selection,
} from "../src/tiles/Selector.ts";

/**
 * Synthetic index shaped like a large real file (PLAN_FIX2 P1): 6 roots, each with 4
 * children, each of those with 4 strips (96 strips: full m/z width, thin in time), each
 * strip with 4x4 grid children, each of those with 4x4 exact leaves of 5000 points.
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
  const split = (d: Draft, nt: number, nm: number, kind: number): void => {
    for (let t = 0; t < nt; t++) {
      for (let m = 0; m < nm; m++) {
        d.kids.push({
          kind,
          mz0: d.mz0 + ((d.mz1 - d.mz0) * m) / nm,
          mz1: d.mz0 + ((d.mz1 - d.mz0) * (m + 1)) / nm,
          rt0: d.rt0 + ((d.rt1 - d.rt0) * t) / nt,
          rt1: d.rt0 + ((d.rt1 - d.rt0) * (t + 1)) / nt,
          kids: [],
        });
      }
    }
  };
  const roots: Draft[] = [];
  for (let r = 0; r < 6; r++) {
    const root: Draft = { kind: 0, mz0: MZ0, mz1: MZ1, rt0: RT0 + ((RT1 - RT0) * r) / 6, rt1: RT0 + ((RT1 - RT0) * (r + 1)) / 6, kids: [] };
    split(root, 4, 1, 0);
    for (const mid of root.kids) {
      split(mid, 4, 1, 0); // strips
      for (const strip of mid.kids) {
        split(strip, 4, 4, 0);
        for (const g of strip.kids) split(g, 4, 4, 1);
      }
    }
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
    nPoints: Uint32Array.from(order.map((d) => (d.kind === 1 ? 5000 : 1280000))),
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

describe("Selector (PLAN_FIX2 E1)", () => {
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

  it("the opening view of a strip-shaped file needs only a handful of tiles", () => {
    const s = run(vpAt(3), () => true, new Set());
    expect(s.draw.length).toBeLessThan(40);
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
      for (const d of [3, 1, 0.3, 0.05, 0.5, 3]) {
        const vp = vpAt(d);
        let settledAt = -1;
        let settledList = "";
        let after = { evictions: 0, wants: 0, changes: 0 };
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
    for (const d of [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3]) {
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
