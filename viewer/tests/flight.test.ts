import { describe, expect, it } from "vitest";
import {
  DEG,
  NO_CONTROLS,
  PLANE,
  PROBES,
  angleDiff,
  chasePose,
  isGentleContact,
  keepInside,
  newBody,
  rotateModel,
  stepBody,
  STICK_CENTRE_S,
  STICK_PX,
  centreStick,
  pushStick,
} from "../src/flight/physics.ts";
import { FLOATS, MeshBuilder, heliMeshes, planeMeshes } from "../src/flight/meshes.ts";
import { ENVS, mixEnv } from "../src/flight/env.ts";
import { Particles, cloudFog, makeClouds, puffWorld, writeClouds } from "../src/flight/effects.ts";
import { SPRITE_FLOATS, SpriteBatch } from "../src/flight/sprites.ts";
import { maxInRect, withTileLookup } from "../src/flight/collide.ts";
import { heightAt, type SurfaceCtx } from "../src/pick/surface.ts";

const S = 0.02;

function run(b: ReturnType<typeof newBody>, c: typeof NO_CONTROLS, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 60) stepBody(b, c, 1 / 60, S);
}

describe("flight: orientation", () => {
  it("nose points along +z at yaw 0 and +x at yaw 90 degrees", () => {
    const b = newBody("plane", 0, 0, 0, 0, S);
    expect(rotateModel(b, 0, 0, 1).map((v) => +v.toFixed(9))).toEqual([0, 0, 1]);
    b.yaw = Math.PI / 2;
    const n = rotateModel(b, 0, 0, 1);
    expect(n[0]).toBeCloseTo(1);
    expect(n[2]).toBeCloseTo(0);
  });
  it("positive pitch raises the nose, positive roll lowers the right wing (-x)", () => {
    const b = newBody("plane", 0, 0, 0, 0, S);
    b.pitch = 20 * DEG;
    expect(rotateModel(b, 0, 0, 1)[1]).toBeGreaterThan(0);
    b.pitch = 0;
    b.roll = 20 * DEG;
    expect(rotateModel(b, -1, 0, 0)[1]).toBeLessThan(0);
    expect(rotateModel(b, 1, 0, 0)[1]).toBeGreaterThan(0);
  });
});

describe("flight: plane", () => {
  it("holds its height in level cruise", () => {
    const b = newBody("plane", 0, 1, 0, 0, S);
    run(b, NO_CONTROLS, 3);
    expect(Math.abs(b.y - 1)).toBeLessThan(1e-9);
    expect(b.z).toBeGreaterThan(0); // flew forward
    expect(b.speed / S).toBeCloseTo(PLANE.cruise, 0);
  });
  it("climbs with ArrowUp and turns right (towards -x at yaw 0) with ArrowRight", () => {
    const b = newBody("plane", 0, 1, 0, 0, S);
    run(b, { ...NO_CONTROLS, up: 1 }, 0.5);
    expect(b.y).toBeGreaterThan(1);
    const c = newBody("plane", 0, 1, 0, 0, S);
    run(c, { ...NO_CONTROLS, turn: 1 }, 1);
    expect(c.roll).toBeGreaterThan(0);
    expect(c.yaw).toBeLessThan(0);
    expect(c.x).toBeLessThan(0); // the right-hand side at yaw 0 is -x
  });
  it("stalls at zero throttle in a climb: the nose drops", () => {
    const b = newBody("plane", 0, 1, 0, 0, S);
    b.throttle = 0;
    b.speed = 1 * S;
    b.pitch = 20 * DEG;
    run(b, NO_CONTROLS, 1.5);
    expect(b.pitch).toBeLessThan(0);
  });
  it("taxis to a stop on the ground with the throttle closed", () => {
    const b = newBody("plane", 0, 0, 0, 0, S);
    b.grounded = true;
    b.throttle = 0;
    b.speed = 3 * S;
    run(b, { ...NO_CONTROLS, up: 1 }, 4);
    expect(b.speed).toBe(0);
    expect(b.pitch).toBe(0); // no rotation below take-off speed
    expect(b.y).toBe(0);
  });
});

