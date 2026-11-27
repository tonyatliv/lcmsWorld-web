import { describe, expect, it } from "vitest";
import { barrelRoll, BARREL_ROLL_S, GAME, CourseBuilder, DensityMap, crossesRing, flightCeiling, levelTime, levelSpec, makeCourse, quietCandidate, ringHeight, segmentNeed, type CourseEnv, type Ring } from "../src/flight/game.ts";
import { rng } from "../src/flight/effects.ts";

const S = 0.0074;

/** rolling hills (taller towards +x) and a density that rises with x */
function env(seed: number, flat = false, amp = 0.12): CourseEnv {
  const h = (x: number, z: number): number => (flat ? 0 : Math.max(0, amp * (x / 1.78) * (Math.sin(x * 40) * Math.cos(z * 30) + 0.4)));
  return {
    x0: 0,
    x1: 16 / 9,
    z0: 0,
    z1: 1,
    S,
    maxH: 0.35,
    heightIn: (xa, xb, za, zb) => {
      let m = 0;
      for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) m = Math.max(m, h(xa + ((xb - xa) * i) / 4, za + ((zb - za) * j) / 4));
      return m;
    },
    density: (x) => x / (16 / 9),
    rand: rng(seed),
  };
}

describe("ring game: levels", () => {
  it("each level is at least as hard as the one before", () => {
    for (let n = 1; n < 12; n++) {
      const a = levelSpec(n);
      const b = levelSpec(n + 1);
      expect(b.rings).toBeGreaterThanOrEqual(a.rings);
      expect(b.radius).toBeLessThanOrEqual(a.radius);
      expect(b.altFrac).toBeLessThanOrEqual(a.altFrac);
      expect(b.density).toBeGreaterThanOrEqual(a.density);
      expect(b.turnMax).toBeGreaterThanOrEqual(a.turnMax);
      expect(b.lift).toBeGreaterThanOrEqual(a.lift);
      expect(b.slope).toBeGreaterThanOrEqual(a.slope);
      expect(b.radius).toBeGreaterThan(0.5); // always wider than half a wingspan
    }
  });
  it("level 1 is bright day and clear; rain and storms come later; the eight-level lap repeats", () => {
    for (let lv = 1; lv <= 3; lv++) expect(levelSpec(lv).weather).toBe("clear"); // dry, bright start
    expect(levelSpec(1).time).toBe("Day");
    expect(levelSpec(2).time).toBe("Sunset");
    expect(levelSpec(3).time).toBe("Night");
    expect(levelSpec(4).weather).toBe("rain");
    expect(levelSpec(6).weather).toBe("storm");
    for (let lv = 1; lv <= 24; lv++) {
      expect(["Day", "Sunset", "Night"]).toContain(levelSpec(lv).time);
      expect(["clear", "rain", "storm"]).toContain(levelSpec(lv).weather);
    }
    expect(levelSpec(9).time).toBe(levelSpec(1).time); // the lap wraps
    expect(levelSpec(9).weather).toBe(levelSpec(1).weather);
  });
});

