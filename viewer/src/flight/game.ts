/**
 * Secret flight mode: the ring game. Fly through the rings in order within the
 * time limit; each level is lower, in denser parts of the data, with sharper
 * turns, more and smaller rings. Pure functions (no GL, no DOM): course
 * generation is driven by callbacks for surface height and data density.
 *
 * World units are absolute (x = m/z * kx * sx, z = RT * kz * sz); S is the
 * aircraft's span in world units, and sizes below are in spans.
 */

/** Tuning, in one place (sizes in spans, times in seconds). */
export const GAME = {
  timeLimit: 100,
  /** a level fails at this many crashes */
  maxCrashes: 3,
  countdown: 3,
  /** pause after a level ends before the next one (or the retry) starts */
  between: 3.5,
  ringScore: 100,
  /** points per second left at the end of a level, times the level number */
  timeBonus: 10,
  /** seconds without crashes after a level starts (and again at GO) or the craft respawns:
   *  a start or respawn point can be in an impossible place (user, 2026-11-27) */
  safeStart: 1.5, // was 3 (user, 2026-11-27)
};

/** seconds of the barrel roll after a level is completed (shorter than GAME.between) */
export const BARREL_ROLL_S = 1.5;

/** The barrel roll's extra roll angle t seconds in: one turn, eased at both ends, 0 outside it. For drawing only. */
export function barrelRoll(t: number): number {
  if (!(t > 0 && t < BARREL_ROLL_S)) return 0;
  const f = t / BARREL_ROLL_S;
  return 2 * Math.PI * f * f * (3 - 2 * f);
}

/** seconds for a level: 100 up to level 10, then 5 less per level, never under 50 */
export function levelTime(level: number): number {
  return level <= 10 ? GAME.timeLimit : Math.max(50, GAME.timeLimit - 5 * (level - 10));
}

/** the sky of the level: names are resolved to the time-of-day presets */
export type TimeOfDay = "Day" | "Sunset" | "Night";
/** rain is a downpour; storm adds lightning (and thunder with the sound on) */
export type Weather = "clear" | "rain" | "storm";

/**
 * One lap of eight level themes: level 1 is bright day, light clouds; the times
 * change level by level and the weather closes in from level 4 (rain) and 6
 * (storm); beyond level 8 the lap repeats.
 */
const THEMES: { time: TimeOfDay; weather: Weather }[] = [
  { time: "Day", weather: "clear" }, // 1: the gentle warm-up under a blue sky
  { time: "Sunset", weather: "clear" }, // 2
  { time: "Night", weather: "clear" }, // 3
  { time: "Day", weather: "rain" }, // 4
  { time: "Sunset", weather: "rain" }, // 5
  { time: "Sunset", weather: "storm" }, // 6
  { time: "Night", weather: "storm" }, // 7
  { time: "Night", weather: "rain" }, // 8
];

export function levelTheme(level: number): { time: TimeOfDay; weather: Weather } {
  return THEMES[(Math.max(1, level) - 1) % THEMES.length];
}

export interface LevelSpec {
  level: number;
  rings: number;
  /** ring radius, spans */
  radius: number;
  hopMin: number;
  hopMax: number;
  /** largest heading change between rings, radians */
  turnMax: number;
  /** wanted density percentile (0 sparse .. 1 densest) */
  density: number;
  /** rings no lower than this fraction of the tallest possible peak (0: hug the surface) */
  altFrac: number;
  /** random extra height above the lowest clear height, spans (elevation changes) */
  lift: number;
  /** 1: the extra height is spread evenly; more: mostly low, with the odd high ring (bigger changes, lower on average) */
  liftSkew: number;
  /** steepest climb or descent between rings (rise / run) */
  slope: number;
  /** how strongly courses seek tall surface close beside the rings and the path */
  interest: number;
  /** largest height change from one ring to the next, spans */
  maxStep: number;
  /** may rings (and the line between them) be inside clouds? */
  cloudsOk: boolean;
  /** the sky of this level */
  time: TimeOfDay;
  weather: Weather;
}

export function levelSpec(level: number): LevelSpec {
  const k = level - 1;
  // level 1 is a gentle warm-up near the data; from level 2 the course threads
  // between tall peaks (interest), with shorter hops and sharper turns so it can
  // stay inside a cluster; later levels: lower, denser, smaller rings
  // level 2 is a gentle introduction among the peaks; from level 3 a steady ramp
  const ramp = Math.max(0, level - 2); // 0 for levels 1 and 2
  const hopMin = Math.max(7, 12 - 0.7 * k);
  return {
    level,
    rings: Math.min(14, 6 + level),
    radius: Math.max(1.4, 2.6 - 0.15 * k),
    hopMin,
    hopMax: hopMin + 5,
    turnMax: ((level === 1 ? 25 : Math.min(70, 30 + 6 * ramp)) * Math.PI) / 180,
    density: level === 1 ? 0.5 : Math.min(0.97, 0.6 + 0.06 * ramp),
    // high and steady at first, a little lower each level; from level 6 down to the surface
    altFrac: [0.12, 0.1, 0.08, 0.06, 0.035][k] ?? 0,
    lift: 2 + 0.75 * Math.min(k, 11),
    liftSkew: 1 + 0.2 * Math.min(k, 11),
    slope: Math.min(0.6, 0.2 + 0.04 * k),
    interest: level === 1 ? 0.6 : Math.min(4, 1.3 + 0.45 * ramp),
    // a few seconds of climbing at most (the plane climbs ~3-4 spans/s)
    maxStep: level === 1 ? 2.5 : Math.min(8, 3 + ramp),
    cloudsOk: level >= 8,
    ...levelTheme(level),
  };
}