describe("flight: helicopter", () => {
  it("hovers without input and climbs with ArrowUp", () => {
    const b = newBody("heli", 0, 1, 0, 0, S);
    run(b, NO_CONTROLS, 2);
    expect(b.y).toBeCloseTo(1, 9);
    expect(Math.hypot(b.x, b.z)).toBeLessThan(1e-12);
    run(b, { ...NO_CONTROLS, up: 1 }, 1);
    expect(b.y).toBeGreaterThan(1);
  });
  it("moves forward with W and tilts its nose down", () => {
    const b = newBody("heli", 0, 1, 0, 0, S);
    run(b, { ...NO_CONTROLS, throttle: 1 }, 2);
    expect(b.z).toBeGreaterThan(0);
    expect(b.pitch).toBeLessThan(0);
  });
});

describe("flight: contacts and bounds", () => {
  it("a level, slow touch-down on the gear is a landing; a body hit or a dive is a crash", () => {
    const b = newBody("plane", 0, 0, 0, 0, S);
    b.vy = -1 * S;
    expect(isGentleContact(b, true, S)).toBe(true);
    expect(isGentleContact(b, false, S)).toBe(false);
    b.vy = -5 * S;
    expect(isGentleContact(b, true, S)).toBe(false);
    b.vy = 0;
    b.roll = 40 * DEG;
    expect(isGentleContact(b, true, S)).toBe(false);
  });
  it("both craft have gear and body probes", () => {
    for (const c of ["plane", "heli"] as const) {
      expect(PROBES[c].some((p) => p.gear)).toBe(true);
      expect(PROBES[c].some((p) => !p.gear)).toBe(true);
    }
  });
  it("a plane at the edge turns back inside; a helicopter stops", () => {
    const p = newBody("plane", 1.2, 1, 0.5, Math.PI / 2, S); // flying +x, past x1 = 1
    expect(keepInside(p, 0, 1, 0, 1)).toBe(true);
    expect(p.x).toBe(1);
    expect(Math.sin(p.yaw)).toBeLessThan(0); // now heading -x
    const h = newBody("heli", 0.5, 1, -0.1, 0, S);
    h.vz = -1;
    expect(keepInside(h, 0, 1, 0, 1)).toBe(true);
    expect(h.z).toBe(0);
    expect(h.vz === 0).toBe(true);
    expect(keepInside(h, 0, 1, 0, 1)).toBe(false);
  });
  it("angleDiff takes the short way round", () => {
    expect(angleDiff(0.1, 2 * Math.PI - 0.1)).toBeCloseTo(-0.2);
    expect(angleDiff(-3, 3)).toBeCloseTo(6 - 2 * Math.PI);
  });
});

describe("flight: chase camera as an orbit pose", () => {
  for (const [y, elev] of [[0, 12], [0.3, 12], [1, 6], [0.05, 45]] as const) {
    it(`puts the aircraft on the sight line, 'back' from the eye (y=${y}, elev=${elev})`, () => {
      const back = 0.07;
      const yaw = 0.7;
      const p = chasePose(0.4, y, 0.6, yaw, elev * DEG, back);
      // the orbit eye: target + (sin az cos el, sin el, cos az cos el) * dist
      const ce = Math.cos(p.el);
      const eye = [p.tx + Math.sin(p.az) * ce * p.dist, Math.sin(p.el) * p.dist, p.tz + Math.cos(p.az) * ce * p.dist];
      const d = [0.4 - eye[0], y - eye[1], 0.6 - eye[2]];
      expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(back, 9);
      // the aircraft lies on the line from the eye to the target
      const toT = [p.tx - eye[0], -eye[1], p.tz - eye[2]];
      const cross = [d[1] * toT[2] - d[2] * toT[1], d[2] * toT[0] - d[0] * toT[2], d[0] * toT[1] - d[1] * toT[0]];
      expect(Math.hypot(cross[0], cross[1], cross[2])).toBeLessThan(1e-9);
      // the camera looks the way the aircraft flies
      expect(-Math.sin(p.az)).toBeCloseTo(Math.sin(yaw));
      // the near plane (distance / 100) stays well in front of the aircraft
      expect(p.dist / 100).toBeLessThan(back / 2);
    });
  }
});

