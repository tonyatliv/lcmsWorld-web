/**
 * Secret flight mode: procedural meshes. Model space: span 1, nose +z, up +y,
 * right wing -x. Vertices are interleaved position, normal, colour, shine
 * (10 floats), drawn as TRIANGLES. Curved parts (fuselages, airfoils, tubes)
 * get smooth normals averaged over the faces around each vertex; the shader
 * lights both sides, so winding does not matter.
 */

export type V3 = [number, number, number];
export const FLOATS = 10;

/** colour and shininess (0 matt .. 1 glossy) */
export type Paint = [V3, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** NACA 00xx half thickness at chord fraction u (closed trailing edge). */
function naca(u: number, t: number): number {
  return 5 * t * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);
}

/** closed airfoil loop: [along chord (+ = forward, 0 at quarter chord), thickness], unit chord */
function airfoilLoop(t: number, n = 9): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; k <= n; k++) {
    const u = (1 - Math.cos((Math.PI * (n - k)) / n)) / 2; // TE -> LE, cosine spaced
    out.push([0.25 - u, naca(u, t)]);
  }
  for (let k = 1; k < n; k++) {
    const u = (1 - Math.cos((Math.PI * k) / n)) / 2; // LE -> TE
    out.push([0.25 - u, -naca(u, t)]);
  }
  return out;
}

export interface WingStation {
  /** quarter-chord point */
  c: V3;
  chord: number;
}

export class MeshBuilder {
  private data: number[] = [];