export interface Ring {
  x: number;
  y: number;
  z: number;
  /** unit normal: the direction to fly through it */
  nx: number;
  ny: number;
  nz: number;
  /** radius, world */
  r: number;
  /** how far (spans) the tallest surface close beside the ring rises above it (0: open ground) */
  near?: number;
  /** the designed height above the lowest clear height (world): kept when the ring is re-fitted */
  extra?: number;
  /** how it was chosen (diagnostics): peak spots on offer, and whether one won; the rule that gave way, if the course was boxed in */
  why?: { spots: number; scanned: number; peak: boolean; gates?: number; gate?: boolean; reused?: boolean; relaxed?: "blocked" | "crosses" };
}

export interface Course {
  start: { x: number; y: number; z: number; yaw: number };
  rings: Ring[];
}

export interface CourseEnv {
  /** world bounds of the data */
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  S: number;
  /** world height of the tallest possible peak */
  maxH: number;
  /** tallest surface (world y) in a world rectangle */
  heightIn(xa: number, xb: number, za: number, zb: number): number;
  /** 0..1 density percentile at a world point */
  density(x: number, z: number): number;
  rand(): number;
  /** optional: tall spots (world x, z, height) within r of (x, z): courses aim to pass close beside them */
  peaksAround?(x: number, z: number, r: number): { x: number; z: number; h: number }[];
  /**
   * optional, preferred over peaksAround: the tallest spot (world x, z, height) in a
   * world rectangle, or null; the builder scans with it a cell at a time, so the
   * scan can be spread over frames (see CourseBuilder.steps)
   */
  peakIn?(xa: number, xb: number, za: number, zb: number): { x: number; z: number; h: number } | null;
  /** optional: tall spots over the whole file from the overview (coarse), for choosing the start */
  overview?: { x: number; z: number; h: number }[];
  /** optional: is the point (world) inside a cloud, or within `margin` of one? */
  inCloud?(x: number, y: number, z: number, margin: number): boolean;
}

const CANDIDATES = 24;
/** "close beside": the tallest surface within this many spans of a ring (beyond its own clearance) */
const NEAR_SPANS = 4;
/** a peak this many spans above the ring counts as fully interesting */
const NEAR_FULL = 8;
/** how far ahead (spans) the course looks for peaks to steer towards */
const PULL_SPANS = 36;
/** a start with this many tall overview spots within reach counts as fully peaky */
const START_CLUSTER = 25;
/** if nothing is within a level's height step, the gentlest climb up to this many times the step is accepted */
const STEP_SLACK = 2.5;
/** tall spots the scan reports stand at least this tall (spans) */
const PEAK_MIN_SPANS = 4;
/** gate posts are peaks at least this tall (spans) */
const GATE_MIN_SPANS = 6;
/** a gate must face the approach from the previous ring within this angle */
const GATE_APPROACH = (50 * Math.PI) / 180;
/** score bonus for flying between two peaks rather than past one */
const GATE_BONUS = 0.5;
/** a surface this many spans high under a ring costs as much as a fully interesting peak beside it gains */
const VALLEY_SPANS = 15;
/** random spots sampled for the escape ring when the course is boxed in */
const QUIET_TRIES = 80;
/** up to this level the straight line from each ring to the next is always clear */
const DIRECT_LEVELS = 3;
/** a hop whose line is blocked is still clear this far (spans) out of the last ring, and into the next */
const CLEAR_OUT = 5;
const CLEAR_IN = 3;

/**
 * Would the hop p -> (x, z) brush an earlier ring q? Not if the hop starts beside q:
 * every hop from there would (hops can be shorter than the clearance, and a re-used
 * position has the earlier ring exactly at it), which left a course nowhere to go but
 * back and forth. The new ring itself must be clear of q all the same.
 */
function brushes(q: { x: number; z: number }, p: { x: number; z: number }, x: number, z: number, R: number, S: number): boolean {
  const clear = 3 * R + 2 * S;
  if (Math.hypot(q.x - p.x, q.z - p.z) < clear) return Math.hypot(q.x - x, q.z - z) < clear;
  return pointSegmentDistance(q.x, q.z, p.x, p.z, x, z) < clear;
}

/**
 * One sample for the escape ring a boxed-in course places farther away, in a
 * quiet area: inside the data, between one hop and two and a half from `prev`,
 * not crossing or brushing the course, reachable with a climb or drop no worse
 * than stepLimit spans, and quiet (little tall surface around it: the `quiet`
 * part of the result, spans). y is as low as the step allows but never below
 * ringHeight, and lifted if the line to it would clip the surface. null: this
 * spot will not do. The caller draws the samples and scores them.
 */
export function quietCandidate(
  spec: LevelSpec,
  prev: { x: number; y: number; z: number },
  pts: { x: number; z: number }[],
  env: CourseEnv,
  stepLimit: number,
  x: number,
  z: number,
): { x: number; y: number; z: number; h: number; step: number; hop: number; quiet: number } | null {
  const S = env.S;
  const R = spec.radius * S;
  const margin = Math.max(3 * R, 4 * S);
  if (x < env.x0 + margin || x > env.x1 - margin || z < env.z0 + margin || z > env.z1 - margin) return null;
  const hop = Math.hypot(x - prev.x, z - prev.z);
  if (hop < spec.hopMin * S || hop > (spec.hopMax + 12) * S) return null;
  for (let i = 0; i + 2 < pts.length; i++) {
    if (segmentsCross(prev.x, prev.z, x, z, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z)) return null;
  }
  for (const p of pts) {
    if (brushes(p, prev, x, z, R, S)) return null;
  }
  const foot = ringHeight(env, spec, x, z);
  let y = Math.max(foot, prev.y - stepLimit * S);
  const need = segmentNeed(env, prev, { x, y, z });
  if (need > 0) y += need * 1.001;
  if (y > ringCeiling(env, spec)) return null;
  const step = Math.abs(y - prev.y) / S;
  if (step > stepLimit) return null;
  const w = R + NEAR_SPANS * S;
  const quiet = Math.max(0, env.heightIn(x - w, x + w, z - w, z + w) - y) / S;
  return { x, y, z, h: Math.atan2(x - prev.x, z - prev.z), step, hop: hop / S, quiet };
}

