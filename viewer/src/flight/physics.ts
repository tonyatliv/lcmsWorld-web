/**
 * Secret flight mode: arcade flight dynamics and the chase camera. Pure
 * functions over plain objects, so they can be unit-tested without WebGL.
 *
 * Units: world units (x = m/z * kx * sx, z = RT * kz * sz, y = height, the same
 * space the tiles are drawn in, but absolute rather than target-relative).
 * Every speed and distance is scaled by S, the aircraft's span in world units,
 * so a smaller aircraft flies proportionally slower among smaller peaks.
 *
 * Orientation: yaw 0 flies towards +z; forward = (sin yaw, 0, cos yaw); the
 * right-hand side is (-cos yaw, 0, sin yaw), so turning right decreases yaw.
 * Pitch > 0 is nose up; roll > 0 is right wing down.
 */

export type Craft = "plane" | "heli";

export const DEG = Math.PI / 180;

/** Keyboard state reduced to axes in [-1, 1]. */
export interface Controls {
  /** ArrowUp - ArrowDown: plane pitch (nose up), helicopter climb */
  up: number;
  /** ArrowRight - ArrowLeft: plane roll, helicopter yaw */
  turn: number;
  /** W - S: plane throttle, helicopter forward */
  throttle: number;
  /** D - A: plane rudder, helicopter sideways */
  strafe: number;
}

export const NO_CONTROLS: Controls = { up: 0, turn: 0, throttle: 0, strafe: 0 };

/** mouse movement (px) that pushes the virtual stick from the middle to its stop */
export const STICK_PX = 260;
/** the stick springs back by 63 % in this time (s) */
export const STICK_CENTRE_S = 0.35;
/** nearer the middle than this it is centred (so the plane levels itself) */
const STICK_DEAD = 0.015;

/**
 * Mouse steering: a virtual stick that centres itself. Moving the mouse pushes it (by
 * 1 per STICK_PX, up to its stops), and it springs smoothly back to the middle. It is used
 * as the arrow keys are: x right, y up, each in [-1, 1].
 */
export interface Stick {
  x: number;
  y: number;
}

/** dx, dy: movement in px, y down */
export function pushStick(s: Stick, dx: number, dy: number): void {
  s.x = clamp(s.x + dx / STICK_PX, -1, 1);
  s.y = clamp(s.y - dy / STICK_PX, -1, 1);
}

export function centreStick(s: Stick, dt: number): void {
  const k = Math.exp(-dt / STICK_CENTRE_S);
  s.x = Math.abs(s.x * k) < STICK_DEAD ? 0 : s.x * k;
  s.y = Math.abs(s.y * k) < STICK_DEAD ? 0 : s.y * k;
}

export interface Body {
  craft: Craft;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  vx: number;
  vy: number;
  vz: number;
  /** plane: airspeed along the nose (world/s); helicopter: horizontal speed */
  speed: number;
  /** plane only, 0..1 */
  throttle: number;
  grounded: boolean;
  /** propeller / rotor angle (radians), for drawing */
  spin: number;
}

export function newBody(craft: Craft, x: number, y: number, z: number, yaw: number, S: number): Body {
  return {
    craft,
    x,
    y,
    z,
    yaw,
    pitch: 0,
    roll: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    speed: craft === "plane" ? PLANE.cruise * S : 0,
    throttle: craft === "plane" ? PLANE_CRUISE_THROTTLE : 0,
    grounded: false,
    spin: 0,
  };
}

/** Plane tuning, in spans and seconds. */
export const PLANE = {
  minSpeed: 1.5, // target airspeed at zero throttle
  maxSpeed: 12, // target airspeed at full throttle
  cruise: 6,
  stall: 2.5,
  takeOff: 3.5,
  gravity: 4.5, // airspeed lost per second per unit sin(pitch)
  maxRoll: 70 * DEG,
  rollRate: 4, // rad/s
  pitchRate: 1.6, // rad/s
  maxPitch: 40 * DEG,
  minPitch: -45 * DEG,
  turnRate: 2.3, // rad/s at sin(roll) = 1 (tight enough to slalom between peaks)
};
const PLANE_CRUISE_THROTTLE = (PLANE.cruise - PLANE.minSpeed) / (PLANE.maxSpeed - PLANE.minSpeed);