  private vert(p: V3, n: V3, paint: Paint): void {
    const c = paint[0];
    this.data.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], paint[1]);
  }

  /** one flat triangle */
  tri(a: V3, b: V3, c: V3, paint: Paint): void {
    const n = norm(cross(sub(b, a), sub(c, a)));
    this.vert(a, n, paint);
    this.vert(b, n, paint);
    this.vert(c, n, paint);
  }

  /** flat fan over a ring of points (an end cap) */
  cap(ring: V3[], paint: Paint): void {
    const c: V3 = [0, 0, 0];
    for (const p of ring) for (let i = 0; i < 3; i++) c[i] += p[i] / ring.length;
    for (let i = 0; i < ring.length; i++) this.tri(c, ring[i], ring[(i + 1) % ring.length], paint);
  }

  /**
   * A smooth surface over a grid of points: rows x cols, with columns closed
   * into a loop when `wrap`. Normals are averaged over the adjacent faces.
   */
  grid(pts: V3[][], paint: (i: number, j: number) => Paint, wrap: boolean): void {
    const R = pts.length;
    const C = pts[0].length;
    const nrm: V3[][] = pts.map((row) => row.map((): V3 => [0, 0, 0]));
    const J = wrap ? C : C - 1;
    for (let i = 0; i < R - 1; i++)
      for (let j = 0; j < J; j++) {
        const j1 = (j + 1) % C;
        const a = pts[i][j], b = pts[i + 1][j], c = pts[i + 1][j1], d = pts[i][j1];
        const n = cross(sub(c, a), sub(d, b)); // quad normal, area weighted
        for (const [ii, jj] of [[i, j], [i + 1, j], [i + 1, j1], [i, j1]] as const) nrm[ii][jj] = add(nrm[ii][jj], n);
      }
    for (let i = 0; i < R - 1; i++)
      for (let j = 0; j < J; j++) {
        const j1 = (j + 1) % C;
        const q: [number, number][] = [[i, j], [i + 1, j], [i + 1, j1], [i, j1]];
        for (const t of [[0, 1, 2], [0, 2, 3]])
          for (const k of t) {
            const [ii, jj] = q[k];
            this.vert(pts[ii][jj], norm(nrm[ii][jj]), paint(ii, jj));
          }
      }
  }

  /**
   * A body of revolution along z: elliptical sections (radius r scaled by sx, sy)
   * centred at (cx, y). `paint(z, theta)` colours it (theta 0 = +x, pi/2 = up).
   */
  lathe(
    profile: { z: number; r: number; y: number }[],
    cx: number,
    sx: number,
    sy: number,
    paint: (z: number, theta: number) => Paint,
    segs = 16,
  ): void {
    const pts = profile.map((p) => {
      const row: V3[] = [];
      for (let j = 0; j < segs; j++) {
        const th = (j / segs) * 2 * Math.PI;
        row.push([cx + p.r * sx * Math.cos(th), p.y + p.r * sy * Math.sin(th), p.z]);
      }
      return row;
    });
    this.grid(pts, (i, j) => paint(profile[i].z, (j / segs) * 2 * Math.PI), true);
    const first = profile[0];
    const last = profile[profile.length - 1];
    if (first.r > 1e-6) this.cap(pts[0], paint(first.z, 0));
    if (last.r > 1e-6) this.cap(pts[pts.length - 1], paint(last.z, 0));
  }

  /** ellipsoid centred at c with radii (rx, ry, rz) */
  ellipsoid(c: V3, rx: number, ry: number, rz: number, paint: Paint, rings = 9, segs = 14): void {
    const profile: { z: number; r: number; y: number }[] = [];
    for (let i = 0; i <= rings; i++) {
      const ph = (i / rings) * Math.PI;
      profile.push({ z: c[2] - rz * Math.cos(ph), r: Math.sin(ph), y: c[1] });
    }
    this.lathe(profile, c[0], rx, ry, () => paint, segs);
  }

  /** a round tube from a to b */
  tube(a: V3, b: V3, r: number, paint: Paint, sides = 8): void {
    const ax = norm(sub(b, a));
    const ref: V3 = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = norm(cross(ax, ref));
    const v = cross(ax, u);
    const ring = (p: V3): V3[] => {
      const out: V3[] = [];
      for (let j = 0; j < sides; j++) {
        const th = (j / sides) * 2 * Math.PI;
        out.push(add(add(p, u, r * Math.cos(th)), v, r * Math.sin(th)));
      }
      return out;
    };
    const pts = [ring(a), ring(b)];
    this.grid(pts, () => paint, true);
    this.cap(pts[0], paint);
    this.cap(pts[1], paint);
  }

  /**
   * An airfoil surface through stations (spanwise order). `chordDir` points to
   * the leading edge, `thickDir` across the thickness; `t` is thickness/chord.
   */
  wing(stations: WingStation[], chordDir: V3, thickDir: V3, t: number, paint: (i: number) => Paint): void {
    const loop = airfoilLoop(t);
    const pts = stations.map((s) => loop.map(([a, b]): V3 => add(add(s.c, chordDir, a * s.chord), thickDir, b * s.chord)));
    this.grid(pts, (i) => paint(i), true);
    this.cap(pts[0], paint(0));
    this.cap(pts[pts.length - 1], paint(stations.length - 1));
  }

  /** a flat disc of radius 1 at the origin, facing along `axis` */
  disc(axis: "y" | "z" | "x", paint: Paint, segs = 28): void {
    const at = (th: number): V3 => {
      const c = Math.cos(th), s = Math.sin(th);
      return axis === "y" ? [c, 0, s] : axis === "z" ? [c, s, 0] : [0, c, s];
    };
    for (let j = 0; j < segs; j++) this.tri([0, 0, 0], at((j / segs) * 2 * Math.PI), at(((j + 1) / segs) * 2 * Math.PI), paint);
  }

  /** a horizontal disc of radius 1 whose colour fades from `c` at the centre to black at the rim */
  pool(c: V3, segs = 32): void {
    const up: V3 = [0, 1, 0];
    const rings: [number, number][] = [[0, 1], [0.35, 0.8], [0.7, 0.35], [1, 0]];
    const at = (r: number, j: number): V3 => {
      const th = (j / segs) * 2 * Math.PI;
      return [r * Math.cos(th), 0, r * Math.sin(th)];
    };
    const col = (k: number): Paint => [[c[0] * k, c[1] * k, c[2] * k], 0];
    for (let i = 0; i < rings.length - 1; i++)
      for (let j = 0; j < segs; j++) {
        const [r0, k0] = rings[i];
        const [r1, k1] = rings[i + 1];
        const a = at(r0, j), b = at(r0, j + 1), cc = at(r1, j + 1), d = at(r1, j);
        this.vert(a, up, col(k0)); this.vert(b, up, col(k0)); this.vert(cc, up, col(k1));
        this.vert(a, up, col(k0)); this.vert(cc, up, col(k1)); this.vert(d, up, col(k1));
      }
  }

  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, paint: Paint): void {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
    const q = (a: V3, b: V3, c: V3, d: V3): void => {
      this.tri(a, b, c, paint);
      this.tri(a, c, d, paint);
    };
    q([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]);
    q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    q([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]);
    q([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
    q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    q([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]);
  }

  build(): Float32Array {
    return new Float32Array(this.data);
  }
}

const rgb = (hex: number): V3 => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];