/**
 * How far b must be raised for the straight line from a to b to clear the
 * surface (half a span to spare, half a wingspan either side). <= 0: clear.
 * A point a fraction t along the line rises by t times b's lift, so each
 * point's shortfall is divided by its t; a itself is not checked (it is the
 * previous ring or the start, placed clear on its own).
 */
export function segmentNeed(env: CourseEnv, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  const S = env.S;
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const n = Math.max(1, Math.ceil(len / (1.5 * S)));
  let need = -Infinity;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    const y = a.y + (b.y - a.y) * t;
    const h = env.heightIn(x - 0.6 * S, x + 0.6 * S, z - 0.6 * S, z + 0.6 * S);
    need = Math.max(need, (h + 0.5 * S - y) / t);
  }
  return need;
}

/** is the straight line from a to b clear at both ends, whatever stands in the middle? (a blocked hop can be flown round) */
function endsClear(env: CourseEnv, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): boolean {
  const len = Math.hypot(b.x - a.x, b.z - a.z) / env.S;
  const on = (d: number): { x: number; y: number; z: number } => {
    const t = Math.max(0, Math.min(1, d / len));
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
  };
  return segmentNeed(env, a, on(CLEAR_OUT)) <= 0 && segmentNeed(env, on(len - CLEAR_IN), b) <= 0;
}

/** the tallest surface along the line from a to b, half a wingspan either side */
function pathTop(env: CourseEnv, a: { x: number; z: number }, b: { x: number; z: number }): number {
  const S = env.S;
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (1.5 * S)));
  let top = 0;
  for (let i = 0; i <= n; i++) {
    const x = a.x + ((b.x - a.x) * i) / n;
    const z = a.z + ((b.z - a.z) * i) / n;
    top = Math.max(top, env.heightIn(x - 0.6 * S, x + 0.6 * S, z - 0.6 * S, z + 0.6 * S));
  }
  return top;
}

/** the aircraft is held below this height (world); the second and third terms leave room for a ring over the tallest peak */
export function flightCeiling(maxH: number, S: number): number {
  return Math.max(1.5 * maxH, maxH + 8 * S, 20 * S);
}

/** no ring stands higher than this: all of it, and a span to spare, is below the flight ceiling */
export function ringCeiling(env: CourseEnv, spec: LevelSpec): number {
  return flightCeiling(env.maxH, env.S) - (spec.radius + 1) * env.S;
}

/** the height a ring at (x, z) must have: clear of the surface under it, and no lower than the level allows */
export function ringHeight(env: CourseEnv, spec: LevelSpec, x: number, z: number): number {
  const R = spec.radius * env.S;
  const foot = env.heightIn(x - 1.2 * R, x + 1.2 * R, z - 1.2 * R, z + 1.2 * R);
  return Math.max(foot + 1.25 * R, spec.altFrac * env.maxH, 1.5 * R);
}

/**
 * Builds a course one ring at a time, so each ring can be placed with the data
 * loaded at that moment (the tiles around the aircraft are the fine ones): the
 * game asks for the next ring only when it is about to be needed. The start is
 * chosen from the whole-file overview (density map, root tiles).
 */
export class CourseBuilder {
  readonly spec: LevelSpec;
  readonly start: { x: number; y: number; z: number; yaw: number };
  readonly rings: Ring[] = [];
  /** no more rings: the level's count is reached (a ring with nowhere new to go re-uses an earlier position) */
  done = false;
  /** diagnostics of the last ring placed: every candidate, why it was rejected or its score parts */
  lastLog: Record<string, number | string | boolean>[] = [];
  private rand: () => number;
  private heading: number;
  private prev: { x: number; y: number; z: number };