/** Helicopter tuning, in spans and seconds. */
export const HELI = {
  thrust: 10, // horizontal acceleration
  drag: 1.6, // 1/s; top speed = thrust / drag
  lift: 7, // vertical acceleration
  vDrag: 2.2,
  yawRate: 1.8,
  tilt: 20 * DEG, // body tilt at top speed (visual only)
};

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const toward = (v: number, goal: number, maxStep: number): number => v + clamp(goal - v, -maxStep, maxStep);

/** Advance one body by dt seconds (dt <= 0.05 expected). Moves it; contacts are resolved by the caller. */
export function stepBody(b: Body, c: Controls, dt: number, S: number): void {
  if (b.craft === "plane") stepPlane(b, c, dt, S);
  else stepHeli(b, c, dt, S);
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.z += b.vz * dt;
}

function stepPlane(b: Body, c: Controls, dt: number, S: number): void {
  const P = PLANE;
  b.throttle = clamp(b.throttle + c.throttle * 0.7 * dt, 0, 1);
  const target = (b.grounded ? 0 : P.minSpeed * S) + b.throttle * (P.maxSpeed - (b.grounded ? 0 : P.minSpeed)) * S;
  b.speed += (target - b.speed) * Math.min(1, 0.8 * dt) - P.gravity * S * Math.sin(b.pitch) * dt;
  if (b.grounded && b.throttle < 0.05) b.speed = Math.max(0, b.speed - 2 * S * dt); // brakes
  b.speed = clamp(b.speed, 0, 18 * S);

  if (b.grounded) {
    // taxiing: wings level, steer with the turn keys, nose up only at take-off speed
    b.roll = toward(b.roll, 0, P.rollRate * dt);
    b.yaw -= (c.turn * 1.2 + c.strafe * 0.4) * Math.min(1, b.speed / (2 * S)) * dt;
    if (c.up > 0 && b.speed >= P.takeOff * S) b.pitch = Math.min(b.pitch + c.up * P.pitchRate * dt, P.maxPitch);
    else b.pitch = toward(b.pitch, 0, P.pitchRate * dt);
  } else {
    b.roll = toward(b.roll, c.turn * P.maxRoll, P.rollRate * dt);
    if (c.up !== 0) b.pitch += c.up * P.pitchRate * dt;
    else b.pitch -= b.pitch * Math.min(1, 0.6 * dt); // gentle self-levelling
    if (b.speed < P.stall * S) b.pitch -= 1.2 * (1 - b.speed / (P.stall * S)) * dt; // stall: the nose drops
    b.pitch = clamp(b.pitch, P.minPitch, P.maxPitch);
    b.yaw -= (P.turnRate * Math.sin(b.roll) + c.strafe * 0.4) * dt;
  }
  const ch = Math.cos(b.pitch) * b.speed;
  b.vx = Math.sin(b.yaw) * ch;
  b.vz = Math.cos(b.yaw) * ch;
  b.vy = Math.sin(b.pitch) * b.speed;
  if (b.grounded && b.vy < 0) b.vy = 0;
  b.spin += (8 + 40 * b.throttle) * dt;
}

