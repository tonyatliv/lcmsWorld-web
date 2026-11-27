/**
 * Secret flight mode: time of day. Each preset sets the sun (or moon), the
 * sky, the ambient light, a multiply tint over the viewer's surface, and the
 * colours of clouds and smoke. N steps through them; changes blend smoothly.
 */

export type C3 = [number, number, number];

export interface Env {
  name: string;
  /** unit vector towards the sun / moon (world, y up) */
  sunDir: C3;
  /** light on the aircraft from the sun / moon */
  sunCol: C3;
  /** colour of the visible disc and its glow in the sky */
  discCol: C3;
  /** disc size as 1 - cos(angular radius), roughly */
  discSize: number;
  skyAmb: C3;
  groundAmb: C3;
  skyTop: C3;
  skyHorizon: C3;
  skyBelow: C3;
  /** multiply over the viewer's own surface */
  tint: C3;
  /** colour of lit cloud tops, cloud undersides, and smoke / dust light */
  cloud: C3;
  cloudUnder: C3;
  smoke: C3;
  /** fog colour inside a cloud */
  fog: C3;
  stars: number;
  /** 0..1: how much aircraft lights glow */
  lights: number;
  /** 0..1: crepuscular rays around the sun / moon in the sky */
  godRays: number;
  /** 0..1: warm haze over the scene when the camera faces the sun / moon */
  glare: number;
  /** how much clouds facing the sun light up (0.35 day, ~1.3 at sunset) */
  cloudGlow: number;
}

const norm = (v: C3): C3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

export const ENVS: Env[] = [
  {
    name: "Day",
    sunDir: norm([0.45, 0.82, 0.35]),
    sunCol: [1.0, 0.97, 0.9],
    discCol: [1.0, 0.95, 0.8],
    discSize: 0.0012,
    skyAmb: [0.42, 0.47, 0.56],
    groundAmb: [0.2, 0.19, 0.17],
    skyTop: [0.24, 0.47, 0.82],
    skyHorizon: [0.72, 0.83, 0.94],
    skyBelow: [0.6, 0.66, 0.72],
    tint: [1, 1, 1],
    cloud: [1, 1, 1],
    cloudUnder: [0.72, 0.76, 0.84],
    smoke: [1, 1, 1],
    fog: [0.93, 0.95, 0.98],
    stars: 0,
    lights: 0.25,
    godRays: 0.3,
    glare: 0.16,
    cloudGlow: 0.35,
  },
  {
    name: "Sunset",
    sunDir: norm([-0.85, 0.09, 0.5]),
    sunCol: [1.0, 0.55, 0.26],
    discCol: [1.0, 0.45, 0.16],
    discSize: 0.004,
    skyAmb: [0.36, 0.3, 0.42],
    groundAmb: [0.16, 0.1, 0.1],
    skyTop: [0.13, 0.14, 0.34],
    skyHorizon: [0.98, 0.5, 0.26],
    skyBelow: [0.3, 0.18, 0.22],
    tint: [1.0, 0.74, 0.58],
    cloud: [1.0, 0.62, 0.45],
    cloudUnder: [0.35, 0.26, 0.42],
    smoke: [0.95, 0.65, 0.5],
    fog: [0.82, 0.55, 0.5],
    stars: 0.2,
    lights: 0.8,
    godRays: 1,
    glare: 0.45,
    cloudGlow: 1.3,
  },
  {
    name: "Night",
    sunDir: norm([0.3, 0.55, -0.75]),
    sunCol: [0.48, 0.54, 0.74],
    discCol: [0.85, 0.88, 1.0],
    discSize: 0.0008,
    skyAmb: [0.16, 0.18, 0.28],
    groundAmb: [0.06, 0.06, 0.1],
    skyTop: [0.01, 0.015, 0.05],
    skyHorizon: [0.06, 0.08, 0.17],
    skyBelow: [0.03, 0.035, 0.07],
    tint: [0.3, 0.36, 0.58],
    cloud: [0.32, 0.36, 0.5],
    cloudUnder: [0.6, 0.62, 0.72],
    smoke: [0.35, 0.38, 0.5],
    fog: [0.12, 0.14, 0.22],
    stars: 1,
    lights: 1,
    godRays: 0,
    glare: 0.1,
    cloudGlow: 0.15,
  },
];

const mix3 = (a: C3, b: C3, t: number): C3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Blend two presets (t 0 = a, 1 = b). */
export function mixEnv(a: Env, b: Env, t: number): Env {
  const k = t * t * (3 - 2 * t); // ease in-out
  return {
    name: t < 0.5 ? a.name : b.name,
    sunDir: norm(mix3(a.sunDir, b.sunDir, k)),
    sunCol: mix3(a.sunCol, b.sunCol, k),
    discCol: mix3(a.discCol, b.discCol, k),
    discSize: a.discSize + (b.discSize - a.discSize) * k,
    skyAmb: mix3(a.skyAmb, b.skyAmb, k),
    groundAmb: mix3(a.groundAmb, b.groundAmb, k),
    skyTop: mix3(a.skyTop, b.skyTop, k),
    skyHorizon: mix3(a.skyHorizon, b.skyHorizon, k),
    skyBelow: mix3(a.skyBelow, b.skyBelow, k),
    tint: mix3(a.tint, b.tint, k),
    cloud: mix3(a.cloud, b.cloud, k),
    cloudUnder: mix3(a.cloudUnder, b.cloudUnder, k),
    smoke: mix3(a.smoke, b.smoke, k),
    fog: mix3(a.fog, b.fog, k),
    stars: a.stars + (b.stars - a.stars) * k,
    lights: a.lights + (b.lights - a.lights) * k,
    godRays: a.godRays + (b.godRays - a.godRays) * k,
    glare: a.glare + (b.glare - a.glare) * k,
    cloudGlow: a.cloudGlow + (b.cloudGlow - a.cloudGlow) * k,
  };
}