describe("flight: meshes", () => {
  it("are whole triangles with finite positions, unit normals and a shine in 0..1", () => {
    for (const m of [planeMeshes(), heliMeshes()]) {
      for (const data of [m.body, m.spinner, m.tail ?? new Float32Array(0)]) {
        expect(data.length % (3 * FLOATS)).toBe(0);
        // collect the bad vertices, then assert once (an expect per value is slow)
        const bad: number[] = [];
        for (let i = 0; i < data.length; i += FLOATS) {
          let ok = true;
          for (let k = 0; k < FLOATS; k++) ok &&= Number.isFinite(data[i + k]);
          ok &&= Math.abs(Math.hypot(data[i + 3], data[i + 4], data[i + 5]) - 1) < 1e-4;
          ok &&= data[i + 9] >= 0 && data[i + 9] <= 1;
          if (!ok) bad.push(i / FLOATS);
        }
        expect(bad).toEqual([]);
      }
    }
    const b = new MeshBuilder();
    b.box(0, 0, 0, 1, 1, 1, [[1, 1, 1], 0]);
    expect(b.build().length).toBe(12 * 3 * FLOATS);
  });
  it("the plane spans its unit wing and the helicopter its rotor", () => {
    const span = (d: Float32Array): number => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < d.length; i += FLOATS) {
        lo = Math.min(lo, d[i]);
        hi = Math.max(hi, d[i]);
      }
      return hi - lo;
    };
    expect(span(planeMeshes().body)).toBeCloseTo(1.02, 1);
    expect(span(heliMeshes().spinner)).toBeCloseTo(1.0, 1);
  });
});

describe("flight: time of day", () => {
  it("blends presets end to end with a unit sun direction", () => {
    for (let i = 0; i < ENVS.length; i++) {
      const a = ENVS[i];
      const b = ENVS[(i + 1) % ENVS.length];
      expect(mixEnv(a, b, 0).skyTop).toEqual(a.skyTop);
      const end = mixEnv(a, b, 1);
      for (let k = 0; k < 3; k++) expect(end.skyTop[k]).toBeCloseTo(b.skyTop[k], 9);
      const mid = mixEnv(a, b, 0.5);
      expect(Math.hypot(...mid.sunDir)).toBeCloseTo(1, 9);
    }
    expect(ENVS.map((e) => e.name)).toEqual(["Day", "Sunset", "Night"]);
  });
  it("the sunset preset has the sun low and the light effects on", () => {
    const sunset = ENVS.find((e) => e.name === "Sunset")!;
    expect(sunset.sunDir[1]).toBeLessThan(0.2); // low over the horizon
    expect(sunset.godRays).toBeGreaterThan(0.5);
    expect(sunset.glare).toBeGreaterThan(0.2);
    expect(sunset.cloudGlow).toBeGreaterThan(0.8);
    const night = ENVS.find((e) => e.name === "Night")!;
    expect(night.godRays).toBe(0);
    const mid = mixEnv(sunset, night, 0.5);
    expect(mid.godRays).toBeCloseTo(sunset.godRays / 2, 9);
    expect(mid.cloudGlow).toBeGreaterThan(0);
  });
});