function stepHeli(b: Body, c: Controls, dt: number, S: number): void {
  const H = HELI;
  b.yaw -= c.turn * H.yawRate * dt;
  const fx = Math.sin(b.yaw);
  const fz = Math.cos(b.yaw);
  const rx = -fz;
  const rz = fx;
  const ax = (fx * c.throttle + rx * c.strafe) * H.thrust * S;
  const az = (fz * c.throttle + rz * c.strafe) * H.thrust * S;
  const k = Math.min(1, H.drag * dt);
  if (b.grounded && c.up <= 0) {
    // sitting on the ground: no sliding about
    b.vx -= b.vx * Math.min(1, 6 * dt);
    b.vz -= b.vz * Math.min(1, 6 * dt);
  } else {
    b.vx += ax * dt - b.vx * k;
    b.vz += az * dt - b.vz * k;
  }
  // full descent (lift * 0.7 / vDrag = 2.2 spans/s) is still a gentle touch-down
  b.vy += c.up * (c.up < 0 ? 0.7 : 1) * H.lift * S * dt - b.vy * Math.min(1, H.vDrag * dt);
  if (b.grounded && b.vy < 0) b.vy = 0;
  // body tilt follows the velocity: nose down going forward, right side down going right
  const top = H.thrust / H.drag;
  const vf = (b.vx * fx + b.vz * fz) / (top * S);
  const vr = (b.vx * rx + b.vz * rz) / (top * S);
  b.pitch = toward(b.pitch, -clamp(vf, -1, 1) * H.tilt, 1.5 * dt);
  b.roll = toward(b.roll, clamp(vr, -1, 1) * H.tilt, 1.5 * dt);
  b.speed = Math.hypot(b.vx, b.vz);
  b.spin += (b.grounded && c.up <= 0 ? 10 : 28) * dt;
}

/** Rotate a model-space point (nose +z, up +y, right wing -x) by the body attitude. */
export function rotateModel(b: Body, px: number, py: number, pz: number): [number, number, number] {
  // Rz(roll): right wing (-x) down for roll > 0
  const cr = Math.cos(b.roll);
  const sr = Math.sin(b.roll);
  let x = px * cr - py * sr;
  let y = px * sr + py * cr;
  let z = pz;
  // Rx(-pitch): nose (+z) up for pitch > 0
  const cp = Math.cos(-b.pitch);
  const sp = Math.sin(-b.pitch);
  const y2 = y * cp - z * sp;
  z = y * sp + z * cp;
  y = y2;
  // Ry(yaw): +z to (sin yaw, 0, cos yaw)
  const cy = Math.cos(b.yaw);
  const sy = Math.sin(b.yaw);
  const x2 = x * cy + z * sy;
  z = -x * sy + z * cy;
  x = x2;
  return [x, y, z];
}

/** Collision probe points in model space (span 1). Gear points may touch flat ground. */
export interface Probe {
  p: [number, number, number];
  gear: boolean;
}

function wingLine(y: number, z: number, half: number, n: number): Probe[] {
  const out: Probe[] = [];
  for (let i = 0; i <= n; i++) out.push({ p: [-half + (2 * half * i) / n, y, z], gear: false });
  return out;
}

/**
 * Airframe line pieces (model space, span 1). Collisions search the whole
 * rectangle each piece sweeps (flight/collide.ts), so thin peaks between
 * sample points are not missed; pieces are split to at most 1/8 span.
 */
export const SEGMENTS: Record<Craft, [V3, V3][]> = {
  plane: [
    [[0.5, 0.0, 0.08], [-0.5, 0.0, 0.08]], // wing
    [[0, 0, 0.56], [0, 0.03, -0.53]], // fuselage
    [[0.19, 0.055, -0.44], [-0.19, 0.055, -0.44]], // tailplane
    [[0, 0.06, -0.43], [0, 0.22, -0.5]], // fin
  ],
  heli: [
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i): [V3, V3] => {
      const a = (i * Math.PI) / 4;
      const b = ((i + 1) * Math.PI) / 4;
      return [[0.48 * Math.cos(a), 0.17, 0.48 * Math.sin(a)], [0.48 * Math.cos(b), 0.17, 0.48 * Math.sin(b)]];
    }), // rotor disc rim
    [[0, -0.02, 0.32], [0, 0.07, -0.66]], // cabin and tail boom
    [[0.1, -0.06, 0.05], [-0.1, -0.06, 0.05]], // cabin width
    [[0, 0.02, -0.62], [0, 0.18, -0.67]], // fin
  ],
};