  constructor(spec: LevelSpec, env: CourseEnv) {
    this.spec = spec;
    this.rand = env.rand;
    const k = this.kit(env);
    // start: a spot of the wanted density with many tall spots within reach (from the
    // overview: the rings are then placed among them as they load); levels with low
    // interest take any spot of the wanted density
    let sx = (env.x0 + env.x1) / 2;
    let sz = (env.z0 + env.z1) / 2;
    let bestStart = -Infinity;
    const tall = env.overview ?? [];
    const reachR = PULL_SPANS * k.S;
    const cluster = (x: number, z: number): number => {
      let n = 0;
      for (const p of tall) if (Math.abs(p.x - x) < reachR && Math.abs(p.z - z) < reachR && Math.hypot(p.x - x, p.z - z) < reachR) n++;
      return Math.min(1, n / START_CLUSTER);
    };
    for (let i = 0; i < 80; i++) {
      // half the tries start from a tall spot itself (offset a little), half anywhere
      let x: number;
      let z: number;
      if (tall.length && i % 2 === 0) {
        const p = tall[Math.floor(this.rand() * tall.length)];
        x = p.x + (this.rand() * 2 - 1) * 6 * k.S;
        z = p.z + (this.rand() * 2 - 1) * 6 * k.S;
        if (!k.inside(x, z)) continue;
      } else {
        x = env.x0 + k.margin + (env.x1 - env.x0 - 2 * k.margin) * this.rand();
        z = env.z0 + k.margin + (env.z1 - env.z0 - 2 * k.margin) * this.rand();
      }
      if (!spec.cloudsOk && env.inCloud?.(x, ringHeight(env, spec, x, z), z, 4 * k.R)) continue;
      const s = k.fit(env.density(x, z)) + spec.interest * (cluster(x, z) - k.perch(x, z)) + this.rand() * 0.05;
      if (s > bestStart) {
        bestStart = s;
        sx = x;
        sz = z;
      }
    }
    // head into the cluster: towards the tall overview spots within reach, nearer ones weighing more
    {
      let hx = 0;
      let hz = 0;
      for (const p of tall) {
        const d = Math.hypot(p.x - sx, p.z - sz);
        if (d < 2 * k.S || d > reachR) continue;
        hx += ((p.x - sx) / d) * (p.h / d);
        hz += ((p.z - sz) / d) * (p.h / d);
      }
      this.heading = hx !== 0 || hz !== 0 ? Math.atan2(hx, hz) : this.rand() * 2 * Math.PI;
    }
    this.start = { x: sx, y: ringHeight(env, { ...spec, radius: 0.8 }, sx, sz), z: sz, yaw: this.heading };
    this.prev = { x: this.start.x, y: this.start.y, z: this.start.z };
  }

  /** helpers bound to an env (heights and the surface come from the env of the call) */
  private kit(env: CourseEnv) {
    const spec = this.spec;
    const S = env.S;
    const R = spec.radius * S;
    const margin = Math.max(3 * R, 4 * S);
    /** spans the tallest surface near (x, z) rises above height y */
    const nearAbove = (x: number, z: number, y: number): number => {
      const w = R + NEAR_SPANS * S;
      return Math.max(0, env.heightIn(x - w, x + w, z - w, z + w) - y) / S;
    };
    return {
      S,
      R,
      margin,
      inside: (x: number, z: number): boolean => x > env.x0 + margin && x < env.x1 - margin && z > env.z0 + margin && z < env.z1 - margin,
      fit: (d: number): number => -Math.abs(d - spec.density),
      nearAbove,
      interestAt: (x: number, z: number, y: number): number => Math.min(1, nearAbove(x, z, y) / NEAR_FULL),
      /** penalty for a high surface under a spot: valleys between peaks, not perches on top of them */
      perch: (x: number, z: number): number => {
        const w = 1.2 * R;
        return Math.min(2, env.heightIn(x - w, x + w, z - w, z + w) / (VALLEY_SPANS * S));
      },
    };
  }

  /** would the hop p -> (x, z) cross an earlier hop, or pass close to an earlier ring? (a path that crosses itself is hard to read) */
  private crossesCourse(p: { x: number; z: number }, x: number, z: number, R: number, S: number): boolean {
    const pts = [this.start, ...this.rings];
    for (let i = 0; i + 2 < pts.length; i++) {
      if (segmentsCross(p.x, p.z, x, z, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z)) return true;
    }
    for (let i = 0; i + 1 < this.rings.length; i++) {
      if (brushes(this.rings[i], p, x, z, R, S)) return true;
    }
    return false;
  }

  /** place the next ring with the data the env sees now, all at once; null when the course is done */
  next(env: CourseEnv): Ring | null {
    const it = this.steps(env);
    let r = it.next();
    while (!r.done) r = it.next();
    return r.value;
  }

  /** scan for tall spots a cell at a time (cells of 1.5 spans, coarser far out), pausing every few cells */
  private *scan(env: CourseEnv, x: number, z: number, r: number, S: number): Generator<void, { x: number; z: number; h: number }[], void> {
    const out: { x: number; z: number; h: number }[] = [];
    const c = Math.max(1.5 * S, r / 18);
    const n = Math.ceil(r / c);
    let count = 0;
    for (let i = -n; i <= n; i++)
      for (let j = -n; j <= n; j++) {
        const cx = x + i * c;
        const cz = z + j * c;
        if (Math.hypot(cx - x, cz - z) > r) continue;
        const p = env.peakIn!(cx - c / 2, cx + c / 2, cz - c / 2, cz + c / 2);
        if (p && p.h >= PEAK_MIN_SPANS * S) out.push(p);
        if (++count % 4 === 0) yield; // a query can be ~1 ms on dense profile data
      }
    return out;
  }