describe("flight: clouds and particles", () => {
  it("clouds are deterministic for a file and sit over the data, above the peaks", () => {
    const a = makeClouds(100, 500, 0, 1200, 42);
    expect(makeClouds(100, 500, 0, 1200, 42)).toEqual(a);
    expect(a.length).toBeGreaterThan(50);
    for (const p of a) {
      expect(p.mz).toBeGreaterThanOrEqual(100);
      expect(p.mz).toBeLessThanOrEqual(500);
      expect(p.hf).toBeGreaterThanOrEqual(0.15);
      expect(p.hf).toBeLessThanOrEqual(1);
    }
    const [x, y, z] = puffWorld(a[0], 2, 3, 0.35);
    expect(cloudFog(a, x, y, z, 2, 3, 0.35)).toBeGreaterThan(0.9); // at a puff centre: fogged
    expect(cloudFog(a, x, y + 10, z, 2, 3, 0.35)).toBe(0); // far above: clear
  });
  it("clouds towards the sun get an additive glow puff, ones away do not", () => {
    const puffs = [
      { mz: 0, rt: 5, dx: 0, dz: 0, hf: 0.5, r: 0.1, seed: 1, bright: 1 }, // straight into the sun
      { mz: 0, rt: -5, dx: 0, dz: 0, hf: 0.5, r: 0.1, seed: 2, bright: 1 }, // behind the camera
    ];
    const clouds = new SpriteBatch(8);
    const glow = new SpriteBatch(8);
    const sun = { glow, eye: [0, 1, 0] as [number, number, number], sunDir: [0, 0, 1] as [number, number, number], discCol: [1, 0.5, 0.2] as [number, number, number], strength: 1.3 };
    writeClouds(puffs, clouds, 1, 1, 10, 0, 0, [1, 1, 1], sun);
    expect(clouds.n).toBe(2);
    expect(glow.n).toBe(1);
    expect(glow.data[10]).toBe(2); // KIND_GLOW
    const off = new SpriteBatch(8);
    writeClouds(puffs, clouds, 1, 1, 10, 0, 0, [1, 1, 1], { ...sun, glow: off, strength: 0 });
    expect(off.n).toBe(0);
  });
  it("particles move, age and are removed at the end of their life", () => {
    const ps = new Particles();
    ps.emit({ x: 0, y: 1, z: 0, vx: 1, vy: 0, vz: 0, life: 0.5, s0: 1, s1: 2, c0: [1, 1, 1], c1: [0, 0, 0], a: 1, glow: false, drag: 0, lift: 0 });
    ps.update(0.25);
    expect(ps.list[0].x).toBeCloseTo(0.25);
    const alpha = new SpriteBatch(4);
    const glow = new SpriteBatch(4);
    ps.write(alpha, glow, 0, 0);
    expect(alpha.n).toBe(1);
    expect(glow.n).toBe(0);
    ps.update(0.3);
    expect(ps.list.length).toBe(0);
  });
  it("sprite batches grow and sort back to front", () => {
    const b = new SpriteBatch(1);
    for (const z of [1, 5, 3]) b.push(0, 0, z, 1, [1, 1, 1], 1, 0, 0, 0);
    expect(b.n).toBe(3);
    b.sortFrom(0, 0, 0);
    const zs = [0, 1, 2].map((i) => b.data[i * SPRITE_FLOATS + 2]);
    expect(zs).toEqual([5, 3, 1]);
  });
});

describe("flight: helicopter descent", () => {
  it("holding ArrowDown descends no faster than a gentle touch-down allows", () => {
    const b = newBody("heli", 0, 1, 0, 0, S);
    run(b, { ...NO_CONTROLS, up: -1 }, 5);
    expect(b.vy).toBeLessThan(0);
    expect(isGentleContact(b, true, S)).toBe(true);
  });
});

describe("flight: collisions with thin peaks", () => {
  // one exact tile, one scan, three isolated centroid points; the middle one is tall
  const ctx = {
    tidx: {
      mzMin: [100], mzMax: [200], rtMin: [0], rtMax: [100], level: [0], kind: [1], gridW: [0], gridH: [0],
    },
    scans: { rt: [0], rtEnd: [100] },
    meta: { intensity_max: 1000 },
    cache: {
      has: () => true,
      get: () => ({
        kind: "exact",
        cpu: {
          scanIds: [0], scanOff: [0], scanCount: [3],
          mz: new Float64Array([120, 150, 180]), inten: new Float32Array([1, 1000, 1]),
          hasGhosts: false,
        },
      }),
    },
    transform: { kx: 1, kz: 1, sx: 1, sz: 1 },
    target: { mz: 150, rt: 50 },
    ui: { gain: 1, clampN: 1, mode: 0, sy: 0 },
    stickHalfMz: 0.001,
    zeroGap: 0.5,
    drawList: [0],
  } as unknown as SurfaceCtx;

  it("point samples either side of a narrow peak miss it; the swept rectangle finds it", () => {
    const a = heightAt(ctx, 149.9, 50)?.y ?? 0;
    const b = heightAt(ctx, 150.1, 50)?.y ?? 0;
    expect(Math.max(a, b)).toBeLessThan(0.01);
    const hit = maxInRect(ctx, 149.9, 150.1, 40, 60)!;
    expect(hit.mz).toBe(150);
    expect(hit.raw).toBe(1000);
    expect(hit.y).toBeGreaterThan(0.3); // full height (HEIGHT 0.35, linear, at intensity_max)
  });
  it("a rectangle clear of the tall peak reports only the low points", () => {
    const hit = maxInRect(ctx, 115, 140, 40, 60)!;
    expect(hit.raw).toBe(1);
    expect(maxInRect(ctx, 130, 140, 40, 60)?.y ?? 0).toBeLessThan(0.01);
  });
  it("a peak just outside the rectangle by less than the drawn minimum width still counts", () => {
    expect(maxInRect(ctx, 150.0005, 151, 40, 60)!.raw).toBe(1000);
  });
});