const PAINT = {
  yellow: [rgb(0xffc53d), 0.55] as Paint,
  white: [rgb(0xf4f4f2), 0.5] as Paint,
  red: [rgb(0xd62828), 0.55] as Paint,
  green: [rgb(0x2f9e44), 0.5] as Paint,
  glass: [rgb(0x16324a), 1] as Paint,
  dark: [rgb(0x2b2f33), 0.25] as Paint,
  metal: [rgb(0xadb5bd), 0.8] as Paint,
  navy: [rgb(0x1d3557), 0.5] as Paint,
};

export interface CraftMeshes {
  body: Float32Array;
  /** spinning part: propeller (about z) or main rotor (about y) */
  spinner: Float32Array;
  spinnerAt: V3;
  spinnerAxis: "y" | "z";
  /** radius of the translucent blur disc drawn while it spins */
  discRadius: number;
  /** helicopter tail rotor, spins about x */
  tail?: Float32Array;
  tailAt?: V3;
  tailRadius?: number;
}

/** span stations for a straight tapered wing */
function stationsAlong(x0: number, x1: number, n: number, f: (x: number) => { y: number; z: number; chord: number }): WingStation[] {
  const out: WingStation[] = [];
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    const s = f(x);
    out.push({ c: [x, s.y, s.z], chord: s.chord });
  }
  return out;
}

export function planeMeshes(): CraftMeshes {
  const m = new MeshBuilder();
  // fuselage: yellow, white belly, red cowling, a navy cheat line
  m.lathe(
    [
      { z: -0.53, r: 0.012, y: 0.075 },
      { z: -0.42, r: 0.028, y: 0.06 },
      { z: -0.25, r: 0.045, y: 0.04 },
      { z: -0.05, r: 0.06, y: 0.022 },
      { z: 0.15, r: 0.066, y: 0.01 },
      { z: 0.32, r: 0.063, y: 0.004 },
      { z: 0.42, r: 0.056, y: 0 },
      { z: 0.48, r: 0.048, y: 0 },
    ],
    0,
    1,
    1.12,
    (z, th) => {
      if (z > 0.36) return PAINT.red;
      const s = Math.sin(th);
      if (s < -0.35) return PAINT.white;
      if (Math.abs(s + 0.1) < 0.12) return PAINT.navy;
      return PAINT.yellow;
    },
  );
  m.ellipsoid([0, 0.06, 0.13], 0.046, 0.05, 0.13, PAINT.glass); // canopy
  // wing: slight dihedral, tapered, rounded tips
  const wingAt = (x: number): { y: number; z: number; chord: number } => {
    const a = Math.abs(x);
    const tip = a > 0.46 ? Math.sqrt(Math.max(0, 1 - ((a - 0.46) / 0.05) ** 2)) : 1;
    return { y: -0.005 + a * 0.07, z: 0.1, chord: (0.2 - 0.08 * (a / 0.5)) * Math.max(0.25, tip) };
  };
  const wst = stationsAlong(-0.505, 0.505, 22, wingAt);
  m.wing(wst, [0, 0, 1], [0, 1, 0], 0.13, (i) => (Math.abs(wst[i].c[0]) > 0.4 ? PAINT.red : PAINT.white));
  m.ellipsoid([0.5, 0.035, 0.1], 0.008, 0.008, 0.02, [rgb(0xff3030), 0.9]); // port light
  m.ellipsoid([-0.5, 0.035, 0.1], 0.008, 0.008, 0.02, [rgb(0x30ff60), 0.9]); // starboard light
  // tailplane and fin
  const tst = stationsAlong(-0.19, 0.19, 8, (x) => ({ y: 0.055, z: -0.43 - Math.abs(x) * 0.08, chord: 0.11 - Math.abs(x) * 0.12 }));
  m.wing(tst, [0, 0, 1], [0, 1, 0], 0.1, () => PAINT.white);
  const fst: WingStation[] = [];
  for (let i = 0; i <= 6; i++) {
    const y = 0.06 + (0.16 * i) / 6;
    fst.push({ c: [0, y, -0.43 - (y - 0.06) * 0.45], chord: 0.13 - (y - 0.06) * 0.4 });
  }
  m.wing(fst, [0, 0, 1], [1, 0, 0], 0.1, () => PAINT.red);
  // landing gear: struts, streamlined wheel spats, tail wheel
  for (const sx of [0.09, -0.09]) {
    m.tube([sx * 0.4, -0.04, 0.17], [sx, -0.1, 0.15], 0.007, PAINT.dark);
    m.ellipsoid([sx, -0.115, 0.15], 0.018, 0.026, 0.05, PAINT.yellow);
  }
  m.ellipsoid([0, -0.04, -0.47], 0.006, 0.012, 0.012, PAINT.dark);
  // propeller (spins about z at spinnerAt): spinner cone and two blades
  const p = new MeshBuilder();
  p.lathe(
    [
      { z: -0.01, r: 0.045, y: 0 },
      { z: 0.02, r: 0.04, y: 0 },
      { z: 0.045, r: 0.024, y: 0 },
      { z: 0.06, r: 0.0, y: 0 },
    ],
    0,
    1,
    1,
    () => PAINT.white,
    12,
  );
  for (const dir of [1, -1]) {
    const bst: WingStation[] = [];
    for (let i = 0; i <= 6; i++) {
      const y = dir * (0.03 + (0.15 * i) / 6);
      bst.push({ c: [0, y, 0.0], chord: 0.045 - 0.02 * (i / 6) });
    }
    p.wing(bst, [dir, 0, 0.35], [0, 0, 1], 0.12, (i) => (i === 6 ? [rgb(0xffd43b), 0.4] : PAINT.dark));
  }
  return { body: m.build(), spinner: p.build(), spinnerAt: [0, 0, 0.49], spinnerAxis: "z", discRadius: 0.18 };
}