  /**
   * The same as next(), as steps: it pauses (yields) every few area queries, so a
   * caller can spread one ring's placement over several frames. Only one at a time.
   */
  *steps(env: CourseEnv): Generator<void, Ring | null, void> {
    const spec = this.spec;
    if (this.done || this.rings.length >= spec.rings) {
      this.done = true;
      return null;
    }
    const { S, R, margin, inside, fit, nearAbove, interestAt, perch } = this.kit(env);
    const rand = this.rand;
    const prev = this.prev;
    const heading = this.heading;
    // a previous ring re-fitted since it was placed: start the hop from where it is now
    const last = this.rings[this.rings.length - 1];
    if (last) prev.y = last.y;
    const cx = (env.x0 + env.x1) / 2;
    const cz = (env.z0 + env.z1) / 2;
    let best: { x: number; y: number; z: number; h: number; score: number; extra?: number; peak?: boolean; gate?: boolean; reused?: boolean; relaxed?: "blocked" | "crosses" } | null = null;
    let scanned = 0;
    let gateCount = 0;
    // heading for the edge (two long hops ahead would leave the data): turn only towards the middle
    let toCentre = 0;
    {
      const ahead = 2 * spec.hopMax * S;
      if (!inside(prev.x + Math.sin(heading) * ahead, prev.z + Math.cos(heading) * ahead)) {
        const want = angleBetween(heading, Math.atan2(cx - prev.x, cz - prev.z));
        toCentre = want >= 0 ? 1 : -1;
      }
    }
    // candidate spots: just beside tall peaks within reach (either side), then random hops
    const spots: { x: number; z: number; nx?: number; nz?: number; gate?: boolean }[] = [];
    /** where the peaks ahead are, weighted by height: random hops lean that way */
    let pull: number | null = null;
    if ((env.peakIn || env.peaksAround) && spec.interest > 1) {
      // a wider fan than random hops use: worth a sharper turn or a shorter hop to pass a peak
      const lo = 0.5 * spec.hopMin * S;
      const hi = (spec.hopMax + 8) * S;
      const fan = Math.min((100 * Math.PI) / 180, 2 * spec.turnMax);
      const around = env.peakIn ? yield* this.scan(env, prev.x, prev.z, PULL_SPANS * S, S) : env.peaksAround!(prev.x, prev.z, PULL_SPANS * S);
      scanned = around.length;
      let px = 0;
      let pz = 0;
      for (const p of around) {
        const d = Math.hypot(p.x - prev.x, p.z - prev.z);
        if (d < lo || Math.abs(angleBetween(heading, Math.atan2(p.x - prev.x, p.z - prev.z))) > (2 * Math.PI) / 3) continue;
        // nearer and taller peaks pull harder
        px += ((p.x - prev.x) / d) * (p.h / d);
        pz += ((p.z - prev.z) / d) * (p.h / d);
      }
      if (px !== 0 || pz !== 0) pull = Math.atan2(px, pz);
      // gates: two tall peaks a ring's width (plus a few spans) apart, reachable from here;
      // the ring goes midway, facing across the gap
      const gates: { x: number; z: number; nx: number; nz: number; wall: number }[] = [];
      const tall = around.filter((p) => p.h >= GATE_MIN_SPANS * S).sort((a, b) => b.h - a.h).slice(0, 60);
      for (let a = 0; a < tall.length; a++)
        for (let b = a + 1; b < tall.length; b++) {
          const pa = tall[a], pb = tall[b];
          const gap = Math.hypot(pb.x - pa.x, pb.z - pa.z);
          if (gap < 2 * R + 1.5 * S || gap > 2 * R + 8 * S) continue;
          const gx = (pa.x + pb.x) / 2, gz = (pa.z + pb.z) / 2;
          const d = Math.hypot(gx - prev.x, gz - prev.z);
          if (d < lo || d > hi + 5 * S) continue;
          const toG = Math.atan2(gx - prev.x, gz - prev.z);
          if (Math.abs(angleBetween(heading, toG)) > fan) continue;
          // the normal across the gap, pointing away from prev; the approach must roughly face it
          let nx = -(pb.z - pa.z) / gap, nz = (pb.x - pa.x) / gap;
          if (nx * (gx - prev.x) + nz * (gz - prev.z) < 0) { nx = -nx; nz = -nz; }
          if (Math.abs(angleBetween(Math.atan2(nx, nz), toG)) > GATE_APPROACH) continue;
          gates.push({ x: gx, z: gz, nx, nz, wall: Math.min(pa.h, pb.h) });
        }
      gates.sort((g1, g2) => g2.wall - g1.wall);
      for (const g of gates.slice(0, 12)) spots.push({ x: g.x, z: g.z, nx: g.nx, nz: g.nz, gate: true });
      gateCount = gates.length;
      const reach = around
        .filter((p) => {
          const d = Math.hypot(p.x - prev.x, p.z - prev.z);
          return d >= lo && d <= hi && Math.abs(angleBetween(heading, Math.atan2(p.x - prev.x, p.z - prev.z))) <= fan;
        })
        .sort((a, b) => b.h - a.h)
        .slice(0, 16);
      for (const p of reach) {
        const d = Math.hypot(p.x - prev.x, p.z - prev.z) || 1;
        const px = -(p.z - prev.z) / d;
        const pz = (p.x - prev.x) / d;
        const off = R + 1.5 * S + rand() * S;
        spots.push({ x: p.x + px * off, z: p.z + pz * off }, { x: p.x - px * off, z: p.z - pz * off });
      }
    }
    const log: Record<string, number | string | boolean>[] = [];
    this.lastLog = log;
    /** before the cloud levels: would the ring, or the line to it, be in cloud? */
    const clouded = (p: { x: number; y: number; z: number }, x: number, y: number, z: number): boolean => {
      if (spec.cloudsOk || !env.inCloud) return false;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        if (env.inCloud(p.x + (x - p.x) * t, p.y + (y - p.y) * t, p.z + (z - p.z) * t, R + S)) return true;
      }
      return false;
    };
    const tries = spots.length + CANDIDATES;
    /** candidates over the step limit: the gentlest of them, if nothing else will do */
    const steep: { x: number; y: number; z: number; h: number; step: number; extra: number; peak: boolean; gate: boolean }[] = [];
    const stepLimit = STEP_SLACK * spec.maxStep;
    for (let k = 0; k < tries + CANDIDATES && !(best && k >= tries); k++) {
      if (k > 0) yield; // each candidate is a few dozen area queries
      let h: number;
      let x: number;
      let z: number;
      if (k < spots.length) {
        x = spots[k].x;
        z = spots[k].z;
        h = spots[k].nx !== undefined ? Math.atan2(spots[k].nx!, spots[k].nz!) : Math.atan2(x - prev.x, z - prev.z);
      } else {
        // random hops; after those, with nothing inside the data, aim back towards its middle
        if (k >= tries) h = Math.atan2(cx - prev.x, cz - prev.z) + (rand() * 2 - 1) * 0.3;
        else if (toCentre !== 0) h = heading + toCentre * rand() * spec.turnMax;
        else if (pull !== null) {
          // lean towards the peaks ahead (within the turn limit), with some spread
          const lean = Math.max(-spec.turnMax, Math.min(spec.turnMax, angleBetween(heading, pull)));
          h = heading + lean + (rand() * 2 - 1) * spec.turnMax * 0.3;
        } else h = heading + (rand() * 2 - 1) * spec.turnMax;
        const len = (spec.hopMin + (spec.hopMax - spec.hopMin) * rand()) * S;
        x = prev.x + Math.sin(h) * len;
        z = prev.z + Math.cos(h) * len;
      }
      const hop = Math.hypot(x - prev.x, z - prev.z);
      const kind = k < spots.length ? (spots[k].gate ? "gate" : "peak") : "random";
      if (!inside(x, z)) {
        log.push({ kind, reject: "outside" });
        continue;
      }
      if (this.crossesCourse(prev, x, z, R, S)) {
        log.push({ kind, reject: "crosses" });
        continue;
      }
      const lowest = ringHeight(env, spec, x, z);
      // some height change, no steeper than the level allows (unless the surface forces it)
      const rise = spec.slope * hop;
      let y = Math.max(lowest, Math.min(prev.y + rise, Math.max(prev.y - rise, lowest + rand() ** spec.liftSkew * spec.lift * S)));
      // lift the ring until the straight line from the previous one is clear
      const planned = y;
      const need = segmentNeed(env, prev, { x, y, z });
      if (need > 0) y += need * 1.001;
      if (y > ringCeiling(env, spec)) {
        log.push({ kind, reject: "ceiling" });
        continue;
      }
      // prefer tall surface close beside the ring and beside the middle of the hop, the
      // wanted density, and rings that did not have to be lifted far
      const mx = (prev.x + x) / 2;
      const mz = (prev.z + z) / 2;
      const interest = 0.6 * interestAt(x, z, y) + 0.4 * interestAt(mx, mz, (prev.y + y) / 2);
      const score = fit(env.density(x, z)) + spec.interest * (interest - perch(x, z)) - (y - planned) / (20 * S) + rand() * 0.05;
      log.push({
        kind, step: Math.abs(y - prev.y) / S, hop: hop / S, lowest: lowest / S, y: y / S, lifted: (y - planned) / S,
        near: nearAbove(x, z, y), interest, perch: perch(x, z), fit: fit(env.density(x, z)), score,
      });
      if (clouded(prev, x, y, z)) {
        log.push({ kind, reject: "cloud" });
        continue;
      }
      // no big climbs or drops from one ring to the next: over the level's step, set aside
      const step = Math.abs(y - prev.y) / S;
      if (step > spec.maxStep) {
        log.push({ kind, reject: "step" });
        steep.push({ x, y, z, h, step, extra: planned - lowest, peak: k < spots.length, gate: kind === "gate" });
        continue;
      }
      const gateBonus = kind === "gate" ? GATE_BONUS : 0;
      if (!best || score + gateBonus > best.score) best = { x, y, z, h, score: score + gateBonus, extra: planned - lowest, peak: k < spots.length, gate: kind === "gate" };
    }
    if (!best && steep.length) {
      // nothing within the step: the gentlest climb, if it is not a mountain
      const g = steep.reduce((a, b) => (b.step < a.step ? b : a));
      if (g.step <= stepLimit) best = { x: g.x, y: g.y, z: g.z, h: g.h, score: 0, extra: g.extra, peak: g.peak, gate: g.gate };
    }
    if (!best) {
      // boxed in: a short hop towards the middle, from a fan of headings (and shorter
      // hops), the gentlest climb that stays inside without crossing the course; if
      // nothing near works, an escape ring farther out in a quiet spot (quietCandidate);
      // then the rules give way one at a time: the line to the ring may be blocked (after
      // DIRECT_LEVELS), the course may cross itself, both; only then is an earlier
      // position re-used
      const mid = Math.atan2(cx - prev.x, cz - prev.z);
      const fan = (allowCross: boolean, allowBlocked = false): { x: number; y: number; z: number; h: number; step: number } | null => {
        let pick: { x: number; y: number; z: number; h: number; step: number } | null = null;
        // with peaks in between there must be room to get round them: the longer hops
        for (const len of allowBlocked ? [spec.hopMax, spec.hopMin] : [spec.hopMin, spec.hopMin * 0.6]) {
          for (const off of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6, 2.0, -2.0, 2.4, -2.4, 2.8, -2.8]) {
            const x = prev.x + Math.sin(mid + off) * len * S;
            const z = prev.z + Math.cos(mid + off) * len * S;
            if (!inside(x, z) || (!allowCross && this.crossesCourse(prev, x, z, R, S))) continue;
            // the path may cross, but a ring never stands on an earlier one
            if ([this.start, ...this.rings].some((q) => Math.hypot(q.x - x, q.z - z) < 2 * R + 2 * S)) continue;
            let y = Math.max(ringHeight(env, spec, x, z), Math.min(prev.y, ringHeight(env, spec, x, z) + spec.maxStep * S));
            const need = segmentNeed(env, prev, { x, y, z });
            if (need > 0 && allowBlocked) {
              if (!endsClear(env, prev, { x, y, z })) continue;
            } else if (need > 0) y += need * 1.001;
            if (y > ringCeiling(env, spec) || clouded(prev, x, y, z)) continue;
            const step = Math.abs(y - prev.y) / S;
            if (step <= stepLimit && (!pick || step < pick.step)) pick = { x, y, z, h: mid + off, step };
          }
        }
        return pick;
      };
      let pick = fan(false);
      let reused = false;
      let relaxed: "blocked" | "crosses" | undefined;
      if (!pick) {
        // nothing nearby will do: do not cut the level short - place the next ring
        // a bit farther out, in a quiet area: sample spots over the data and keep
        // the quietest one the step limit and the flown course allow
        const pts = [this.start, ...this.rings];
        let bestQ: ReturnType<typeof quietCandidate> = null;
        for (let q = 0; q < QUIET_TRIES; q++) {
          if (q % 8 === 7) yield; // a sample is a dozen or two area queries
          const x = env.x0 + margin + (env.x1 - env.x0 - 2 * margin) * rand();
          const z = env.z0 + margin + (env.z1 - env.z0 - 2 * margin) * rand();
          const c = quietCandidate(spec, prev, pts, env, stepLimit, x, z);
          if (!c || clouded(prev, c.x, c.y, c.z)) continue;
          // quietest wins; among near-ties, the farther one (new ground)
          if (!bestQ || c.quiet < bestQ.quiet - 0.5 || (c.quiet < bestQ.quiet + 0.5 && c.hop > bestQ.hop)) bestQ = c;
        }
        if (bestQ) log.push({ kind: "quiet", quiet: bestQ.quiet, step: bestQ.step, hop: bestQ.hop });
        pick = bestQ;
      }
      const blockedOk = spec.level > DIRECT_LEVELS;
      for (const [cross, blocked] of [[false, true], [true, false], [true, true]]) {
        if (pick || (blocked && !blockedOk)) continue;
        yield;
        pick = fan(cross, blocked);
        if (pick) log.push({ kind: "relaxed", cross, blocked });
        if (pick) relaxed = blocked && segmentNeed(env, prev, pick) > 0 ? "blocked" : "crosses";
      }
      if (!pick) {
        // nowhere new at all: never cut the level short (user) - re-use the position of
        // an earlier ring (or the start), the one used longest ago whose straight line is
        // clear with a small height change (the latest would be the ring just come from:
        // back and forth between two positions). Lifting the ring until any line is clear would not do:
        // a peak just after prev, seen over a long hop, lifts it hundreds of spans.
        let src: { x: number; y: number; z: number } | null = null;
        const at = (a: { x: number; z: number }, b: { x: number; z: number }): boolean => Math.hypot(a.x - b.x, a.z - b.z) <= 2 * R;
        const all = [this.start, ...this.rings];
        // oldest first; a position flown again since is as recent as its last use
        const earlier = all.filter((p, i) => !at(p, prev) && !all.slice(i + 1).some((q) => at(p, q)));
        for (const limit of [spec.maxStep, stepLimit]) {
          for (const p of earlier) {
            let y = Math.max(p.y, p === this.start ? ringHeight(env, spec, p.x, p.z) : 0);
            const need = segmentNeed(env, prev, { x: p.x, y, z: p.z });
            if (need > 0) y += need * 1.001;
            if (y > ringCeiling(env, spec) || Math.abs(y - prev.y) > limit * S) continue;
            src = { x: p.x, y, z: p.z };
            break;
          }
          if (src) break;
        }
        const n = this.rings.length;
        if (!src && n > 0) {
          // back the way the aircraft came: that line was clear when it was placed
          const back = n > 1 ? this.rings[n - 2] : this.start;
          src = { x: back.x, y: Math.max(back.y, ringHeight(env, spec, back.x, back.z)), z: back.z };
        }
        if (!src) {
          // the very first ring: a short hop towards the middle, level above whatever is
          // in between, and the start raised to match
          const x = Math.min(env.x1 - margin, Math.max(env.x0 + margin, prev.x + Math.sin(mid) * spec.hopMin * S));
          const z = Math.min(env.z1 - margin, Math.max(env.z0 + margin, prev.z + Math.cos(mid) * spec.hopMin * S));
          let y = Math.max(prev.y, ringHeight(env, spec, x, z));
          y = Math.max(y, pathTop(env, prev, { x, z }) + 0.5 * S);
          this.start.y = prev.y = y;
          src = { x, y, z };
        }
        src.y = Math.min(src.y, ringCeiling(env, spec));
        log.push({ kind: "reuse", step: Math.abs(src.y - prev.y) / S });
        pick = { ...src, h: Math.atan2(src.x - prev.x, src.z - prev.z), step: 0 };
        reused = true;
      }
      best = { x: pick.x, y: pick.y, z: pick.z, h: pick.h, score: 0, reused, relaxed };
    }
    // rings stand upright, facing along the flight path (a gate faces across its gap)
    const dx = best.x - prev.x;
    const dz = best.z - prev.z;
    const l = Math.hypot(dx, dz) || 1;
    const fx = best.gate ? Math.sin(best.h) : dx / l;
    const fz = best.gate ? Math.cos(best.h) : dz / l;
    const ring: Ring = {
      x: best.x, y: best.y, z: best.z, nx: fx, ny: 0, nz: fz, r: R,
      near: nearAbove(best.x, best.z, best.y), extra: best.extra ?? 0,
      why: { spots: spots.length, scanned, peak: best.peak ?? false, gates: gateCount, gate: best.gate ?? false, ...(best.reused ? { reused: true } : {}), ...(best.relaxed ? { relaxed: best.relaxed } : {}) },
    };
    if (this.rings.length === 0) this.start.yaw = Math.atan2(dx, dz);
    this.rings.push(ring);
    this.prev = { x: best.x, y: best.y, z: best.z };
    this.heading = best.h;
    if (this.rings.length >= spec.rings) this.done = true;
    return ring;
  }
}