describe("flight: the tile lookup grid", () => {
  it("gives the same answers as scanning the draw list", () => {
    // three exact tiles side by side, a tall point in each
    const tile = (k: number) => ({
      kind: "exact",
      cpu: { scanIds: [0], scanOff: [0], scanCount: [1], mz: new Float64Array([100 + k * 100 + 50]), inten: new Float32Array([200 * (k + 1)]), hasGhosts: false },
    });
    const ctx = {
      tidx: { mzMin: [100, 200, 300], mzMax: [200, 300, 400], rtMin: [0, 0, 0], rtMax: [100, 100, 100], level: [1, 1, 1], kind: [1, 1, 1], gridW: [0, 0, 0], gridH: [0, 0, 0] },
      scans: { rt: [0], rtEnd: [100] },
      meta: { intensity_max: 1000, mz_min: 100, mz_max: 400, rt_min: 0, rt_max: 100 },
      cache: { has: () => true, get: (i: number) => tile(i) },
      transform: { kx: 1, kz: 1, sx: 1, sz: 1 },
      target: { mz: 250, rt: 50 },
      ui: { gain: 1, clampN: 1, mode: 0, sy: 0 },
      stickHalfMz: 0.01,
      zeroGap: 0.5,
      drawList: [0, 1, 2],
    } as unknown as SurfaceCtx;
    const fast = withTileLookup(ctx);
    for (const [a, b] of [[120, 160], [240, 260], [345, 355], [140, 380], [101, 102]]) {
      expect(maxInRect(fast, a, b, 10, 90)).toEqual(maxInRect(ctx, a, b, 10, 90));
    }
  });
});

describe("flight: dense profile scans (block maxima)", () => {
  it("finds the same tallest point as visiting every point", () => {
    // one exact tile: 6 scans of 3000 sorted points each, random intensities
    let seed = 7;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const nScan = 6, per = 3000;
    const mz = new Float64Array(nScan * per);
    const inten = new Float32Array(nScan * per);
    for (let s2 = 0; s2 < nScan; s2++)
      for (let i = 0; i < per; i++) {
        mz[s2 * per + i] = 100 + (100 * i) / per + rnd() * 0.01;
        inten[s2 * per + i] = rnd() < 0.7 ? rnd() * 50 : rnd() * 1000;
      }
    const ctx = {
      tidx: { mzMin: [100], mzMax: [200], rtMin: [0], rtMax: [60], level: [0], kind: [1], gridW: [0], gridH: [0] },
      scans: { rt: [0, 10, 20, 30, 40, 50], rtEnd: [10, 20, 30, 40, 50, 60] },
      meta: { intensity_max: 1000, mz_min: 100, mz_max: 200, rt_min: 0, rt_max: 60 },
      cache: {
        has: () => true,
        get: () => ({
          kind: "exact",
          cpu: { scanIds: [0, 1, 2, 3, 4, 5], scanOff: [0, 3000, 6000, 9000, 12000, 15000], scanCount: Array(6).fill(per), mz, inten, hasGhosts: false },
        }),
      },
      transform: { kx: 1, kz: 1, sx: 1, sz: 1 },
      target: { mz: 150, rt: 30 },
      ui: { gain: 1, clampN: 1, mode: 0, sy: 0 },
      stickHalfMz: 0,
      zeroGap: 0,
      drawList: [0],
    } as unknown as SurfaceCtx;
    for (let q = 0; q < 200; q++) {
      const a = 100 + rnd() * 95;
      const b = a + rnd() * 10;
      const r0 = rnd() * 50;
      const r1 = r0 + rnd() * 20;
      let brute = 0;
      for (let s2 = 0; s2 < nScan; s2++) {
        if (ctx.scans.rtEnd[s2] < r0 || ctx.scans.rt[s2] > r1) continue;
        for (let i = s2 * per; i < (s2 + 1) * per; i++) if (mz[i] >= a && mz[i] <= b && inten[i] > brute) brute = inten[i];
      }
      const hit = maxInRect(ctx, a, b, r0, r1);
      // the interval's ends can add a slope's value; the points inside are found exactly
      expect(hit!.raw).toBeGreaterThanOrEqual(brute);
      if (hit!.mz > a && hit!.mz < b) expect(hit!.raw).toBe(brute);
    }
  });
});