describe("ring game: course", () => {
  for (const level of [1, 3, 6, 10]) {
    it(`level ${level}: rings inside the data, clear of the surface, straight lines between them clear`, () => {
      const e = env(level * 31);
      const spec = levelSpec(level);
      const c = makeCourse(spec, e);
      // never fewer rings than the level asks for (user)
      expect(c.rings.length).toBe(spec.rings);
      let prev: { x: number; y: number; z: number } = c.start;
      for (const r of c.rings) {
        expect(r.x).toBeGreaterThan(e.x0);
        expect(r.x).toBeLessThan(e.x1);
        expect(r.z).toBeGreaterThan(e.z0);
        expect(r.z).toBeLessThan(e.z1);
        expect(r.y).toBeGreaterThanOrEqual(ringHeight(e, spec, r.x, r.z) - 1e-9);
        expect(Math.hypot(r.nx, r.ny, r.nz)).toBeCloseTo(1, 9);
        expect(segmentNeed(e, prev, r)).toBeLessThanOrEqual(1e-9);
        prev = r;
      }
    });
  }
  it("rings stand upright, turns stay within the level's limit, and the path never crosses itself", () => {
    for (const level of [1, 4, 8, 12]) {
      for (let seed = 1; seed <= 5; seed++) {
        const spec = levelSpec(level);
        const c = makeCourse(spec, env(seed * 101 + level));
        const pts = [c.start, ...c.rings];
        for (const r of c.rings) expect(r.ny).toBe(0);
        let crossings = 0;
        for (let i = 0; i + 1 < pts.length; i++)
          for (let j = i + 2; j + 1 < pts.length; j++) {
            // a hop back to a re-used position (nowhere new to go) may cross; planned hops may not
            if (c.rings[i].why?.reused || c.rings[j].why?.reused) continue;
            const [a, b, p, q] = [pts[i], pts[i + 1], pts[j], pts[j + 1]];
            const o = (u: typeof a, v: typeof a, w: typeof a): number => (v.x - u.x) * (w.z - u.z) - (v.z - u.z) * (w.x - u.x);
            if (o(p, q, a) * o(p, q, b) < 0 && o(a, b, p) * o(a, b, q) < 0) crossings++;
          }
        expect(crossings).toBe(0);
        let sharp = 0;
        for (let i = 1; i + 1 < pts.length; i++) {
          if (c.rings[i - 1].why?.reused || c.rings[i].why?.reused) continue; // turns into or out of a re-used position
          const h0 = Math.atan2(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
          const h1 = Math.atan2(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
          let d = Math.abs(h1 - h0) % (2 * Math.PI);
          if (d > Math.PI) d = 2 * Math.PI - d;
          if (d > spec.turnMax + 1e-9) sharp++;
        }
        // only the boxed-in fallback (near the data's edge: aim for the middle) may turn harder
        expect(sharp).toBeLessThanOrEqual(2);
      }
    }
  });
  it("climbs between rings are limited on flat ground", () => {
    const spec = levelSpec(6);
    const c = makeCourse(spec, env(3, true));
    let prev = c.start;
    for (const r of c.rings) {
      const run = Math.hypot(r.x - prev.x, r.z - prev.z);
      expect(Math.abs(r.y - prev.y)).toBeLessThanOrEqual(spec.slope * run + 1e-9);
      prev = { ...r, yaw: 0 };
    }
  });
  it("courses get closer to tall peaks level by level (towers terrain)", () => {
    // scattered towers, 0.2 high, on flat ground
    const towers: [number, number][] = [];
    const rand = rng(99);
    for (let i = 0; i < 400; i++) towers.push([rand() * (16 / 9), rand()]);
    const e = (seed: number): CourseEnv => ({
      ...env(seed, true),
      heightIn: (xa, xb, za, zb) => {
        for (const [x, z] of towers) if (x >= xa - 0.004 && x <= xb + 0.004 && z >= za - 0.004 && z <= zb + 0.004) return 0.2;
        return 0;
      },
      // what the game's scan of the loaded surface reports
      peaksAround: (x, z, r) => towers.filter(([tx, tz]) => Math.hypot(tx - x, tz - z) <= r).map(([tx, tz]) => ({ x: tx, z: tz, h: 0.2 })),
    });
    const mean = (level: number): number => {
      let s = 0, n = 0;
      for (let seed = 1; seed <= 6; seed++)
        for (const r of makeCourse(levelSpec(level), e(seed * 7 + level)).rings) {
          if (r.why?.reused) continue; // a re-used position is not chosen for its peaks
          s += Math.min(r.near ?? 0, 8);
          n++;
        }
      return s / n;
    };
    const m1 = mean(1), m2 = mean(2), m5 = mean(5);
    // level 1 warms up; from level 2 rings pass close to peaks (on this terrain that is
    // already near the cap); later levels get harder by turns, ring size and height
    expect(m2).toBeGreaterThanOrEqual(m1 - 0.25); // (both sit at or near the cap of 8 on this terrain)
    expect(m5).toBeGreaterThan(m2 * 0.75);
    expect(m5).toBeGreaterThan(5); // most rings have a tall peak close beside them
    expect(m2).toBeGreaterThan(3); // already at level 2, gently
  });
  it("a course with nowhere new to go re-uses the first ring's position instead of ending short", () => {
    for (const level of [1, 5, 10]) {
      const spec = levelSpec(level);
      // a data area only a few hops across: the course is soon boxed in
      const e = { ...env(level), x1: 0.12, z1: 0.08 };
      const c = makeCourse(spec, e);
      expect(c.rings.length).toBe(spec.rings);
      let prev: { x: number; y: number; z: number } = c.start;
      for (const r of c.rings) {
        expect(Number.isFinite(r.x + r.y + r.z)).toBe(true);
        expect(Math.hypot(r.nx, r.ny, r.nz)).toBeCloseTo(1, 9);
        expect(segmentNeed(e, prev, r)).toBeLessThanOrEqual(1e-9);
        prev = r;
      }
      // some ring stands where the first one is (re-used)
      const r0 = c.rings[0];
      expect(c.rings.slice(1).some((r) => r.x === r0.x && r.z === r0.z)).toBe(true);
    }
  });
  it("a hop shorter than the clearance from earlier rings does not trap the course going back and forth", () => {
    // towers on flat ground with the game's peak scan: hops to peaks can be very short
    const rand = rng(99);
    const towers: [number, number][] = [];
    for (let i = 0; i < 1500; i++) towers.push([rand() * (16 / 9), rand()]);
    let rings = 0;
    let reused = 0;
    let turnBacks = 0;
    for (const level of [3, 5, 8, 10])
      for (let seed = 1; seed <= 6; seed++) {
        const e: CourseEnv = {
          ...env(seed * 7 + level, true),
          heightIn: (xa, xb, za, zb) => (towers.some(([x, z]) => x >= xa && x <= xb && z >= za && z <= zb) ? 0.1 : 0),
          peaksAround: (x, z, r) => towers.filter(([tx, tz]) => Math.hypot(tx - x, tz - z) <= r).map(([tx, tz]) => ({ x: tx, z: tz, h: 0.1 })),
        };
        const c = makeCourse(levelSpec(level), e);
        const pts = [c.start, ...c.rings];
        for (const r of c.rings) {
          rings++;
          if (r.why?.reused) reused++;
        }
        for (let i = 3; i < pts.length; i++) if (Math.hypot(pts[i].x - pts[i - 2].x, pts[i].z - pts[i - 2].z) < 2 * c.rings[0].r) turnBacks++;
      }
    expect(turnBacks).toBeLessThan(rings * 0.01);
    expect(reused).toBeLessThan(rings * 0.02);
  });
  it("the escape ring is not ruled out by the ring it starts from", () => {
    const spec = levelSpec(8);
    const e = env(1, true);
    const prev = { x: 0.9, y: 0.02, z: 0.5 };
    const hop = spec.hopMin * 1.2 * S;
    // the course so far ends at prev itself, as it always does
    const pts = [{ x: prev.x - 0.2, z: prev.z }, { x: prev.x - 0.1, z: prev.z }, { x: prev.x, z: prev.z }];
    expect(quietCandidate(spec, prev, pts, e, 20, prev.x + hop, prev.z)).not.toBeNull();
    // but a spot beside another ring still is
    expect(quietCandidate(spec, prev, [...pts.slice(0, 2), { x: prev.x + hop, z: prev.z }, pts[2]], e, 20, prev.x + hop, prev.z)).toBeNull();
  });
  it("only a boxed-in course after level 3 may have a blocked line, and then both its ends are clear", () => {
    let blocked = 0;
    for (const level of [1, 2, 3, 4, 6, 8, 10, 12])
      for (let seed = 1; seed <= 12; seed++) {
        const x1 = 0.3;
        const z1 = 0.21;
        const rand = rng(seed * 7 + level);
        const towers: [number, number][] = [];
        for (let i = 0; i < 80; i++) towers.push([rand() * x1, rand() * z1]);
        const e: CourseEnv = {
          ...env(seed * 31 + level, true),
          x1,
          z1,
          heightIn: (xa, xb, za, zb) => (towers.some(([x, z]) => x >= xa && x <= xb && z >= za && z <= zb) ? 0.3 : 0),
        };
        const c = makeCourse(levelSpec(level), e);
        let prev: { x: number; y: number; z: number } = c.start;
        for (const r of c.rings) {
          if (r.why?.relaxed === "blocked") {
            blocked++;
            expect(level).toBeGreaterThan(3);
            const len = Math.hypot(r.x - prev.x, r.z - prev.z) / S;
            const p = prev;
            const on = (d: number) => ({ x: p.x + ((r.x - p.x) * d) / len, y: p.y + ((r.y - p.y) * d) / len, z: p.z + ((r.z - p.z) * d) / len });
            expect(segmentNeed(e, prev, on(5))).toBeLessThanOrEqual(1e-9);
            expect(segmentNeed(e, on(len - 3), r)).toBeLessThanOrEqual(1e-9);
          } else if (!r.why?.reused) expect(segmentNeed(e, prev, r)).toBeLessThanOrEqual(1e-9);
          prev = r;
        }
      }
    expect(blocked).toBeGreaterThan(0); // the case this is about did come up
  });
  it("early levels are high and steady; later ones lower, with bigger height changes from ring to ring", () => {
    const measure = (level: number): { y: number; step: number } => {
      let y = 0, step = 0, n = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const c = makeCourse(levelSpec(level), env(seed * 13 + level, true));
        let prev: { y: number } | null = null;
        for (const r of c.rings) {
          if (r.why?.reused) continue;
          y += r.y / S;
          if (prev) step += Math.abs(r.y - prev.y) / S;
          prev = r;
          n++;
        }
      }
      return { y: y / n, step: step / n };
    };
    const [m1, m2, m4, m6, m10] = [1, 2, 4, 6, 10].map(measure);
    expect(m2.y).toBeLessThan(m1.y);
    expect(m4.y).toBeLessThan(m2.y);
    expect(m6.y).toBeLessThan(m4.y);
    expect(m10.y).toBeLessThanOrEqual(m6.y + 0.5);
    expect(m2.y).toBeGreaterThan(0.8 * m1.y); // the drop is gradual: level 2 is still high
    expect(m6.step).toBeGreaterThan(1.3 * m1.step);
    expect(m10.step).toBeGreaterThan(m6.step);
  });
  it("no ring is above the flight ceiling, or a long climb from the last, at any level - even boxed in among tall towers", () => {
    let reused = 0;
    let count = 0;
    for (const x1 of [0.15, 0.3, 16 / 9])
      for (let level = 1; level <= 12; level++)
        for (let seed = 1; seed <= 4; seed++) {
          // tall thin towers; small areas are soon boxed in, so positions are re-used
          const rand = rng(seed * 7 + level);
          const z1 = Math.min(1, x1 * 0.7);
          const towers: [number, number][] = [];
          for (let i = 0; i < Math.min(600, 1200 * x1 * z1 + 6); i++) towers.push([rand() * x1, rand() * z1]);
          const e: CourseEnv = {
            ...env(seed * 31 + level, true),
            x1,
            z1,
            heightIn: (xa, xb, za, zb) => (towers.some(([x, z]) => x >= xa && x <= xb && z >= za && z <= zb) ? 0.3 : 0),
          };
          const spec = levelSpec(level);
          const c = makeCourse(spec, e);
          expect(c.rings.length).toBe(spec.rings);
          let prev: { y: number } = c.start;
          for (const r of c.rings) {
            count++;
            if (r.why?.reused) reused++;
            expect(r.y + r.r).toBeLessThan(flightCeiling(e.maxH, S));
            expect(Math.abs(r.y - prev.y) / S).toBeLessThanOrEqual(2.5 * spec.maxStep + 1e-6);
            prev = r;
          }
        }
    expect(reused).toBeGreaterThan(count * 0.02); // the case this is about did come up
  });
  it("built one ring at a time, a course is the same as built all at once", () => {
    const spec = levelSpec(5);
    const whole = makeCourse(spec, env(11));
    const b = new CourseBuilder(spec, env(11));
    const e = env(11); // a fresh env per call, as the game does (the builder keeps its own random stream)
    while (b.next(e));
    expect(b.rings).toEqual(whole.rings);
    expect(b.done).toBe(true);
  });
  it("early levels change height gently from ring to ring", () => {
    for (const level of [1, 2, 3]) {
      const spec = levelSpec(level);
      let hops = 0;
      let big = 0;
      for (let seed = 1; seed <= 6; seed++) {
        const c = makeCourse(spec, env(seed * 13 + level, false, 0.03)); // gentle rolling hills
        let prev: { y: number } = c.start;
        for (const r of c.rings) {
          hops++;
          if (Math.abs(r.y - prev.y) > spec.maxStep * S + 1e-9) big++;
          prev = r;
        }
      }
      // only where the hills force it (the generator avoids those hops when it can)
      expect(big / hops).toBeLessThan(0.1);
    }
    expect(levelSpec(1).maxStep).toBeLessThan(levelSpec(6).maxStep);
  });
  it("never asks for a long climb: no ring more than 2.5 steps above or below the last, even in steep hills", () => {
    for (const level of [1, 4, 8, 12]) {
      const spec = levelSpec(level);
      expect(spec.maxStep).toBeLessThanOrEqual(8);
      for (let seed = 1; seed <= 5; seed++) {
        const c = makeCourse(spec, env(seed * 17 + level)); // the steep hills
        let prev: { y: number } = c.start;
        for (const r of c.rings) {
          expect(Math.abs(r.y - prev.y) / S).toBeLessThanOrEqual(2.5 * spec.maxStep + 1e-9);
          prev = r;
        }
      }
    }
  });
  it("keeps rings and the line between them out of cloud until the later levels", () => {
    // a big, low cloud bank in the middle of the data
    const cloudy = (seed: number): CourseEnv => ({
      ...env(seed, true),
      inCloud: (x, y, z, margin) => Math.hypot(x - 0.89, y - 0.03, z - 0.5) < 0.12 + margin,
    });
    for (const level of [2, 5]) {
      const spec = levelSpec(level);
      expect(spec.cloudsOk).toBe(false);
      for (let seed = 1; seed <= 5; seed++) {
        const e = cloudy(seed);
        const c = makeCourse(spec, e);
        let inCloud = 0;
        for (const r of c.rings) if (e.inCloud!(r.x, r.y, r.z, 0)) inCloud++;
        expect(inCloud).toBe(0);
      }
    }
    expect(levelSpec(8).cloudsOk).toBe(true);
  });
  it("placed in steps (spread over frames) a ring is the same as placed at once, and the steps are small", () => {
    const towers: [number, number][] = [];
    const rand = rng(5);
    for (let i = 0; i < 300; i++) towers.push([rand() * (16 / 9), rand()]);
    const e = (seed: number): CourseEnv => ({
      ...env(seed, true),
      // the game's per-cell query: the tallest tower in a rectangle
      peakIn: (xa, xb, za, zb) => {
        for (const [x, z] of towers) if (x >= xa && x <= xb && z >= za && z <= zb) return { x, z, h: 0.2 };
        return null;
      },
    });
    const spec = levelSpec(4);
    const a = new CourseBuilder(spec, e(21));
    const b = new CourseBuilder(spec, e(21));
    let pauses = 0;
    for (let i = 0; i < 4; i++) {
      const whole = a.next(e(1));
      const it = b.steps(e(1));
      let r = it.next();
      while (!r.done) {
        pauses++;
        r = it.next();
      }
      expect(r.value).toEqual(whole);
    }
    expect(pauses).toBeGreaterThan(4 * 10); // the scan alone pauses dozens of times per ring
  });
  it("is the same course for the same seed (a retry)", () => {
    const a = makeCourse(levelSpec(4), env(7));
    const b = makeCourse(levelSpec(4), env(7));
    expect(b).toEqual(a);
  });
  it("later levels fly lower and in denser places", () => {
    const avg = (level: number, f: (r: Ring) => number): number => {
      let s = 0;
      let n = 0;
      for (let seed = 1; seed <= 6; seed++) {
        for (const r of makeCourse(levelSpec(level), env(seed, true)).rings) {
          s += f(r);
          n++;
        }
      }
      return s / n;
    };
    expect(avg(6, (r) => r.y)).toBeLessThan(avg(1, (r) => r.y));
    expect(avg(6, (r) => r.x)).toBeGreaterThan(avg(1, (r) => r.x)); // density rises with x
  });
});

describe("ring game: the quiet escape ring", () => {
  /** flat region; tall ground where `tall(xa, xb, za, zb)` is true (amp high) */
  function wallEnv(amp: number, tall: (xa: number, xb: number, za: number, zb: number) => boolean): CourseEnv {
    return {
      x0: 0,
      x1: 16 / 9,
      z0: 0,
      z1: 1,
      S,
      maxH: Math.max(0.35, amp),
      heightIn: (xa, xb, za, zb) => (amp > 0 && tall(xa, xb, za, zb) ? amp : 0),
      density: () => 0.6,
      rand: () => 0.5,
    };
  }
  const spec = levelSpec(3);
  it("accepts a reachable open spot, hop within one to two and a half hops", () => {
    const env = wallEnv(0, () => false);
    const c = quietCandidate(spec, { x: 0.2, y: 0.05, z: 0.5 }, [], env, 8, 0.35, 0.5);
    expect(c).not.toBeNull();
    expect(c!.hop).toBeGreaterThanOrEqual(spec.hopMin);
    expect(c!.hop).toBeLessThanOrEqual(spec.hopMax + 12);
    expect(c!.step).toBeLessThanOrEqual(8);
    expect(c!.quiet).toBe(0); // open ground beside it
  });
  it("rejects spots too near, too far or outside the data", () => {
    const env = wallEnv(0, () => false);
    const prev = { x: 0.2, y: 0.05, z: 0.5 };
    expect(quietCandidate(spec, prev, [], env, 8, 0.21, 0.5)).toBeNull(); // one step away
    expect(quietCandidate(spec, prev, [], env, 8, 1.6, 0.5)).toBeNull(); // too far
    expect(quietCandidate(spec, prev, [], env, 8, 0.01, 0.5)).toBeNull(); // outside the margin
  });
  it("rejects a step over a wall taller than the level allows", () => {
    const env = wallEnv(0.5, (xa) => xa < 0.8); // tall left of x=0.8
    const prev = { x: 0.85, y: 0.03, z: 0.5 }; // low side, right at the wall
    expect(quietCandidate(spec, prev, [], env, 2, 0.75, 0.5)).toBeNull(); // would climb ~66 spans
  });
  it("rejects a hop that crosses or brushes the course already flown", () => {
    const env = wallEnv(0, () => false);
    const pts = [
      { x: 0.5, z: 0.9 },
      { x: 0.5, z: 0.1 },
    ];
    expect(quietCandidate(spec, { x: 0.2, y: 0.05, z: 0.5 }, pts, env, 8, 0.5, 0.5)).toBeNull();
  });
  it("spots beside tall ground report a positive quiet penalty", () => {
    const disk = (xa: number, xb: number, za: number, zb: number): boolean => {
      const nx = Math.max(xa, Math.min(0.42, xb));
      const nz = Math.max(za, Math.min(0.5, zb));
      return Math.hypot(nx - 0.42, nz - 0.5) < 0.03;
    };
    const env = wallEnv(0.3, disk);
    const near = quietCandidate(spec, { x: 0.2, y: 0.05, z: 0.5 }, [], env, 40, 0.35, 0.5);
    expect(near).not.toBeNull();
    expect(near!.quiet).toBeGreaterThan(1); // a 0.3-high peak just outside the ring
    const far = quietCandidate(spec, { x: 0.2, y: 0.05, z: 0.85 }, [], env, 40, 0.32, 0.9);
    expect(far).not.toBeNull();
    expect(far!.quiet).toBe(0);
  });
});

describe("ring game: passing a ring", () => {
  const ring: Ring = { x: 0, y: 1, z: 0, nx: 0, ny: 0, nz: 1, r: 0.1 };
  it("through the middle, either way, counts", () => {
    expect(crossesRing(ring, [0, 1, -0.01], [0, 1, 0.01])).toBe(true);
    expect(crossesRing(ring, [0.05, 1.05, 0.01], [0.05, 1.05, -0.01])).toBe(true);
  });
  it("with a margin, a wingtip through the edge or a clip on the rim from outside counts", () => {
    // through the plane just outside the radius
    expect(crossesRing(ring, [0.12, 1, -0.01], [0.12, 1, 0.01])).toBe(false);
    expect(crossesRing(ring, [0.12, 1, -0.01], [0.12, 1, 0.01], 0.03)).toBe(true);
    // flying alongside, not crossing the plane, brushing the rim
    expect(crossesRing(ring, [0, 1.11, 0.01], [0, 1.11, 0.05], 0.03)).toBe(true);
    // well clear of it
    expect(crossesRing(ring, [0.3, 1, -0.01], [0.3, 1, 0.01], 0.03)).toBe(false);
    expect(crossesRing(ring, [0, 1, 0.2], [0, 1, 0.3], 0.03)).toBe(false);
  });
  it("outside the ring, or not crossing its plane, does not", () => {
    expect(crossesRing(ring, [0.2, 1, -0.01], [0.2, 1, 0.01])).toBe(false);
    expect(crossesRing(ring, [0, 1, 0.01], [0, 1, 0.05])).toBe(false);
    expect(crossesRing(ring, [-1, 1, 0], [1, 1, 0])).toBe(false); // in its plane
  });
});

describe("ring game: density map", () => {
  it("ranks the busy corner high and the empty corner low", () => {
    // many tall points at low m/z / low RT, a few short ones opposite
    const pts: [number, number, number][] = [];
    for (let i = 0; i < 400; i++) pts.push([5 + (i % 20) * 2, 5 + Math.floor(i / 20) * 2, 0.9]);
    for (let i = 0; i < 10; i++) pts.push([80 + i, 80, 0.1]);
    const d = new DensityMap(pts, { mz0: 0, mz1: 100, rt0: 0, rt1: 100 }, 20, 20);
    expect(d.at(20, 20)).toBeGreaterThan(0.8);
    expect(d.at(80, 80)).toBeLessThan(d.at(20, 20));
    expect(d.at(95, 5)).toBeLessThan(0.6);
  });
});

describe("ring game: time limits", () => {
  it("100 s up to level 10, then 5 s less per level, never under 50", () => {
    expect([1, 10, 11, 14, 20, 30].map(levelTime)).toEqual([100, 100, 95, 80, 50, 50]);
  });
});

describe("ring game: the barrel roll after a level", () => {
  it("is one whole turn, eased at both ends, nothing before or after, and over before the next level", () => {
    expect(barrelRoll(0)).toBe(0);
    expect(barrelRoll(-1)).toBe(0);
    expect(barrelRoll(BARREL_ROLL_S)).toBe(0);
    expect(barrelRoll(Infinity)).toBe(0);
    expect(barrelRoll(BARREL_ROLL_S / 2)).toBeCloseTo(Math.PI, 9);
    let prev = 0;
    for (let t = 0.01; t < BARREL_ROLL_S; t += 0.01) {
      const a = barrelRoll(t);
      expect(a).toBeGreaterThan(prev);
      prev = a;
    }
    expect(prev).toBeGreaterThan(2 * Math.PI - 0.01); // ends where it began: no jump
    expect(barrelRoll(0.01)).toBeLessThan(0.01);
    expect(BARREL_ROLL_S).toBeLessThan(GAME.between);
  });
});