export function heliMeshes(): CraftMeshes {
  const m = new MeshBuilder();
  // cabin: red pod with a big glazed nose
  m.lathe(
    [
      { z: -0.17, r: 0.03, y: 0.03 },
      { z: -0.13, r: 0.075, y: 0.02 },
      { z: -0.04, r: 0.1, y: 0.01 },
      { z: 0.08, r: 0.105, y: 0.0 },
      { z: 0.19, r: 0.09, y: -0.01 },
      { z: 0.27, r: 0.06, y: -0.025 },
      { z: 0.31, r: 0.03, y: -0.035 },
      { z: 0.325, r: 0.0, y: -0.04 },
    ],
    0,
    0.95,
    1.12,
    (z, th) => {
      const s = Math.sin(th);
      if (z > 0.1 && s > -0.45) return PAINT.glass;
      if (z > 0.0 && z < 0.1 && s > 0.2 && Math.abs(Math.cos(th)) > 0.5) return PAINT.glass; // side windows
      if (s < -0.6) return PAINT.white;
      return PAINT.red;
    },
  );
  // tail boom and its tip
  m.lathe(
    [
      { z: -0.66, r: 0.0, y: 0.075 },
      { z: -0.64, r: 0.016, y: 0.073 },
      { z: -0.4, r: 0.024, y: 0.06 },
      { z: -0.14, r: 0.045, y: 0.045 },
    ],
    0,
    1,
    1,
    (z) => (z < -0.5 ? PAINT.white : PAINT.red),
    10,
  );
  const fst: WingStation[] = [];
  for (let i = 0; i <= 5; i++) {
    const y = 0.02 + (0.16 * i) / 5;
    fst.push({ c: [0, y, -0.61 - (y - 0.02) * 0.35], chord: 0.08 - (y - 0.02) * 0.15 });
  }
  m.wing(fst, [0, 0, 1], [1, 0, 0], 0.12, () => PAINT.white);
  const sst = stationsAlong(-0.08, 0.08, 4, () => ({ y: 0.06, z: -0.42, chord: 0.05 }));
  m.wing(sst, [0, 0, 1], [0, 1, 0], 0.12, () => PAINT.white);
  m.ellipsoid([0, 0.115, -0.03], 0.055, 0.04, 0.12, PAINT.metal); // engine cowl
  m.tube([0, 0.12, 0], [0, 0.175, 0], 0.014, PAINT.dark); // mast
  // skids with upturned toes, and struts
  for (const sx of [0.1, -0.1]) {
    m.lathe(
      [
        { z: -0.17, r: 0.0, y: -0.17 },
        { z: -0.165, r: 0.011, y: -0.17 },
        { z: 0.2, r: 0.011, y: -0.17 },
        { z: 0.25, r: 0.011, y: -0.155 },
        { z: 0.275, r: 0.009, y: -0.13 },
        { z: 0.28, r: 0.0, y: -0.125 },
      ],
      sx,
      1,
      1,
      () => PAINT.metal,
      8,
    );
    m.tube([sx * 0.45, -0.08, 0.12], [sx, -0.17, 0.13], 0.008, PAINT.dark);
    m.tube([sx * 0.45, -0.08, -0.08], [sx, -0.17, -0.09], 0.008, PAINT.dark);
  }
  // main rotor (about y): hub and two long blades
  const r = new MeshBuilder();
  r.ellipsoid([0, 0, 0], 0.03, 0.015, 0.03, PAINT.metal);
  for (const dir of [1, -1]) {
    const bst = stationsAlong(0.03 * dir, 0.5 * dir, 6, () => ({ y: 0, z: 0, chord: 0.042 }));
    r.wing(bst, [0, 0, dir], [0, 1, 0], 0.12, (i) => (i === 6 ? [rgb(0xffd43b), 0.4] : PAINT.dark));
  }
  // tail rotor (about x)
  const t = new MeshBuilder();
  for (const dir of [1, -1]) {
    const bst: WingStation[] = [];
    for (let i = 0; i <= 3; i++) bst.push({ c: [0, dir * (0.01 + (0.075 * i) / 3), 0], chord: 0.022 });
    t.wing(bst, [0, 0, dir], [1, 0, 0], 0.12, () => PAINT.dark);
  }
  return {
    body: m.build(),
    spinner: r.build(),
    spinnerAt: [0, 0.17, 0],
    spinnerAxis: "y",
    discRadius: 0.5,
    tail: t.build(),
    tailAt: [-0.025, 0.1, -0.62],
    tailRadius: 0.085,
  };
}