/** SEGMENTS split into pieces no longer than maxLen */
export function pieces(craft: Craft, maxLen = 0.125): [V3, V3][] {
  const out: [V3, V3][] = [];
  for (const [a, b] of SEGMENTS[craft]) {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / maxLen));
    for (let i = 0; i < n; i++) {
      const p = (k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
      out.push([p(i / n), p((i + 1) / n)]);
    }
  }
  return out;
}

type V3 = [number, number, number];

export const PROBES: Record<Craft, Probe[]> = {
  plane: [
    { p: [0, -0.1, 0.12], gear: true },
    { p: [0.12, -0.1, 0.12], gear: true },
    { p: [-0.12, -0.1, 0.12], gear: true },
    { p: [0, -0.04, -0.42], gear: true },
    { p: [0, 0, 0.56], gear: false },
    { p: [0, 0.17, -0.46], gear: false },
    ...wingLine(0, 0.08, 0.5, 8),
    { p: [0.18, 0.02, -0.44], gear: false },
    { p: [-0.18, 0.02, -0.44], gear: false },
  ],
  heli: [
    { p: [0.11, -0.17, 0.2], gear: true },
    { p: [-0.11, -0.17, 0.2], gear: true },
    { p: [0.11, -0.17, -0.15], gear: true },
    { p: [-0.11, -0.17, -0.15], gear: true },
    { p: [0, -0.02, 0.3], gear: false },
    { p: [0, 0.04, -0.62], gear: false },
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i): Probe => ({
      p: [0.48 * Math.cos((i * Math.PI) / 4), 0.17, 0.48 * Math.sin((i * Math.PI) / 4)],
      gear: false,
    })),
  ],
};

/**
 * A contact is a landing when only gear points touch, the aircraft is roughly
 * level and it is not coming down too fast; anything else is a crash.
 */
export function isGentleContact(b: Body, gearOnly: boolean, S: number): boolean {
  if (!gearOnly) return false;
  if (Math.abs(b.roll) > 20 * DEG) return false;
  if (b.pitch < -12 * DEG || b.pitch > 25 * DEG) return false;
  return b.vy > -(b.craft === "plane" ? 3 : 2.5) * S;
}

export interface ChasePose {
  /** orbit target, absolute world x/z */
  tx: number;
  tz: number;
  az: number;
  el: number;
  dist: number;
}

/**
 * Express a chase camera as an orbit pose, so the viewer's own camera, tile
 * selection and LOD work unchanged: the orbit camera looks at a ground point,
 * so put that point ahead of the aircraft on the line from the eye through it.
 * The eye then sits `back` world units behind and above the aircraft along
 * that line. The elevation is raised when high up, so the near plane
 * (distance / 100) never reaches the aircraft.
 */
export function chasePose(x: number, y: number, z: number, camYaw: number, elev: number, back: number): ChasePose {
  const alt = Math.max(0, y);
  const e = Math.max(elev, Math.asin(Math.min(0.95, alt / (40 * back))));
  const s = alt / Math.sin(e); // aircraft to target along the sight line
  const h = s * Math.cos(e);
  return { tx: x + Math.sin(camYaw) * h, tz: z + Math.cos(camYaw) * h, az: camYaw + Math.PI, el: e, dist: s + back };
}

/** Shortest signed angle from a to b. */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * Keep the body inside [x0,x1] x [z0,z1]: a plane turns back (heading
 * mirrored), a helicopter stops. True when an edge was hit.
 */
export function keepInside(b: Body, x0: number, x1: number, z0: number, z1: number): boolean {
  let hit = false;
  if (b.x < x0 || b.x > x1) {
    b.x = clamp(b.x, x0, x1);
    if (b.craft === "plane") b.yaw = -b.yaw;
    b.vx = -b.vx * (b.craft === "plane" ? 1 : 0);
    hit = true;
  }
  if (b.z < z0 || b.z > z1) {
    b.z = clamp(b.z, z0, z1);
    if (b.craft === "plane") b.yaw = Math.PI - b.yaw;
    b.vz = -b.vz * (b.craft === "plane" ? 1 : 0);
    hit = true;
  }
  return hit;
}