describe("flight: collisions with grid tiles follow the drawn mesh", () => {
  // 4 cells over m/z 0..4, 2 rows over RT 0..10; vertices at m/z 0, 1.5, 2.5, 4; cell 2 is tall
  const plane = new Float32Array(128 * 64);
  for (const r of [0, 1]) plane[r * 128 + 2] = 1000;
  const rowRt = new Float32Array(64);
  rowRt[1] = 10;
  const ctx = {
    tidx: { mzMin: [0], mzMax: [4], rtMin: [0], rtMax: [10], level: [0], kind: [0], gridW: [4], gridH: [2] },
    scans: { rt: [], rtEnd: [] },
    meta: { intensity_max: 1000 },
    cache: { has: () => true, get: () => ({ kind: "grid", cpu: { plane, rowRt } }) },
    transform: { kx: 1, kz: 1, sx: 1, sz: 1 },
    target: { mz: 2, rt: 5 },
    ui: { gain: 1, clampN: 1, mode: 0, sy: 0 },
    stickHalfMz: 0,
    zeroGap: 0.5,
    drawList: [0],
  } as unknown as SurfaceCtx;

  it("inside the tall cell but before its vertex, the height is the slope's, not the cell's", () => {
    const hit = maxInRect(ctx, 2.0, 2.2, 4, 6)!;
    expect(hit.raw).toBeCloseTo(700, 3); // 0 at m/z 1.5 rising to 1000 at 2.5
  });
  it("a rectangle containing the vertex reaches the full height", () => {
    expect(maxInRect(ctx, 2.4, 2.6, 4, 6)!.raw).toBe(1000);
  });
});

describe("mouse steering: a virtual stick that centres itself", () => {
  it("movement pushes it, right and up positive, as far as its stops", () => {
    const s = { x: 0, y: 0 };
    pushStick(s, STICK_PX / 2, 0);
    expect(s).toEqual({ x: 0.5, y: 0 });
    pushStick(s, 0, -STICK_PX / 4);
    expect(s).toEqual({ x: 0.5, y: 0.25 });
    pushStick(s, 10 * STICK_PX, 10 * STICK_PX);
    expect(s).toEqual({ x: 1, y: -1 });
    pushStick(s, -STICK_PX / 10, 0); // coming back takes effect at once, not after the overshoot
    expect(s.x).toBeCloseTo(0.9, 9);
  });
  it("springs back smoothly to exactly the middle, the same at any frame rate", () => {
    const a = { x: 1, y: -1 };
    const b = { x: 1, y: -1 };
    for (let i = 0; i < 60; i++) centreStick(a, 1 / 120);
    for (let i = 0; i < 15; i++) centreStick(b, 1 / 30);
    expect(a.x).toBeCloseTo(b.x, 9);
    expect(a.x).toBeCloseTo(Math.exp(-0.5 / STICK_CENTRE_S), 9);
    for (let i = 0; i < 300; i++) centreStick(a, 1 / 60);
    expect(Math.abs(a.x) + Math.abs(a.y)).toBe(0);
  });
  it("a steady movement holds it steady: no jitter from frame to frame", () => {
    const s = { x: 0, y: 0 };
    const seen: number[] = [];
    for (let i = 0; i < 180; i++) {
      pushStick(s, i % 3 === 0 ? 9 : 0, 0); // 180 px/s arriving in bursts
      centreStick(s, 1 / 60);
      if (i > 120) seen.push(s.x);
    }
    expect(Math.max(...seen) - Math.min(...seen)).toBeLessThan(0.05);
    expect(Math.min(...seen)).toBeGreaterThan(0.1);
  });
});