/** soft warm pool of light (additive) */
export function poolMesh(): Float32Array {
  const m = new MeshBuilder();
  m.pool([1, 0.88, 0.65]);
  return m.build();
}

/** unit cube for debris */
export function cubeMesh(): Float32Array {
  const m = new MeshBuilder();
  m.box(0, 0, 0, 1, 1, 1, [[1, 1, 1], 0.3]);
  return m.build();
}

/** unit disc for the propeller / rotor blur, facing +y, +z or +x */
export function discMesh(axis: "y" | "z" | "x"): Float32Array {
  const m = new MeshBuilder();
  m.disc(axis, [[1, 1, 1], 0]);
  return m.build();
}

/** a ring of major radius 1 in the xy-plane (fly along z through it), tube radius `minor` */
export function torusMesh(minor = 0.07, segs = 40, sides = 10, colour: (seg: number, side: number) => V3 = () => [1, 1, 1]): Float32Array {
  const m = new MeshBuilder();
  const pts: V3[][] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * 2 * Math.PI;
    const row: V3[] = [];
    for (let j = 0; j < sides; j++) {
      const b = (j / sides) * 2 * Math.PI;
      const r = 1 + minor * Math.cos(b);
      row.push([r * Math.cos(a), r * Math.sin(a), minor * Math.sin(b)]);
    }
    pts.push(row);
  }
  // white, glossy: tinted per ring when drawn
  m.grid(pts, (i, j) => [colour(i, j), 0.7], true);
  return m.build();
}

/** the last ring of a level: like torusMesh but thicker and chequered black and white */
export function finishRingMesh(): Float32Array {
  const segs = 96;
  const sides = 16;
  // squares of 4 x 4 facets, 24 round the ring and 4 round the tube (even, so the pattern closes
  // on itself); colours are per vertex, so a square blends into the next over one facet
  return torusMesh(0.11, segs, sides, (i, j) => ((Math.floor(i / 4) + Math.floor(j / 4)) % 2 === 0 ? [1, 1, 1] : [0.03, 0.03, 0.04]));
}
