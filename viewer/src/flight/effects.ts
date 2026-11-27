import type { C3 } from "./env.ts";
import { KIND_CLOUD, KIND_GLOW, KIND_SMOKE, type SpriteBatch } from "./sprites.ts";

/**
 * Secret flight mode: particle effects (smoke, dust, fire, sparks) and clouds.
 * Positions are absolute world units, like the aircraft.
 */

export interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  s0: number;
  s1: number;
  c0: C3;
  c1: C3;
  a: number;
  glow: boolean;
  rot: number;
  spin: number;
  seed: number;
  /** 1/s velocity damping */
  drag: number;
  /** upward acceleration (negative = gravity), world/s^2 */
  lift: number;
}

const MAX_PARTICLES = 2500;

export class Particles {
  list: Particle[] = [];

  emit(p: Omit<Particle, "age" | "rot" | "spin" | "seed"> & Partial<Pick<Particle, "rot" | "spin">>): void {
    if (this.list.length >= MAX_PARTICLES) this.list.shift();
    this.list.push({ age: 0, rot: Math.random() * 6.283, spin: (Math.random() - 0.5) * 1.5, seed: Math.random() * 10, ...p });
  }

  update(dt: number): void {
    let w = 0;
    for (const p of this.list) {
      p.age += dt;
      if (p.age >= p.life) continue;
      const k = Math.max(0, 1 - p.drag * dt);
      p.vx *= k;
      p.vy = p.vy * k + p.lift * dt;
      p.vz *= k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < 0) {
        p.y = 0;
        p.vy = Math.abs(p.vy) * 0.3;
      }
      p.rot += p.spin * dt;
      this.list[w++] = p;
    }
    this.list.length = w;
  }

  /** append to the two batches, positions relative to (ox, 0, oz) */
  write(alpha: SpriteBatch, glow: SpriteBatch, ox: number, oz: number): void {
    for (const p of this.list) {
      const t = p.age / p.life;
      const size = p.s0 + (p.s1 - p.s0) * Math.sqrt(t);
      const col: C3 = [p.c0[0] + (p.c1[0] - p.c0[0]) * t, p.c0[1] + (p.c1[1] - p.c0[1]) * t, p.c0[2] + (p.c1[2] - p.c0[2]) * t];
      const fade = Math.min(1, t / 0.08) * (1 - t) * (1 - t);
      if (p.glow) glow.push(p.x - ox, p.y, p.z - oz, size, col, p.a * fade, p.rot, p.seed, KIND_GLOW);
      else alpha.push(p.x - ox, p.y, p.z - oz, size, col, p.a * fade, p.rot, p.seed, KIND_SMOKE);
    }
  }
}

/** One cloud puff: centre in data units (so stretch changes keep it over the same data), offsets in world units. */
export interface Puff {
  mz: number;
  rt: number;
  dx: number;
  dz: number;
  /** height as a fraction of the tallest possible peak */
  hf: number;
  r: number;
  seed: number;
  bright: number;
  /** the height (fraction) this puff is drifting to, when moved out of the way of the ring course */
  hfTarget?: number;
}

/** deterministic pseudo-random numbers (mulberry32) */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A scattering of cumulus clusters over the data, floating just above the
 * tallest peaks (world size independent of the aircraft).
 */
export function makeClouds(
  mz0: number,
  mz1: number,
  rt0: number,
  rt1: number,
  seed: number,
  count = 34,
): Puff[] {
  const rand = rng(seed);
  const out: Puff[] = [];
  for (let c = 0; c < count; c++) {
    const mz = mz0 + (mz1 - mz0) * (0.05 + 0.9 * rand());
    const rt = rt0 + (rt1 - rt0) * (0.05 + 0.9 * rand());
    // among the peaks, not above them: you fly low, and the camera looks down
    const hf = 0.15 + rand() * 0.45;
    const w = 0.04 + rand() * 0.07; // half width, world
    const n = 7 + Math.floor(rand() * 8);
    for (let i = 0; i < n; i++) {
      const u = rand() * 2 - 1;
      const r = (0.025 + rand() * 0.03) * (1 - 0.45 * Math.abs(u)); // bigger in the middle
      out.push({
        mz,
        rt,
        dx: u * w,
        dz: (rand() * 2 - 1) * w * 0.55,
        hf: hf + (1 - Math.abs(u)) * rand() * 0.12,
        r,
        seed: rand() * 10,
        bright: 0.92 + rand() * 0.08,
      });
    }
  }
  return out;
}

/** world position of a puff */
export function puffWorld(p: Puff, kxs: number, kzs: number, maxH: number): [number, number, number] {
  return [p.mz * kxs + p.dx, p.hf * maxH, p.rt * kzs + p.dz];
}

export function writeClouds(
  puffs: Puff[],
  batch: SpriteBatch,
  kxs: number,
  kzs: number,
  maxH: number,
  ox: number,
  oz: number,
  col: C3,
  sun?: { glow: SpriteBatch; eye: C3; sunDir: C3; discCol: C3; strength: number },
): void {
  for (const p of puffs) {
    const [x, y, z] = puffWorld(p, kxs, kzs, maxH);
    const rx = x - ox;
    const rz = z - oz;
    batch.push(rx, y, rz, p.r * 1.25, [col[0] * p.bright, col[1] * p.bright, col[2] * p.bright], 0.82, 0, p.seed, KIND_CLOUD);
    if (sun && sun.strength > 0.01) {
      // a puff seen towards the sun burns: an additive halo behind it (subsurface glow)
      const dx = rx - sun.eye[0];
      const dy = y - sun.eye[1];
      const dz = rz - sun.eye[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      const b = Math.max(0, (dx * sun.sunDir[0] + dy * sun.sunDir[1] + dz * sun.sunDir[2]) / l) ** 5;
      if (b > 0.1) sun.glow.push(rx, y, rz, p.r * 1.9, sun.discCol, 0.34 * b * sun.strength, 0, p.seed, KIND_GLOW);
    }
  }
}

/** 0..1: how deep the point is inside the clouds (for the fog overlay) */
export function cloudFog(puffs: Puff[], x: number, y: number, z: number, kxs: number, kzs: number, maxH: number): number {
  let fog = 0;
  for (const p of puffs) {
    const [px, py, pz] = puffWorld(p, kxs, kzs, maxH);
    const d = Math.hypot(x - px, y - py, z - pz) / p.r;
    if (d < 1.1) fog = Math.max(fog, Math.min(1, (1.1 - d) * 1.6));
  }
  return fog;
}