/** A whole course at once (all rings from one env). */
export function makeCourse(spec: LevelSpec, env: CourseEnv): Course {
  const b = new CourseBuilder(spec, env);
  while (b.next(env));
  return { start: b.start, rings: b.rings };
}

/** signed smallest angle from a to b */
function angleBetween(a: number, b: number): number {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

function segmentsCross(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean {
  const o = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number): number => (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const d1 = o(cx, cz, dx, dz, ax, az);
  const d2 = o(cx, cz, dx, dz, bx, bz);
  const d3 = o(ax, az, bx, bz, cx, cz);
  const d4 = o(ax, az, bx, bz, dx, dz);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

function pointSegmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / (vx * vx + vz * vz || 1)));
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

/**
 * Did the move p0 -> p1 collect the ring? Either it passed through the ring's
 * plane within the radius plus `margin` (half the aircraft's span: a wingtip
 * through the opening, or hitting the ring itself, counts), or it came within
 * `margin` of the ring's rim (clipping it from outside). Either way round.
 */
export function crossesRing(ring: Ring, p0: [number, number, number], p1: [number, number, number], margin = 0): boolean {
  const d0 = (p0[0] - ring.x) * ring.nx + (p0[1] - ring.y) * ring.ny + (p0[2] - ring.z) * ring.nz;
  const d1 = (p1[0] - ring.x) * ring.nx + (p1[1] - ring.y) * ring.ny + (p1[2] - ring.z) * ring.nz;
  if (d0 !== d1 && !(d0 > 0 && d1 > 0) && !(d0 < 0 && d1 < 0)) {
    const t = d0 / (d0 - d1);
    const x = p0[0] + (p1[0] - p0[0]) * t - ring.x;
    const y = p0[1] + (p1[1] - p0[1]) * t - ring.y;
    const z = p0[2] + (p1[2] - p0[2]) * t - ring.z;
    if (Math.hypot(x, y, z) <= ring.r + margin) return true;
  }
  if (margin <= 0) return false;
  // the rim: distance from points along the move to the ring's circle
  for (let i = 0; i <= 4; i++) {
    const t = i / 4;
    const vx = p0[0] + (p1[0] - p0[0]) * t - ring.x;
    const vy = p0[1] + (p1[1] - p0[1]) * t - ring.y;
    const vz = p0[2] + (p1[2] - p0[2]) * t - ring.z;
    const vn = vx * ring.nx + vy * ring.ny + vz * ring.nz;
    const inPlane = Math.hypot(vx - vn * ring.nx, vy - vn * ring.ny, vz - vn * ring.nz);
    if (Math.hypot(inPlane - ring.r, vn) <= margin) return true;
  }
  return false;
}

/**
 * Where the scenery is busy: weighted sample points (m/z, RT, weight), e.g.
 * the cells of the always-resident root grids weighted by how tall they stand,
 * summed over a coarse grid and blurred, then ranked so that at() is a
 * percentile (0 emptiest .. 1 busiest). Covers the whole file without loading
 * any further tile.
 */
export class DensityMap {
  readonly nx: number;
  readonly nz: number;
  private pct: Float32Array;
  private mz0: number;
  private mz1: number;
  private rt0: number;
  private rt1: number;

  constructor(
    points: Iterable<[number, number, number]>,
    bounds: { mz0: number; mz1: number; rt0: number; rt1: number },
    nx = 96,
    nz = 48,
  ) {
    this.nx = nx;
    this.nz = nz;
    this.mz0 = bounds.mz0;
    this.mz1 = bounds.mz1;
    this.rt0 = bounds.rt0;
    this.rt1 = bounds.rt1;
    const raw = new Float32Array(nx * nz);
    for (const [mz, rt, w] of points) {
      if (!(w > 0)) continue;
      raw[this.cell(mz, rt)] += w;
    }
    // 3 x 3 blur, then rank
    const blur = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        let s = 0;
        let n = 0;
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++) {
            const ii = i + di, jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
            const k = di === 0 && dj === 0 ? 2 : 1;
            s += raw[jj * nx + ii] * k;
            n += k;
          }
        blur[j * nx + i] = s / n;
      }
    const order = Array.from(blur.keys()).sort((a, b) => blur[a] - blur[b]);
    this.pct = new Float32Array(nx * nz);
    order.forEach((cell, rank) => {
      this.pct[cell] = rank / Math.max(1, order.length - 1);
    });
  }

  private cell(mz: number, rt: number): number {
    const i = Math.min(this.nx - 1, Math.max(0, Math.floor(((mz - this.mz0) / (this.mz1 - this.mz0)) * this.nx)));
    const j = Math.min(this.nz - 1, Math.max(0, Math.floor(((rt - this.rt0) / (this.rt1 - this.rt0)) * this.nz)));
    return j * this.nx + i;
  }

  /** percentile at a data point */
  at(mz: number, rt: number): number {
    return this.pct[this.cell(mz, rt)];
  }
}
