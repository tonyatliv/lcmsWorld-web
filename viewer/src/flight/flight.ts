import { mat4 } from "gl-matrix";
import { fmtRtMin } from "../ui/format.ts";
import { FlightAudio, soundPreference } from "./audio.ts";
import { FlightRenderer, type MeshHandle } from "./draw.ts";
import { Particles, cloudFog, makeClouds, puffWorld, writeClouds, type Puff } from "./effects.ts";
import { ENVS, mixEnv, type C3, type Env } from "./env.ts";
import { cubeMesh, discMesh, finishRingMesh, heliMeshes, planeMeshes, poolMesh, torusMesh, type CraftMeshes, type V3 } from "./meshes.ts";
import {
  DEG,
  PLANE,
  PROBES,
  pieces,
  angleDiff,
  centreStick,
  chasePose,
  isGentleContact,
  keepInside,
  newBody,
  pushStick,
  rotateModel,
  stepBody,
  type Body,
  type Controls,
  type Craft,
  type Stick,
} from "./physics.ts";
import { SpriteBatch, SpriteRenderer, KIND_GLOW } from "./sprites.ts";
import { RainRenderer } from "./rain.ts";
import { GroundMarks, type GroundMark } from "./marks.ts";
import { maxInRect, withTileLookup } from "./collide.ts";
import { barrelRoll, BARREL_ROLL_S, CourseBuilder, DensityMap, GAME, crossesRing, flightCeiling, levelSpec, levelTime, type Course, type CourseEnv, type LevelSpec, type Ring, type Weather } from "./game.ts";
import { rng } from "./effects.ts";
import { surfaceY, type SurfaceCtx } from "../pick/surface.ts";
import type { FlightHooks, FlightHost, SurfaceSample } from "./types.ts";

/**
 * Secret flight mode (a seed for a game): fly a small plane or helicopter over
 * the open file's surface; touching a peak with anything but the landing gear,
 * or coming down too hard, is a crash. Time of day, clouds, particle effects
 * and synthesised sound. Loaded on demand by main.ts.
 */

const HELD = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "w", "a", "s", "d"]);
const ACTIONS = new Set(["Escape", "v", "r", "c", "p", "h", "n", "m", "t", "k", "g", "f", "+", "=", "-", "_"]);
const CAMERA_ELEVATIONS = [14 * DEG, 24 * DEG, 7 * DEG, 45 * DEG];
const CROSS_S = 60;
/** a new flight or respawn starts above the tallest surface this many seconds ahead at cruise */
const CLEAR_AHEAD_S = 6;
/** gear this far (spans) into the surface at a frame's end is a settling landing, not a crash */
const GEAR_SETTLE = 1;
/** a ring is collected when the aircraft comes within this many spans of it (half a wingspan, a little more) */
const RING_MARGIN = 0.6;
/** milliseconds per frame spent placing the next ring (the rest of the frame is the viewer's) */
const GEN_BUDGET_MS = 3;
/** rings placed ahead of the next one to fly through (real-time course) */
const RINGS_AHEAD = 2;
const RESPAWN_S = 2.5;
const MIN_SPAN = 0.0005;
const MAX_SPAN = 0.06;
const ENV_BLEND_S = 2.5;

interface Debris {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ax: number; // spin axis angle
  spin: number;
  size: number;
  rgb: C3;
  smoky: boolean;
}

interface GpuSet {
  r: FlightRenderer;
  sprites: SpriteRenderer;
  rain: RainRenderer;
  marks: GroundMarks;
  plane: Record<"body" | "spinner", MeshHandle>;
  heli: Record<"body" | "spinner" | "tail", MeshHandle>;
  cube: MeshHandle;
  disc: Record<"x" | "y" | "z", MeshHandle>;
  torus: MeshHandle;
  finishRing: MeshHandle;
  pool: MeshHandle;
}

const MESH_INFO: Record<Craft, CraftMeshes> = { plane: planeMeshes(), heli: heliMeshes() };

// collision geometry: gear points rest on the surface; airframe pieces must not touch it
const GEAR: Record<Craft, V3[]> = {
  plane: PROBES.plane.filter((p) => p.gear).map((p) => p.p),
  heli: PROBES.heli.filter((p) => p.gear).map((p) => p.p),
};
const PIECES: Record<Craft, [V3, V3][]> = { plane: pieces("plane"), heli: pieces("heli") };
const POINTS: Record<Craft, V3[]> = {
  plane: [...GEAR.plane, ...PIECES.plane.flat()],
  heli: [...GEAR.heli, ...PIECES.heli.flat()],
};

function makeGpu(gl: WebGL2RenderingContext): GpuSet {
  const r = new FlightRenderer(gl);
  const p = MESH_INFO.plane;
  const h = MESH_INFO.heli;
  return {
    r,
    sprites: new SpriteRenderer(gl),
    rain: new RainRenderer(gl),
    marks: new GroundMarks(gl),
    plane: { body: r.upload(p.body), spinner: r.upload(p.spinner) },
    heli: { body: r.upload(h.body), spinner: r.upload(h.spinner), tail: r.upload(h.tail!) },
    cube: r.upload(cubeMesh()),
    disc: { x: r.upload(discMesh("x")), y: r.upload(discMesh("y")), z: r.upload(discMesh("z")) },
    pool: r.upload(poolMesh()),
    torus: r.upload(torusMesh()),
    finishRing: r.upload(finishRingMesh()),
  };
}

/** aircraft lights in model space: colour, steady or flashing */
interface Light {
  p: V3;
  c: C3;
  mode: "steady" | "beacon" | "strobe";
}
const RED: C3 = [1, 0.15, 0.1];
const GREEN: C3 = [0.15, 1, 0.3];
const WHITE: C3 = [1, 1, 0.95];
const LIGHTS: Record<Craft, Light[]> = {
  plane: [
    { p: [0.505, 0.035, 0.1], c: RED, mode: "steady" },
    { p: [-0.505, 0.035, 0.1], c: GREEN, mode: "steady" },
    { p: [0, 0.075, -0.54], c: WHITE, mode: "steady" },
    { p: [0.5, 0.035, 0.06], c: WHITE, mode: "strobe" },
    { p: [-0.5, 0.035, 0.06], c: WHITE, mode: "strobe" },
    { p: [0, 0.225, -0.5], c: RED, mode: "beacon" },
  ],
  heli: [
    { p: [0.085, 0.06, -0.42], c: RED, mode: "steady" },
    { p: [-0.085, 0.06, -0.42], c: GREEN, mode: "steady" },
    { p: [0, 0.08, -0.665], c: WHITE, mode: "steady" },
    { p: [0, 0.16, -0.08], c: RED, mode: "beacon" },
    { p: [0, -0.125, 0.0], c: RED, mode: "beacon" },
  ],
};

export function startFlight(host: FlightHost): FlightHooks {
  const file0 = host.file();
  let gpu: GpuSet = makeGpu(host.gl);

  // world scale of the data: x = m/z * kxs, z = RT * kzs (absolute world)
  let { kxs, kzs } = scales();
  function scales(): { kxs: number; kzs: number } {
    const t = host.transform();
    return { kxs: t.kx * t.sx, kzs: t.kz * t.sz };
  }

  // the aircraft starts where the camera was looking, heading the way it looked
  const cam = host.camera;
  // sized for flying between peaks: crossing the m/z range at cruise takes about CROSS_S seconds
  const m00 = host.meta();
  let S = Math.min(MAX_SPAN, Math.max(MIN_SPAN, ((m00.mz_max - m00.mz_min) * kxs) / (PLANE.cruise * CROSS_S)));
  const tgt = host.target();
  const startY = (sampleSurface(host.surface(), tgt.mz, tgt.rt)?.y ?? 0) + 6 * S;
  const start = { x: tgt.mz * kxs, y: startY, z: tgt.rt * kzs, yaw: cam.azimuth - Math.PI };
  start.y = clearAhead(start.x, start.z, start.yaw, start.y); // not straight into a peak (user)
  let body: Body = newBody("plane", start.x, start.y, start.z, start.yaw, S);
  let camYaw = body.yaw;
  let camIdx = 0;
  let mode: "fly" | "crashed" = "fly";
  let crashT = 0;
  /** ring game: seconds left in which contacts settle the craft instead of crashing it */
  let safeT = 0;
  let paused = false;
  let lastMs = 0;
  let clock = 0; // simulated seconds, for light flashes
  let groundY = 0; // surface under the aircraft centre (for the shadow)
  let rawUnder = 0;
  let lastControls: Controls = { up: 0, turn: 0, throttle: 0, strafe: 0 };
  const debris: Debris[] = [];
  let wreck: { x: number; y: number; z: number } | null = null;
  const history: { x: number; y: number; z: number; yaw: number }[] = [];
  let historyT = 0;
  const stats = { time: 0, dist: 0, crashes: 0, landings: 0 };
  const held = new Set<string>();

  // ---- the ring game (G) ----
  interface GameState {
    level: number;
    spec: LevelSpec;
    /** places rings one at a time, just ahead, from the data loaded then */
    builder: CourseBuilder;
    /** the ring being placed, a few milliseconds per frame (null: none under way) */
    pending: Generator<void, Ring | null, void> | null;
    /** the builder's start and rings so far (the same array: it grows as rings are placed) */
    course: Course;
    next: number;
    timeLeft: number;
    /** crashes this level (GAME.maxCrashes fails it) */
    crashes: number;
    phase: "countdown" | "play" | "complete" | "timeup";
    phaseT: number;
    score: number;
    lastTick: number;
    seed: number;
  }
  let game: GameState | null = null;
  /** ring placement cost, for the debug read-out: the most time in one frame, frames used, rings placed */
  const genStats = { maxFrameMs: 0, frames: 0, rings: 0, totalMs: 0, maxRingMs: 0, ringMs: 0 };
  let density: DensityMap | null = null;

  // ---- time of day, weather, clouds, effects, sound ----
  // start at the setting sun: it is the one worth looking at (N cycles the rest);
  // game levels set their own sky and weather (levelTheme in game.ts)
  let envIdx = 1;
  let envFrom: Env = ENVS[1];
  let envT = 1;
  let env: Env = ENVS[1];
  let weather: Weather = "clear";
  /** seconds since the last lightning flash (big: none yet) and time until the next */
  let flashAge = 99;
  let nextBolt = 6;
  /** current 0..1 lightning brightness (drawn; also lifts the mesh/sprite ambient) */
  let flash = 0;

  /** fade to one of the ENVS presets by name (used by the level themes) */
  function applySky(name: string): void {
    const ti = ENVS.findIndex((e) => e.name === name);
    if (ti >= 0 && ti !== envIdx) {
      envFrom = env;
      envIdx = ti;
      envT = 0;
    }
  }
  const m0 = host.meta();
  const puffs: Puff[] = makeClouds(m0.mz_min, m0.mz_max, m0.rt_min, m0.rt_max, Math.floor(m0.mz_max * 7 + m0.rt_max * 13));
  let cloudsOn = true;
  let smokeOn = false;
  const particles = new Particles();
  const emitAcc = new Map<string, number>();
  const alphaBatch = new SpriteBatch(1024);
  const glowBatch = new SpriteBatch(256);
  let audio: FlightAudio | null = null;
  try {
    audio = new FlightAudio(soundPreference());
  } catch {
    audio = null; // no Web Audio here: fly silently
  }

  // ---- HUD: small panels at the edges, the middle of the view kept clear ----
  const PANEL =
    "position:absolute;z-index:7;pointer-events:none;color:#f8f9fa;background:rgba(12,18,28,.62);" +
    "border:1px solid rgba(255,255,255,.14);border-radius:10px;box-shadow:0 2px 10px rgba(0,0,0,.25);" +
    "font:600 12px/1.35 system-ui,sans-serif;letter-spacing:.02em;backdrop-filter:blur(2px)";
  const el = (id: string, css: string): HTMLDivElement => {
    const d = document.createElement("div");
    d.id = id;
    d.style.cssText = css;
    return d;
  };
  /** top left: level / ring / score in the game; the aircraft in free flight */
  const hud = el("flight-hud", PANEL + ";left:10px;top:10px;padding:7px 11px;white-space:pre;font:600 12px/1.35 ui-monospace,monospace");
  /** top right: the game clock */
  const timer = el("flight-timer", PANEL + ";right:10px;top:10px;padding:5px 12px;font:700 26px/1.1 ui-monospace,monospace;white-space:pre;display:none");
  /** bottom left: instruments */
  const inst = el("flight-inst", PANEL + ";left:10px;bottom:10px;padding:6px 11px;font:600 12px/1.4 ui-monospace,monospace;white-space:pre");
  /** bottom right: the help hint */
  const hint = el("flight-hint", PANEL + ";right:10px;bottom:10px;padding:4px 9px;font:500 11px/1.3 system-ui,sans-serif;opacity:.8");
  hint.textContent = "H  help";
  /** F: performance read-out (frame rate, where the time goes), under the clock */
  const perfEl = el("flight-perf", PANEL + ";right:10px;top:58px;padding:6px 10px;font:500 11px/1.45 ui-monospace,monospace;white-space:pre;display:none");
  let perfOn = false;
  /** smoothed (exponential) frame interval and JavaScript times, ms */
  const perf = { frame: 16.7, step: 0, draw: 0, lastAt: 0 };
  const ema = (a: number, b: number): number => a + (b - a) * 0.1;
  /** the help card, centred, only while H is on */
  const help = el("flight-help", PANEL + ";left:50%;top:50%;transform:translate(-50%,-50%);padding:14px 18px;font:500 13px/1.6 system-ui,sans-serif;white-space:pre;display:none");
  const msg = el(
    "flight-msg",
    "position:absolute;left:50%;top:30%;transform:translate(-50%,-50%);z-index:7;pointer-events:none;" +
      "font:700 20px/1.3 system-ui,sans-serif;color:#fff;text-shadow:0 1px 5px #000,0 0 2px #000;text-align:center;" +
      "white-space:pre;transition:opacity .4s",
  );
  const fogEl = el("flight-fog", "position:absolute;inset:0;z-index:6;pointer-events:none;opacity:0");
  const arrow = el(
    "flight-arrow",
    "position:absolute;z-index:7;pointer-events:none;font:700 34px/1 system-ui,sans-serif;color:#ffb703;" +
      "text-shadow:0 0 6px #000;display:none;transform-origin:50% 50%",
  );
  arrow.textContent = "\u27A4";
  host.stage.append(fogEl, hud, timer, inst, hint, help, perfEl, msg, arrow);
  // while flying, the viewer's overlays that would clutter the view are hidden (axis
  // numbers - edge numbers move too fast in flight; flight has its own ground
  // markers, see drawMarks - the orientation marker, the touch drag-mode button);
  // restored on exit
  const hidden: { el: HTMLElement; was: string }[] = [];
  for (const sel of ["#axes", "#orient", "#drag-mode"]) {
    const e = host.stage.querySelector<HTMLElement>(sel);
    if (e) {
      hidden.push({ el: e, was: e.style.visibility });
      e.style.visibility = "hidden";
    }
  }
  let msgUntil = 0;
  let showHelp = false;
  let hudT = 0;
  function say(text: string, seconds = 2.5): void {
    msg.textContent = text;
    msg.style.opacity = "1";
    msgUntil = performance.now() + seconds * 1000;
  }
  say("Flight mode\nG  ring game     H  help     Esc  back to the viewer", 3.5);

  // ---- input: flight keys and canvas pointer events never reach the orbit camera ----
  const isField = (t: EventTarget | null): boolean => {
    const el = t as HTMLElement | null;
    if (!el || !el.tagName) return false;
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable || el.closest?.('[role^="menu"]') !== null;
  };
  const keyName = (e: KeyboardEvent): string => (e.key.length === 1 ? e.key.toLowerCase() : e.key);
  const ours = (e: KeyboardEvent): string | null => {
    if (e.ctrlKey || e.metaKey || e.altKey) return null;
    if (document.querySelector(".dialog-overlay")) return null;
    if (isField(e.target)) return null;
    const k = keyName(e);
    return HELD.has(k) || ACTIONS.has(k) ? k : null;
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const k = ours(e);
    if (!k) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (HELD.has(k)) {
      held.add(k);
      return;
    }
    if (e.repeat) return;
    action(k);
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    const k = keyName(e);
    if (held.delete(k)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  // the mouse: while a button is held on the view, moving it pushes a virtual stick that
  // centres itself (Stick); the cursor is hidden and locked meanwhile, as when dragging in the
  // normal view. Letting go leaves the stick to spring back.
  const stick: Stick = { x: 0, y: 0 };
  let mouseHeld = false;
  const releaseMouse = (): void => {
    mouseHeld = false;
    if (document.pointerLockElement === host.canvas) document.exitPointerLock();
  };
  const onMouseMove = (e: PointerEvent): void => {
    if (!mouseHeld || e.pointerType === "touch") return;
    if (e.buttons === 0) releaseMouse(); // the release was missed (outside the window)
    else pushStick(stick, e.movementX, e.movementY);
  };
  const onMouseUp = (e: PointerEvent): void => {
    if (mouseHeld && (e.buttons === 0 || e.type === "pointercancel")) releaseMouse();
  };
  const onBlur = (): void => {
    held.clear();
    releaseMouse();
  };
  const onPointer = (e: Event): void => {
    if (e.target !== host.canvas) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== "pointerdown") return;
    const p = e as PointerEvent;
    if (p.pointerType === "touch" || mouseHeld) return;
    mouseHeld = true;
    host.canvas.setPointerCapture(p.pointerId); // released by the browser with the button
    if (navigator.webdriver) return; // automated browsers misreport under pointer lock (camera/input.ts)
    try {
      // older browsers return nothing, newer a promise that rejects when refused: capture alone still works
      void (host.canvas.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
    } catch {
      /* refused; capture alone still works */
    }
  };
  const capture = { capture: true } as const;
  const captureActive = { capture: true, passive: false } as const;
  window.addEventListener("keydown", onKeyDown, capture);
  window.addEventListener("keyup", onKeyUp, capture);
  window.addEventListener("blur", onBlur);
  window.addEventListener("pointerdown", onPointer, captureActive);
  window.addEventListener("wheel", onPointer, captureActive);
  window.addEventListener("dblclick", onPointer, capture);
  window.addEventListener("pointermove", onMouseMove, capture);
  window.addEventListener("pointerup", onMouseUp, capture);
  window.addEventListener("pointercancel", onMouseUp, capture);
  (document.activeElement as HTMLElement | null)?.blur?.();

  function action(k: string): void {
    switch (k) {
      case "Escape":
        stop();
        break;
      case "v":
        switchCraft();
        break;
      case "r":
        if (game) startLevel(game.level, true);
        else if (mode === "fly") respawn(false);
        break;
      case "g":
        if (game) {
          game = null;
          arrow.style.display = "none";
          weather = "clear";
          flash = 0;
          say("Free flight", 1.2);
        } else startGame();
        break;
      case "c":
        camIdx = (camIdx + 1) % CAMERA_ELEVATIONS.length;
        break;
      case "p":
        paused = !paused;
        audio?.pause(paused);
        say(paused ? "Paused" : "", paused ? 1e6 : 0.01);
        break;
      case "f":
        perfOn = !perfOn;
        perfEl.style.display = perfOn ? "block" : "none";
        hudT = 0;
        break;
      case "h":
        showHelp = !showHelp;
        hudT = 0;
        break;
      case "n":
        envFrom = env;
        envIdx = (envIdx + 1) % ENVS.length;
        envT = 0;
        say(ENVS[envIdx].name, 1.2);
        break;
      case "m":
        if (audio) {
          audio.setOn(!audio.on);
          say(audio.on ? "Sound on" : "Sound off", 1);
        } else say("No sound in this browser", 1.5);
        break;
      case "t":
        smokeOn = !smokeOn;
        say(smokeOn ? "Smoke on" : "Smoke off", 1);
        break;
      case "k":
        cloudsOn = !cloudsOn;
        say(cloudsOn ? "Clouds on" : "Clouds off", 1);
        break;
      case "+":
      case "=":
        resize(1.25);
        break;
      case "-":
      case "_":
        resize(0.8);
        break;
    }
  }

  function resize(f: number): void {
    const next = Math.min(MAX_SPAN, Math.max(MIN_SPAN, S * f));
    const r = next / S;
    if (r === 1) return;
    S = next;
    body.speed *= r;
    body.vx *= r;
    body.vy *= r;
    body.vz *= r;
    say(`Size ${S < 0.01 ? S.toPrecision(2) : S.toFixed(3)}`, 1);
  }

  function switchCraft(): void {
    const craft: Craft = body.craft === "plane" ? "heli" : "plane";
    const next = newBody(craft, body.x, body.y, body.z, body.yaw, S);
    if (craft === "heli") {
      next.vx = body.vx * 0.3;
      next.vz = body.vz * 0.3;
    } else if (body.grounded) {
      next.speed = 0;
      next.throttle = 0;
      next.grounded = true;
    }
    body = next;
    say(craft === "plane" ? "Plane" : "Helicopter", 1.2);
  }

  function controls(): Controls {
    const ax = (a: string, b: string): number => (held.has(a) ? 1 : 0) - (held.has(b) ? 1 : 0);
    const keys = { up: ax("ArrowUp", "ArrowDown"), turn: ax("ArrowRight", "ArrowLeft"), throttle: ax("w", "s"), strafe: ax("d", "a") };
    // a key held takes its axis over from the mouse
    return {
      up: keys.up || stick.y,
      turn: keys.turn || stick.x,
      throttle: keys.throttle,
      strafe: keys.strafe,
    };
  }

  function sampleSurface(f: ((mz: number, rt: number) => SurfaceSample | null) | null, mz: number, rt: number): SurfaceSample | null {
    return f ? f(mz, rt) : null;
  }

  /** the barrel roll after a level: seconds into it (Infinity: none) and which way */
  let trickT = Infinity;
  let trickDir = 1;
  /** the roll the aircraft is drawn with; flying, collisions and the camera use body.roll */
  const drawnRoll = (): number => body.roll + trickDir * barrelRoll(trickT);

  /** a model-space point (span units) of the aircraft as drawn (lights, smoke), in absolute world */
  function worldOf(p: V3): V3 {
    const r = rotateModel(trickT < BARREL_ROLL_S ? { ...body, roll: drawnRoll() } : body, p[0] * S, p[1] * S, p[2] * S);
    return [body.x + r[0], body.y + r[1], body.z + r[2]];
  }

  // ---- collisions ----
  /** world positions of the collision points (gear points, then piece end points) for a body state */
  function probeWorld(b: Body, out: Float64Array): void {
    const pts = POINTS[b.craft];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const r = rotateModel(b, p[0] * S, p[1] * S, p[2] * S);
      out[i * 3] = b.x + r[0];
      out[i * 3 + 1] = b.y + r[1];
      out[i * 3 + 2] = b.z + r[2];
    }
  }
  let before = new Float64Array(POINTS.plane.length * 3);
  /** set once the frame's collision sweep has its start positions */
  let sweepStarted = false;
  let after = new Float64Array(POINTS.plane.length * 3);

  interface Contact {
    pen: number; // deepest penetration (world, > 0 touching)
    gearPen: number; // deepest gear penetration (may be negative: the gap)
    bodyHit: boolean;
    mz: number;
    rt: number;
    raw: number;
  }

  function contacts(): Contact {
    const craft = body.craft;
    const surf = host.surface();
    const ctx0 = host.surfaceCtx();
    const ctx = ctx0 ? withTileLookup(ctx0) : null;
    const res: Contact = { pen: -Infinity, gearPen: -Infinity, bodyHit: false, mz: 0, rt: 0, raw: 0 };
    // gear: points (they may rest on the surface)
    const G = GEAR[craft].length;
    for (let i = 0; i < G; i++) {
      const mz = after[i * 3] / kxs;
      const rt = after[i * 3 + 2] / kzs;
      const hit = sampleSurface(surf, mz, rt);
      const pen = Math.max(0, hit?.y ?? 0) - after[i * 3 + 1];
      res.gearPen = Math.max(res.gearPen, pen);
      if (pen > res.pen) Object.assign(res, { pen, mz, rt, raw: hit?.raw ?? 0 });
    }
    // airframe: the tallest surface anywhere in the rectangle each piece swept this step,
    // against the piece's lowest point
    const n = PIECES[craft].length;
    for (let k = 0; k < n; k++) {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, low = Infinity;
      for (const arr of [before, after])
        for (const j of [G + 2 * k, G + 2 * k + 1]) {
          const x = arr[j * 3], y = arr[j * 3 + 1], z = arr[j * 3 + 2];
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (z < z0) z0 = z;
          if (z > z1) z1 = z;
          if (y < low) low = y;
        }
      const hit = ctx ? maxInRect(ctx, x0 / kxs, x1 / kxs, z0 / kzs, z1 / kzs) : null;
      const pen = Math.max(0, hit?.y ?? 0) - low;
      if (pen > 0) res.bodyHit = true;
      if (pen > res.pen) Object.assign(res, { pen, mz: hit?.mz ?? x0 / kxs, rt: hit?.rt ?? z0 / kzs, raw: hit?.raw ?? 0 });
    }
    const c = sampleSurface(surf, body.x / kxs, body.z / kzs);
    groundY = Math.max(0, c?.y ?? 0);
    rawUnder = c?.raw ?? 0;
    return res;
  }

  function crash(c: Contact): void {
    mode = "crashed";
    crashT = 0;
    const counted = !game || game.phase === "play"; // after a level is complete, crashes are free
    if (counted) stats.crashes++;
    const what = c.raw > 0 ? `a peak at m/z ${c.mz.toFixed(4)}, ${fmtRtMin(c.rt)} min (intensity ${c.raw.toExponential(2)})` : "the ground";
    if (game && game.phase === "play") {
      game.crashes++;
      if (game.crashes >= GAME.maxCrashes) {
        game.phase = "timeup";
        game.phaseT = 0;
        audio?.fail();
        say(`Level failed: ${GAME.maxCrashes} crashes\nR: retry now`, GAME.between);
      } else say(`Crashed into ${what}\n${GAME.maxCrashes - game.crashes} left`, RESPAWN_S);
    } else if (counted) say(`Crashed into ${what}`, RESPAWN_S);
    audio?.crash();
    const palette: C3[] =
      body.craft === "plane"
        ? [[1, 0.77, 0.24], [0.95, 0.95, 0.95], [0.84, 0.16, 0.16], [0.17, 0.18, 0.2]]
        : [[0.84, 0.16, 0.16], [0.95, 0.95, 0.95], [0.17, 0.18, 0.2], [0.09, 0.2, 0.29]];
    for (let i = 0; i < 30; i++) {
      const a = Math.random() * 2 * Math.PI;
      const sp = (1 + Math.random() * 4) * S;
      debris.push({
        x: body.x,
        y: body.y,
        z: body.z,
        vx: body.vx * 0.25 + Math.cos(a) * sp,
        vy: (2 + Math.random() * 5) * S,
        vz: body.vz * 0.25 + Math.sin(a) * sp,
        ax: Math.random() * Math.PI,
        spin: Math.random() * 10,
        size: (0.03 + Math.random() * 0.07) * S,
        rgb: palette[i % palette.length],
        smoky: i % 5 === 0,
      });
    }
    // fireball, sparks, and a flash
    for (let i = 0; i < 60; i++) {
      const th = Math.random() * 2 * Math.PI;
      const ph = Math.acos(Math.random() * 2 - 1);
      const sp = (0.5 + Math.random() * 2.5) * S;
      particles.emit({
        x: body.x, y: body.y, z: body.z,
        vx: Math.sin(ph) * Math.cos(th) * sp, vy: Math.abs(Math.cos(ph)) * sp, vz: Math.sin(ph) * Math.sin(th) * sp,
        life: 0.5 + Math.random() * 0.7, s0: 0.25 * S, s1: (0.8 + Math.random() * 0.8) * S,
        c0: [1, 0.92, 0.6], c1: [0.85, 0.2, 0.04], a: 0.9, glow: true, drag: 2.5, lift: 1.5 * S,
      });
    }
    for (let i = 0; i < 40; i++) {
      const th = Math.random() * 2 * Math.PI;
      const sp = (3 + Math.random() * 6) * S;
      particles.emit({
        x: body.x, y: body.y, z: body.z,
        vx: Math.cos(th) * sp, vy: (2 + Math.random() * 5) * S, vz: Math.sin(th) * sp,
        life: 0.6 + Math.random() * 0.6, s0: 0.06 * S, s1: 0.02 * S,
        c0: [1, 0.95, 0.7], c1: [1, 0.4, 0.1], a: 1, glow: true, drag: 0.5, lift: -12 * S,
      });
    }
    particles.emit({
      x: body.x, y: body.y, z: body.z, vx: 0, vy: 0, vz: 0,
      life: 0.25, s0: 2.5 * S, s1: 4 * S, c0: [1, 1, 0.9], c1: [1, 0.7, 0.3], a: 1, glow: true, drag: 0, lift: 0,
    });
    wreck = { x: body.x, y: Math.max(groundY, 0), z: body.z };
  }

  /**
   * A starting height no lower than `y` with the straight, level path ahead
   * clear: above the tallest surface (cell maxima, never lower than finer
   * tiles will show) in a corridor CLEAR_AHEAD_S seconds long at cruise, so a
   * new flight or a respawn does not fly straight into a peak.
   */
  function clearAhead(x: number, z: number, yaw: number, y: number): number {
    const ctx = rootsCtx(); // drawn tiles and the always-resident roots
    if (!ctx) return y;
    const len = PLANE.cruise * CLEAR_AHEAD_S * S;
    const half = 3 * S; // a wingspan and a half each side: room for a gentle turn
    let top = -Infinity;
    for (let d = 0; d <= len; d += 1.5 * S) {
      const cx = x + Math.sin(yaw) * d;
      const cz = z + Math.cos(yaw) * d;
      const hit = maxInRect(ctx, (cx - half) / kxs, (cx + half) / kxs, (cz - half) / kzs, (cz + half) / kzs, true);
      if (hit && hit.y > top) top = hit.y;
    }
    return Number.isFinite(top) ? Math.max(y, top + 3 * S) : y;
  }

  /** back into the air: a few seconds back along the path (after a crash), level, above the surface */
  function respawn(afterCrash: boolean): void {
    if (game && afterCrash) {
      // back at the last ring passed (or the start), facing the next
      const g = game;
      const rings = g.course.rings;
      const from = g.next > 0 ? rings[g.next - 1] : g.course.start;
      const to = rings[Math.min(g.next, rings.length - 1)];
      const yaw = g.next < rings.length ? Math.atan2(to.x - from.x, to.z - from.z) : body.yaw;
      body = newBody(body.craft, from.x, from.y, from.z, yaw, S);
      camYaw = yaw;
      history.length = 0;
      mode = "fly";
      safeT = GAME.safeStart;
      return;
    }
    const back = afterCrash ? history[Math.max(0, history.length - 9)] : undefined;
    const p = back ?? (afterCrash ? start : { x: body.x, y: body.y, z: body.z, yaw: body.yaw });
    const surf = sampleSurface(host.surface(), p.x / kxs, p.z / kzs);
    const y = clearAhead(p.x, p.z, p.yaw, Math.max(p.y, (surf?.y ?? 0) + 4 * S, 3 * S));
    body = newBody(body.craft, p.x, y, p.z, p.yaw, S);
    camYaw = body.yaw;
    history.length = 0;
    historyT = 0;
    mode = "fly";
  }

  // ---- the ring game ----
  function rootsCtx(): SurfaceCtx | null {
    const ctx = host.surfaceCtx();
    if (!ctx) return null;
    // the finest drawn tile where there is one, else the (always resident) roots;
    // with a lookup grid, as a ring's placement makes ~1000 area queries
    const roots: number[] = [];
    for (let i = 0; i < ctx.tidx.rootCount; i++) roots.push(i);
    return withTileLookup({ ...ctx, drawList: [...ctx.drawList, ...roots] });
  }

  /**
   * Tall spots near (x, z), from the surface as loaded now (the tiles around the
   * aircraft are the fine ones): the tallest point of each cell (1.5 spans, coarser further out) within
   * r, where it stands at least 4 spans. World x, z, height.
   */
  function scanPeaks(ctx: SurfaceCtx, x: number, z: number, r: number): { x: number; z: number; h: number }[] {
    const out: { x: number; z: number; h: number }[] = [];
    // 1.5-span cells; coarser for a long look ahead (keeps it to ~1000 area queries)
    const c = Math.max(1.5 * S, r / 18);
    const n = Math.ceil(r / c);
    for (let i = -n; i <= n; i++)
      for (let j = -n; j <= n; j++) {
        const cx = x + i * c;
        const cz = z + j * c;
        if (Math.hypot(cx - x, cz - z) > r) continue;
        const hit = maxInRect(ctx, (cx - c / 2) / kxs, (cx + c / 2) / kxs, (cz - c / 2) / kzs, (cz + c / 2) / kzs);
        if (hit && hit.y >= 4 * S) out.push({ x: hit.mz * kxs, z: hit.rt * kzs, h: hit.y });
      }
    return out;
  }

  /** tall spots over the whole file from the root grids (cells >= 5 spans tall): world x, z, height */
  function overviewPeaks(ctx: SurfaceCtx): { x: number; z: number; h: number }[] {
    const m = host.meta();
    const { tidx } = ctx;
    const out: { x: number; z: number; h: number }[] = [];
    for (let t = 0; t < tidx.rootCount; t++) {
      const e = ctx.cache.get(t);
      const plane = e?.kind === "grid" ? e.cpu?.plane : undefined;
      const rowRt = e?.cpu?.rowRt;
      if (!plane || !rowRt) continue;
      const w = tidx.gridW[t];
      const h = tidx.gridH[t];
      const cell = (tidx.mzMax[t] - tidx.mzMin[t]) / w;
      for (let r = 0; r < h; r++)
        for (let c = 0; c < w; c++) {
          const y = surfaceY(plane[r * 128 + c], ctx.ui, m.intensity_max);
          if (y >= 5 * S) out.push({ x: (tidx.mzMin[t] + (c + 0.5) * cell) * kxs, z: (tidx.rtMin[t] + rowRt[r]) * kzs, h: y });
        }
    }
    return out;
  }

  function courseEnv(seed: number, withPeaks = false, withOverview = false): CourseEnv | null {
    const ctx = rootsCtx();
    if (!ctx) return null;
    const m = host.meta();
    const maxH = host.maxHeight();
    if (!density) density = densityFromRoots(ctx, maxH);
    const dm = density;
    return {
      x0: m.mz_min * kxs,
      x1: m.mz_max * kxs,
      z0: m.rt_min * kzs,
      z1: m.rt_max * kzs,
      S,
      maxH,
      // placement: whole grid cells (never lower than finer tiles will show), so rings stay clear as detail loads
      heightIn: (xa, xb, za, zb) => Math.max(0, maxInRect(ctx, xa / kxs, xb / kxs, za / kzs, zb / kzs, true)?.y ?? 0),
      density: (x, z) => dm.at(x / kxs, z / kzs),
      rand: rng(seed),
      peakIn: withPeaks
        ? (xa, xb, za, zb) => {
            const hit = maxInRect(ctx, xa / kxs, xb / kxs, za / kzs, zb / kzs);
            return hit ? { x: hit.mz * kxs, z: hit.rt * kzs, h: hit.y } : null;
          }
        : undefined,
      overview: withOverview ? overviewPeaks(ctx) : undefined,
    };
  }

  /** busy scenery: every root grid cell that stands at least 5 % of the tallest possible peak, weighted by its height */
  function densityFromRoots(ctx: SurfaceCtx, maxH: number): DensityMap {
    const m = host.meta();
    const { tidx } = ctx;
    const pts: [number, number, number][] = [];
    for (let t = 0; t < tidx.rootCount; t++) {
      const e = ctx.cache.get(t);
      const plane = e?.kind === "grid" ? e.cpu?.plane : undefined;
      const rowRt = e?.cpu?.rowRt;
      if (!plane || !rowRt) continue;
      const w = tidx.gridW[t];
      const h = tidx.gridH[t];
      const cell = (tidx.mzMax[t] - tidx.mzMin[t]) / w;
      for (let r = 0; r < h; r++)
        for (let c = 0; c < w; c++) {
          const f = maxH > 0 ? surfaceY(plane[r * 128 + c], ctx.ui, m.intensity_max) / maxH : 0;
          if (f > 0.05) pts.push([tidx.mzMin[t] + (c + 0.5) * cell, tidx.rtMin[t] + rowRt[r], f]);
        }
    }
    return new DensityMap(pts, { mz0: m.mz_min, mz1: m.mz_max, rt0: m.rt_min, rt1: m.rt_max });
  }

  /**
   * Move clouds clear of the hop a -> b: any puff within reach of the line rises until
   * its bottom is a few spans above the higher end of the hop (and the ring's top).
   * They drift there (see step), so nothing jumps.
   */
  function clearClouds(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number; r?: number }): void {
    const maxH = host.maxHeight();
    if (!(maxH > 0)) return;
    const R = b.r ?? 2 * S;
    const top = Math.max(a.y, b.y) + R + 3 * S;
    for (const p of puffs) {
      const [px, py, pz] = puffWorld(p, kxs, kzs, maxH);
      // distance from the puff centre to the segment
      const vx = b.x - a.x, vy = b.y - a.y, vz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy + (pz - a.z) * vz) / (vx * vx + vy * vy + vz * vz || 1)));
      const d = Math.hypot(px - (a.x + vx * t), py - (a.y + vy * t), pz - (a.z + vz * t));
      if (d > p.r * 1.3 + R + 2 * S) continue;
      const want = (top + p.r * 1.3) / maxH;
      if (want > (p.hfTarget ?? p.hf)) p.hfTarget = want;
    }
  }

  function startGame(): void {
    density = null; // heights depend on the current settings
    startLevel(1, false);
  }

  /** build (or, for a retry, rebuild the same) course and put the aircraft at its start */
  function startLevel(level: number, retry: boolean): void {
    const seed = retry && game ? game.seed : Math.floor(Math.random() * 2 ** 31);
    const env = courseEnv(seed, true, true);
    if (!env) {
      say("The data is not ready yet", 1.5);
      return;
    }
    const spec = levelSpec(level);
    // each level keeps its own sky and weather: level 1 bright day, rain and
    // storms only later (levelTheme in game.ts)
    applySky(spec.time);
    weather = spec.weather;
    flashAge = 99;
    flash = 0;
    nextBolt = weather === "storm" ? 1.5 + Math.random() * 4 : 10;
    // a retry flies the rings placed so far again (the builder carries on from them)
    const builder = retry && game && game.level === level ? game.builder : new CourseBuilder(spec, env);
    const course: Course = { start: builder.start, rings: builder.rings };
    // the first ring at once, so it is in view from the start of the countdown
    if (builder.rings.length === 0) {
      const first = builder.next(env);
      if (first && !spec.cloudsOk) clearClouds(builder.start, first);
    }
    // start level with the first ring (the straight line to it is clear at either height)
    if (builder.rings[0]) {
      const r0 = builder.rings[0];
      builder.start.y = Math.max(builder.start.y, r0.y);
      // facing it on levels 1-2; later the start is turned a little away, but the ring
      // stays well on screen (up to 20 degrees off; the view is ~35 degrees each side)
      const off = level <= 2 ? 0 : (Math.min(20, 5 * (level - 2)) * Math.PI) / 180;
      const side = rng(seed + 7)() < 0.5 ? -1 : 1;
      builder.start.yaw = Math.atan2(r0.x - builder.start.x, r0.z - builder.start.z) + side * off;
    }
    const score = game ? (retry ? game.score - scoreThisLevel() : game.score) : 0;
    game = {
      level,
      spec,
      builder,
      course,
      pending: null,
      next: 0,
      timeLeft: levelTime(level),
      crashes: 0,
      phase: "countdown",
      phaseT: 0,
      score,
      lastTick: Math.ceil(levelTime(level)),
      seed,
    };
    levelScore = 0;
    const st = course.start;
    const craft = body.craft;
    body = newBody(craft, st.x, st.y, st.z, st.yaw, S);
    trickT = Infinity;
    stick.x = stick.y = 0;
    camYaw = st.yaw;
    mode = "fly";
    debris.length = 0;
    wreck = null;
    history.length = 0;
    safeT = GAME.safeStart; // the countdown flies too: no crash from the start position
    say(`Level ${level}\n${spec.rings} rings, ${levelTime(level)} s`, GAME.countdown - 0.2);
  }

  let levelScore = 0;
  /** the level's ring count (fewer if its course was boxed in) */
  function ringTotal(g: GameState): number {
    return g.builder.done ? g.course.rings.length : g.spec.rings;
  }
  function scoreThisLevel(): number {
    return levelScore;
  }

  function ringPassed(): void {
    const g = game!;
    const ring = g.course.rings[g.next];
    g.next++;
    g.score += GAME.ringScore;
    levelScore += GAME.ringScore;
    audio?.ding(g.next);
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * 2 * Math.PI;
      // a point on the ring, moving outwards in its plane
      const ux = -ring.nz, uz = ring.nx; // horizontal in-plane axis
      const ox = Math.cos(a) * ux, oy = Math.sin(a), oz = Math.cos(a) * uz;
      particles.emit({
        x: ring.x + ox * ring.r, y: ring.y + oy * ring.r, z: ring.z + oz * ring.r,
        vx: ox * 2 * S, vy: oy * 2 * S, vz: oz * 2 * S,
        life: 0.6, s0: 0.18 * S, s1: 0.04 * S, c0: [1, 0.95, 0.6], c1: [1, 0.6, 0.1], a: 1, glow: true, drag: 1.5, lift: 0,
      });
    }
    if (g.next >= g.course.rings.length && g.builder.done) {
      const bonus = Math.round(Math.max(0, g.timeLeft) * GAME.timeBonus * g.level);
      g.score += bonus;
      levelScore += bonus;
      g.phase = "complete";
      g.phaseT = 0;
      // a victory roll, the way the aircraft is banked; drawn only, so it stays under control
      if (!body.grounded) {
        trickT = 0;
        trickDir = body.roll < 0 ? -1 : 1;
      }
      audio?.fanfare();
      say(`Level ${g.level} complete!\n${g.timeLeft.toFixed(1)} s left, bonus ${bonus}`, GAME.between);
    }
  }

  function gameStep(dt: number): void {
    const g = game!;
    g.phaseT += dt;
    if (g.phase === "countdown") {
      const before = Math.ceil(GAME.countdown - (g.phaseT - dt));
      const now = Math.ceil(GAME.countdown - g.phaseT);
      if (now !== before && now > 0 && g.phaseT > 0.4) {
        say(String(now), 0.8);
        audio?.count(false);
      }
      if (g.phaseT >= GAME.countdown) {
        g.phase = "play";
        g.phaseT = 0;
        safeT = GAME.safeStart;
        say("GO!", 0.8);
        audio?.count(true);
      }
    } else if (g.phase === "play") {
      g.timeLeft -= dt;
      const sec = Math.ceil(g.timeLeft);
      if (sec < g.lastTick) {
        g.lastTick = sec;
        if (sec <= 10 && sec > 0) audio?.tick(sec <= 3);
      }
      if (g.timeLeft <= 0) {
        g.timeLeft = 0;
        g.phase = "timeup";
        g.phaseT = 0;
        audio?.fail();
        say(`Time up! ${g.next} of ${ringTotal(g)} rings\nR: retry now`, GAME.between);
      }
    } else if (g.phaseT >= GAME.between) {
      if (g.phase === "complete") startLevel(g.level + 1, false);
      else startLevel(g.level, true);
      return;
    }
    // real-time course: place rings just ahead (the next two), from the tiles loaded now.
    // Placing one is ~1000 area queries, so it runs a few milliseconds a frame (a
    // stutter on passing a ring otherwise); the ring is two ahead, so that is in time.
    if (!g.pending && !g.builder.done && g.course.rings.length < g.next + RINGS_AHEAD) {
      const env = courseEnv(1, true);
      if (env) g.pending = g.builder.steps(env);
    }
    if (g.pending) {
      const t0 = performance.now();
      let r = g.pending.next();
      while (!r.done && performance.now() - t0 < GEN_BUDGET_MS) r = g.pending.next();
      const spent = performance.now() - t0;
      genStats.maxFrameMs = Math.max(genStats.maxFrameMs, spent);
      genStats.frames++;
      genStats.totalMs += spent;
      genStats.ringMs += spent;
      const ring = r.done ? r.value : null;
      if (r.done) {
        g.pending = null;
        genStats.rings++;
        genStats.maxRingMs = Math.max(genStats.maxRingMs, genStats.ringMs);
        genStats.ringMs = 0;
      }
      if (ring) {
        // before the cloud levels, clouds drift up out of the way of the new hop
        if (!g.spec.cloudsOk) {
          const n = g.course.rings.length;
          clearClouds(n > 1 ? g.course.rings[n - 2] : g.course.start, ring);
        }
      }
    }
    // rings never move once placed: placement uses whole grid cells, so finer tiles
    // can only show more room under a ring, never a peak through it (user: a ring
    // jumping up as you approach it is unfair)
  }

  /** rings (the next three), guide dots, a beacon over the next ring, and the direction arrow */
  function drawGame(vp: Float32Array, ox: number, oz: number): void {
    const g = game!;
    const rings = g.course.rings;
    const r = gpu.r;
    const pulse = 1 + 0.04 * Math.sin(clock * 6);
    const last = Math.min(rings.length - 1, g.next + 2);
    for (let i = last; i >= g.next; i--) {
      const ring = rings[i];
      mat4.fromTranslation(M, [ring.x - ox, ring.y, ring.z - oz]);
      mat4.rotateY(M, M, Math.atan2(ring.nx, ring.nz));
      mat4.rotateX(M, M, -Math.asin(Math.max(-1, Math.min(1, ring.ny))));
      const k = ring.r * (i === g.next ? pulse : 1);
      mat4.scale(M, M, [k, k, k]);
      if (i === ringTotal(g) - 1) {
        // the last ring of the level: chequered (unlit, so it shows as well at night)
        r.draw(gpu.finishRing, M, { lit: false, alpha: i === g.next ? 1 : i === g.next + 1 ? 0.3 : 0.15, solid: true });
      } else if (i === g.next) {
        r.draw(gpu.torus, M, { tint: [1, 0.72, 0.12] });
        mat4.scale(M, M, [1.02, 1.02, 1.6]);
        r.draw(gpu.torus, M, { tint: [1, 0.55, 0.05], lit: false, alpha: 0.35 + 0.65 * env.lights * 0.5, additive: true });
      } else {
        r.draw(gpu.torus, M, { tint: [0.55, 0.82, 1], lit: false, alpha: i === g.next + 1 ? 0.55 : 0.25, solid: true });
      }
    }
    // guide dots: to the next ring (bright), and on to the one after (faint)
    const path = [g.next > 0 ? rings[g.next - 1] : g.course.start, ...rings.slice(g.next, g.next + 2)];
    for (let s = 0; s + 1 < path.length; s++) {
      const a = path[s];
      const b = path[s + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      const n = Math.floor(len / (1.5 * S));
      const alpha = s === 0 ? 0.75 : 0.3;
      for (let i = 1; i < n; i++) {
        const t = i / n;
        alphaBatch.push(a.x + (b.x - a.x) * t - ox, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t - oz, 0.09 * S, [1, 0.7, 0.1], alpha, 0, 0, KIND_GLOW);
      }
    }
    const nr = rings[g.next];
    if (nr && g.phase !== "complete") {
      // a beacon: a column of light rising from the next ring, visible over the peaks
      const light: C3 = g.next === ringTotal(g) - 1 ? [1, 1, 1] : [1, 0.72, 0.15];
      const top = Math.max(nr.y + 4 * nr.r, host.maxHeight() * 1.3);
      const step = 0.8 * S;
      for (let y = nr.y + nr.r * 1.15, i = 0; y < top; y += step, i++) {
        const f = (y - nr.y) / (top - nr.y);
        alphaBatch.push(nr.x - ox, y, nr.z - oz, 0.22 * S, light, 0.5 * (1 - f) * (0.75 + 0.25 * Math.sin(clock * 5 - i * 0.4)), 0, 0, KIND_GLOW);
      }
    }
    updateArrow(vp, ox, oz);
  }

  /**
   * The arrow shows how to turn, not where the ring projects: left or right
   * edge for a turn (by the bearing from the aircraft's heading), the bottom
   * for "behind you"; straight ahead but off screen, top or bottom for climb
   * or descend. Hidden while the ring is on screen.
   */
  function updateArrow(vp: Float32Array, ox: number, oz: number): void {
    const g = game!;
    const nr = g.course.rings[g.next];
    const cw = host.canvas.clientWidth;
    const ch = host.canvas.clientHeight;
    if (!nr || g.phase === "complete" || cw === 0) {
      arrow.style.display = "none";
      return;
    }
    const x = nr.x - ox, y = nr.y, z = nr.z - oz;
    const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
    const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
    const cwv = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    if (cwv > 0 && Math.abs(cx / cwv) < 0.9 && Math.abs(cy / cwv) < 0.85) {
      arrow.style.display = "none";
      return;
    }
    // bearing of the ring from the heading: > 0 = to the right
    const dx = nr.x - body.x;
    const dz = nr.z - body.z;
    const bearing = angleDiff(Math.atan2(dx, dz), body.yaw); // yaw decreases turning right
    const dist = Math.hypot(dx, dz);
    const climb = Math.atan2(nr.y - body.y, dist);
    let px: number, py: number, rot: number;
    const m = 40;
    if (Math.abs(bearing) > (150 * Math.PI) / 180) {
      px = cw / 2; py = ch - m; rot = 0; // behind: a turn-round sign, not a down arrow (that means descend)
    } else if (Math.abs(bearing) > (20 * Math.PI) / 180) {
      const right = bearing > 0;
      px = right ? cw - m : m;
      // up or down the edge with the height difference
      py = Math.min(ch - m, Math.max(m, ch / 2 - Math.sin(climb) * ch * 0.4));
      rot = right ? -climb : Math.PI + climb;
    } else {
      px = cw / 2 + (bearing / ((20 * Math.PI) / 180)) * cw * 0.25;
      const up = climb > 0;
      py = up ? m : ch - m;
      rot = up ? -Math.PI / 2 : Math.PI / 2;
    }
    const behind = Math.abs(bearing) > (150 * Math.PI) / 180;
    arrow.textContent = behind ? "\u21BB" : "\u27A4";
    arrow.title = behind ? "behind you: turn round" : "";
    arrow.style.display = "block";
    arrow.style.left = `${px - 17}px`;
    arrow.style.top = `${py - 17}px`;
    arrow.style.transform = `rotate(${rot}rad)`;
  }

  // ---- emitters ----
  /** number of particles to emit this step for a rate (per second) */
  function due(key: string, rate: number, dt: number): number {
    const acc = (emitAcc.get(key) ?? 0) + rate * dt;
    const n = Math.floor(acc);
    emitAcc.set(key, acc - n);
    return n;
  }
  const jitter = (k: number): number => (Math.random() - 0.5) * k;

  function emitters(dt: number, c: Controls): void {
    const air = !body.grounded;
    if (mode === "fly") {
      if (body.craft === "plane") {
        // engine exhaust, either side of the cowling
        // (both sides per tick: at these rates one particle is due a frame, so
        // alternating on the loop counter put every one on the same side)
        for (let i = due("exh", (10 + 30 * body.throttle) / 2, dt); i > 0; i--) for (const side of [1, -1]) {
          const p = worldOf([side * 0.055, -0.035, 0.38]);
          particles.emit({
            x: p[0], y: p[1], z: p[2], vx: body.vx * 0.4 + jitter(0.5 * S), vy: body.vy * 0.4 + 0.3 * S, vz: body.vz * 0.4 + jitter(0.5 * S),
            life: 0.7, s0: 0.04 * S, s1: 0.28 * S, c0: [0.45, 0.45, 0.45], c1: [0.7, 0.7, 0.7], a: 0.35, glow: false, drag: 2, lift: 0.4 * S,
          });
        }
        // airshow smoke from the tail
        if (smokeOn && air) {
          for (let i = due("trail", 45, dt); i > 0; i--) {
            const p = worldOf([0, 0.02, -0.56]);
            particles.emit({
              x: p[0], y: p[1], z: p[2], vx: jitter(0.3 * S), vy: jitter(0.3 * S), vz: jitter(0.3 * S),
              life: 4, s0: 0.1 * S, s1: 0.55 * S, c0: [1, 1, 1], c1: [0.92, 0.92, 0.95], a: 0.4, glow: false, drag: 0.6, lift: 0.05 * S,
            });
          }
        }
        // wingtip vapour in hard turns and pull-ups
        const g = Math.abs(Math.sin(body.roll)) + Math.max(0, c.up) * 0.6;
        if (air && g > 0.65 && body.speed > 8 * S) {
          for (let i = due("vap", 25 * (g - 0.6), dt); i > 0; i--) for (const side of [1, -1]) {
            const p = worldOf([side * 0.5, 0.035, 0.03]);
            particles.emit({
              x: p[0], y: p[1], z: p[2], vx: 0, vy: 0, vz: 0,
              life: 0.45, s0: 0.03 * S, s1: 0.1 * S, c0: [1, 1, 1], c1: [1, 1, 1], a: 0.45, glow: false, drag: 0, lift: 0,
            });
          }
        }
      } else {
        for (let i = due("exh", 7, dt); i > 0; i--) for (const side of [1, -1]) {
          const p = worldOf([side * 0.05, 0.13, -0.15]);
          particles.emit({
            x: p[0], y: p[1], z: p[2], vx: body.vx * 0.5 + jitter(0.3 * S), vy: 0.6 * S, vz: body.vz * 0.5 + jitter(0.3 * S),
            life: 0.8, s0: 0.03 * S, s1: 0.22 * S, c0: [0.5, 0.5, 0.5], c1: [0.7, 0.7, 0.7], a: 0.3, glow: false, drag: 2, lift: 0.3 * S,
          });
        }
      }
      // downwash / propwash dust near the ground
      const h = body.y - groundY;
      const near = body.craft === "heli" ? 3.5 * S : 1.2 * S;
      if (h < near) {
        const rate = (body.craft === "heli" ? 70 : 30 * body.throttle) * (1 - h / near);
        for (let i = due("dust", rate, dt); i > 0; i--) {
          const a = Math.random() * 2 * Math.PI;
          const r = (0.25 + Math.random() * 0.35) * S;
          const out = (2 + Math.random() * 2) * S;
          particles.emit({
            x: body.x + Math.cos(a) * r, y: groundY + 0.02 * S, z: body.z + Math.sin(a) * r,
            vx: Math.cos(a) * out, vy: 0.4 * S, vz: Math.sin(a) * out,
            life: 1.3, s0: 0.12 * S, s1: 0.6 * S, c0: [0.86, 0.8, 0.68], c1: [0.9, 0.86, 0.78], a: 0.35, glow: false, drag: 1.8, lift: 0.1 * S,
          });
        }
      }
    }
    // the wreck burns and smokes
    if (wreck) {
      for (let i = due("wsmoke", 22, dt); i > 0; i--) {
        particles.emit({
          x: wreck.x + jitter(0.3 * S), y: wreck.y + 0.1 * S, z: wreck.z + jitter(0.3 * S), vx: jitter(0.3 * S), vy: 1.2 * S, vz: jitter(0.3 * S),
          life: 3, s0: 0.3 * S, s1: 1.8 * S, c0: [0.16, 0.15, 0.15], c1: [0.42, 0.42, 0.44], a: 0.6, glow: false, drag: 0.5, lift: 0.5 * S,
        });
      }
      for (let i = due("wfire", 18, dt); i > 0; i--) {
        particles.emit({
          x: wreck.x + jitter(0.3 * S), y: wreck.y + 0.05 * S, z: wreck.z + jitter(0.3 * S), vx: jitter(0.2 * S), vy: 0.8 * S, vz: jitter(0.2 * S),
          life: 0.5, s0: 0.25 * S, s1: 0.05 * S, c0: [1, 0.85, 0.4], c1: [0.9, 0.25, 0.05], a: 0.8, glow: true, drag: 1, lift: 1 * S,
        });
      }
    }
    for (const d of debris) {
      if (!d.smoky) continue;
      if (Math.random() < 12 * dt) {
        particles.emit({
          x: d.x, y: d.y, z: d.z, vx: 0, vy: 0.3 * S, vz: 0,
          life: 1.2, s0: 0.08 * S, s1: 0.4 * S, c0: [0.2, 0.2, 0.2], c1: [0.45, 0.45, 0.45], a: 0.45, glow: false, drag: 1, lift: 0.3 * S,
        });
      }
    }
  }

  function landingPuff(): void {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * 2 * Math.PI;
      const out = (1.5 + Math.random()) * S;
      particles.emit({
        x: body.x + Math.cos(a) * 0.2 * S, y: groundY + 0.02 * S, z: body.z + Math.sin(a) * 0.2 * S,
        vx: Math.cos(a) * out + body.vx * 0.3, vy: 0.3 * S, vz: Math.sin(a) * out + body.vz * 0.3,
        life: 1.1, s0: 0.1 * S, s1: 0.45 * S, c0: [0.86, 0.8, 0.68], c1: [0.9, 0.86, 0.78], a: 0.45, glow: false, drag: 2, lift: 0.1 * S,
      });
    }
  }

  // ---- per frame ----
  function step(nowMs: number): void {
    const t0 = performance.now();
    if (perf.lastAt > 0) perf.frame = ema(perf.frame, Math.min(1000, nowMs - perf.lastAt));
    perf.lastAt = nowMs;
    stepFrame();
    perf.step = ema(perf.step, performance.now() - t0);
  }

  function stepFrame(): void {
    const nowMs = perf.lastAt;
    if (host.file() !== file0 || !host.file()) {
      stop();
      return;
    }
    if (gpu.r.stale() || gpu.sprites.stale() || gpu.marks.stale()) gpu = makeGpu(host.gl); // WebGL context lost and restored
    // slow frames stay real-time: up to 0.25 s per frame, simulated in steps of at most 1/60 s
    const dt = lastMs === 0 ? 1 / 60 : Math.min(0.25, Math.max(0, (nowMs - lastMs) / 1000));
    lastMs = nowMs;

    // a stretch-slider change rescales the world: keep the aircraft over the same data
    const sc = scales();
    if (sc.kxs !== kxs || sc.kzs !== kzs) {
      const fx = sc.kxs / kxs;
      const fz = sc.kzs / kzs;
      const pts: { x: number; z: number }[] = [body, start, ...history, ...debris, ...particles.list];
      if (game) pts.push(game.course.start, ...game.course.rings);
      if (wreck) pts.push(wreck);
      for (const p of pts) {
        p.x *= fx;
        p.z *= fz;
      }
      kxs = sc.kxs;
      kzs = sc.kzs;
    }

    centreStick(stick, dt); // also while holding or paused: nothing is stored up for later
    if (!paused && trickT < BARREL_ROLL_S) trickT = mode === "fly" && !body.grounded ? trickT + dt : Infinity;
    if (!paused && game) gameStep(dt);
    for (const p of puffs) {
      if (p.hfTarget !== undefined && p.hfTarget > p.hf) p.hf += (p.hfTarget - p.hf) * Math.min(1, 0.8 * dt);
    }
    // the aircraft holds still in the countdown and once a level has ended (time up or
    // complete): flying on unattended would only crash it; smoke and wreckage move on
    const holding = game !== null && (game.phase === "countdown" || game.phase === "timeup");
    if (!paused && holding) {
      particles.update(dt);
      updateDebris(dt);
    }
    if (!paused && !holding) {
      // physics in small steps (stable at any frame rate); the surface collision check,
      // particles and debris once per frame: checking every step made a slow frame's
      // successor do more work, and slower still
      const n = Math.max(1, Math.ceil(dt * 60 - 1e-9));
      sweepStarted = false;
      for (let i = 0; i < n; i++) simulate(dt / n, i === 0, i === n - 1);
      particles.update(dt);
      updateDebris(dt);
    }
    // the sky keeps blending while the aircraft holds (the level theme changes at level start)
    if (!paused && envT < 1) {
      envT = Math.min(1, envT + dt / ENV_BLEND_S);
      env = mixEnv(envFrom, ENVS[envIdx], envT);
    }
    // storm weather: a lightning flash every few seconds (double blink), thunder after a delay
    if (!paused && weather === "storm") {
      flashAge += dt;
      if (flashAge >= nextBolt) {
        flashAge = 0;
        audio?.thunder(0.6 + Math.random() * 2.2, Math.random() < 0.3);
        nextBolt = 4 + Math.random() * 9;
      }
      flash =
        flashAge < 1.2
          ? Math.max(0.85 * Math.exp(-flashAge * 13), flashAge > 0.12 ? 0.5 * Math.exp(-(flashAge - 0.12) * 7) : 0)
          : 0;
    } else flash = 0;
    placeCamera(paused ? 0 : dt);
    audio?.update({
      craft: body.craft,
      throttle: body.throttle,
      speed: body.speed / S,
      load: Math.min(1, 0.3 * Math.abs(lastControls.throttle) + 0.3 * Math.abs(lastControls.strafe) + 0.7 * Math.max(0, lastControls.up)),
      stall: body.craft === "plane" && !body.grounded && body.speed < PLANE.stall * S,
      alive: mode === "fly" && !paused,
      rain: weather === "storm" ? 1 : weather === "rain" ? 0.7 : 0,
    });
    if (nowMs - hudT > 100) {
      hudT = nowMs;
      updateHud(nowMs);
    }
  }

  /** one physics step; `first`/`last`: of this frame (the collision check sweeps the frame's motion) */
  function simulate(dt: number, first = true, last = true): void {
    clock += dt;
    const c = controls();
    lastControls = c;
    if (mode === "fly") {
      if (before.length !== POINTS[body.craft].length * 3) {
        before = new Float64Array(POINTS[body.craft].length * 3);
        after = new Float64Array(POINTS[body.craft].length * 3);
      }
      // the sweep starts where this frame's flying started (also after a mid-frame respawn)
      if (first || !sweepStarted) {
        probeWorld(body, before);
        sweepStarted = true;
      }
      const x0 = body.x;
      const y0 = body.y;
      const z0 = body.z;
      stepBody(body, c, dt, S);
      if (game && game.phase === "play" && game.next < game.course.rings.length) {
        // generous: any part of the aircraft touching the ring collects it
        if (crossesRing(game.course.rings[game.next], [x0, y0, z0], [body.x, body.y, body.z], RING_MARGIN * S)) ringPassed();
      }
      const m = host.meta();
      if (keepInside(body, m.mz_min * kxs, m.mz_max * kxs, m.rt_min * kzs, m.rt_max * kzs)) say("Edge of the data", 1);
      // the size or the height settings may have changed since the rings were placed: the
      // ceiling never drops below the next ring
      const nextRing = game?.course.rings[game.next];
      const ceiling = Math.max(flightCeiling(host.maxHeight(), S), nextRing ? nextRing.y + nextRing.r : 0);
      if (body.y > ceiling) {
        body.y = ceiling;
        if (body.vy > 0) body.vy = 0;
      }
      if (safeT > 0) safeT = Math.max(0, safeT - dt);
      if (!last) {
        // not the frame's last step: only the bookkeeping that is per step
        stats.time += dt;
        stats.dist += Math.hypot(body.x - x0, body.z - z0) / S;
        historyT += dt;
        emitters(dt, c);
        return;
      }
      probeWorld(body, after);
      let ct = contacts();
      // a frame's worth of sinking can put the gear a little into the surface, and with it
      // the parts just above the gear: stand on the gear first, then see what still touches
      if (ct.bodyHit && ct.gearPen > 0 && ct.gearPen < GEAR_SETTLE * S) {
        body.y += ct.gearPen;
        probeWorld(body, after);
        const settled = contacts();
        if (!settled.bodyHit) ct = { ...settled, pen: Math.max(settled.pen, 1e-9), gearPen: Math.max(0, settled.gearPen) };
        else body.y -= ct.gearPen; // still hitting: it is a crash where it was
      }
      if (ct.pen > 0) {
        // a plane lands only near the floor; a gentle brush on a peak top is a touch-and-go
        const peakTop = body.craft === "plane" && groundY > 0.5 * S;
        if (!ct.bodyHit && isGentleContact(body, true, S) && peakTop) {
          body.y += Math.max(0, ct.gearPen);
          if (body.vy < 0) body.vy = 0;
        } else if (!ct.bodyHit && isGentleContact(body, true, S)) {
          body.y += Math.max(0, ct.gearPen); // sit on the surface
          if (!body.grounded) {
            stats.landings++;
            const where = groundY > 0.5 * S ? `on a peak at m/z ${(body.x / kxs).toFixed(4)}` : "";
            say(`Landed ${where}`.trim(), 1.8);
            audio?.land();
            landingPuff();
          }
          body.grounded = true;
          if (body.vy < 0) body.vy = 0;
          if (body.craft === "plane") body.pitch = Math.max(body.pitch, 0);
        } else if (game && safeT > 0) {
          // GAME.safeStart: no crash just after a start or respawn; stand on what was hit
          body.y += Math.max(0, ct.gearPen);
          if (body.vy < 0) body.vy = 0;
        } else {
          crash(ct);
        }
      } else if (body.grounded) {
        // follow the surface down small steps; leave it when climbing away or rolling off an edge
        if (ct.gearPen > -0.3 * S && body.vy <= 0) body.y += ct.gearPen;
        else body.grounded = false;
      }
      if (mode === "fly") {
        stats.time += dt;
        stats.dist += Math.hypot(body.x - x0, body.z - z0) / S;
        historyT += dt;
        if (historyT > 0.25 && !body.grounded) {
          historyT = 0;
          history.push({ x: body.x, y: body.y, z: body.z, yaw: body.yaw });
          if (history.length > 40) history.shift();
        }
      }
    } else {
      crashT += dt;
      if (crashT > RESPAWN_S) {
        debris.length = 0;
        wreck = null;
        respawn(true);
      }
    }
    emitters(dt, c);
  }

  function updateDebris(dt: number): void {
    for (const d of debris) {
      d.vy -= 12 * S * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      d.spin += 8 * dt;
      if (d.y < 0) {
        d.y = 0;
        d.vy = -d.vy * 0.3;
        d.vx *= 0.6;
        d.vz *= 0.6;
      }
    }
  }

  function placeCamera(dt: number): void {
    if (mode === "fly") {
      const rate = body.craft === "plane" ? 4 : 3.5;
      camYaw += angleDiff(camYaw, body.yaw) * Math.min(1, rate * dt);
    } else {
      camYaw += 0.35 * dt; // slow circle round the wreck
    }
    const back = (body.craft === "plane" ? 3.2 : 3.6) * S * (mode === "crashed" ? 2 : 1);
    const p = chasePose(body.x, body.y, body.z, camYaw, CAMERA_ELEVATIONS[camIdx], back);
    // a short shake after a crash
    const shake = mode === "crashed" && crashT < 0.6 && dt > 0 ? (0.6 - crashT) * 0.03 : 0;
    host.setTarget(p.tx / kxs, p.tz / kzs);
    cam.setAzimuth(p.az + jitter(shake));
    cam.setElevation(p.el + jitter(shake));
    cam.setDistance(p.dist);
  }

  function updateHud(nowMs: number): void {
    if (nowMs > msgUntil) msg.style.opacity = "0";
    const plane = body.craft === "plane";
    const stall = plane && !body.grounded && body.speed < PLANE.stall * S;
    // instruments
    const bar = (f: number, n = 10): string => "\u2588".repeat(Math.round(Math.max(0, Math.min(1, f)) * n)).padEnd(n, "\u00B7");
    const lines = [
      // every field has a fixed width (monospace), so the panel never changes size
      `SPD ${(body.speed / S).toFixed(1).padStart(5)}   ALT ${((body.y - groundY) / S).toFixed(1).padStart(5)}   ${(stall ? "STALL" : body.grounded ? "GROUND" : "").padEnd(6)}`,
    ];
    if (plane) lines.push(`THR ${bar(body.throttle)} ${String(Math.round(body.throttle * 100)).padStart(3)}%`);
    if (!game) {
      // free flight: where you are over the data
      lines.push(
        `m/z ${(body.x / kxs).toFixed(3).padStart(9)}  RT ${fmtRtMin(body.z / kzs).padStart(7)}  below ${(rawUnder > 0 ? rawUnder.toExponential(1) : "-").padStart(7)}`,
        `time ${(stats.time.toFixed(0) + "s").padStart(6)}  landings ${String(stats.landings).padStart(3)}  crashes ${String(stats.crashes).padStart(3)}`,
      );
    }
    inst.textContent = lines.join("\n");
    inst.style.color = stall ? "#ffb4a8" : "#f8f9fa";
    // status and clock
    if (game) {
      const g = game;
      const n = ringTotal(g);
      const ring = Math.min(g.next + (g.phase === "complete" ? 0 : 1), n);
      hud.textContent = `LEVEL ${String(g.level).padStart(6)}\nRING ${`${ring} / ${n}`.padStart(8)}\nSCORE ${String(g.score).padStart(6)}`;
      const t = Math.max(0, g.timeLeft);
      timer.style.display = "block";
      timer.textContent = t.toFixed(1).padStart(5);
      const urgent = t <= 10 && g.phase === "play";
      timer.style.color = urgent ? "#ff6b5e" : "#f8f9fa";
      timer.style.transform = urgent && Math.floor(t * 2) % 2 === 0 ? "scale(1.08)" : "none";
    } else {
      hud.textContent = `${plane ? "PLANE" : "HELICOPTER"}\nG  ring game`;
      timer.style.display = "none";
    }
    help.style.display = showHelp ? "block" : "none";
    if (perfOn) {
      const viewer = Math.max(0, host.renderMs() - perf.draw);
      perfEl.textContent = [
        `FPS ${(1000 / perf.frame).toFixed(0).padStart(4)}   frame ${perf.frame.toFixed(1)} ms`,
        `flight ${perf.step.toFixed(1)} + draw ${perf.draw.toFixed(1)} ms`,
        `viewer ${viewer.toFixed(1)} ms   tiles ${host.drawnTiles()}`,
        `particles ${particles.list.length}   sprites ${alphaBatch.n + glowBatch.n}`,
        `(the rest of each frame: GPU, browser, other work)`,
      ].join("\n");
    }
    if (showHelp) {
      help.textContent = [
        plane ? "Arrows   pitch / bank        W S   throttle      A D   rudder" : "Arrows   climb / turn        W S   forward / back      A D   sideways",
        "V   plane / helicopter      + -   size      C   camera      R   reset      P   pause      F   frame rate",
        `N   time of day (${ENVS[envIdx].name.toLowerCase()})      M   sound ${audio?.on ? "on" : "off"}      T   smoke      K   clouds`,
        "Mouse   hold a button and move it to steer",
        `G   ${game ? "end the ring game" : "ring game"}      H   close help      Esc   back to the viewer`,
      ].join("\n");
    }
  }

  // ---- drawing ----
  const M = mat4.create();
  const N = mat4.create();
  function bodyMatrix(out: mat4, tx: number, ty: number, tz: number, flat: boolean): mat4 {
    mat4.fromTranslation(out, [tx, ty, tz]);
    if (flat) mat4.scale(out, out, [1, 0.001, 1]);
    mat4.rotateY(out, out, body.yaw);
    mat4.rotateX(out, out, -body.pitch);
    mat4.rotateZ(out, out, drawnRoll());
    return mat4.scale(out, out, [S, S, S]);
  }

  function draw(vp: Float32Array): void {
    const t0 = performance.now();
    drawAll(vp);
    perf.draw = ema(perf.draw, performance.now() - t0);
  }

  // ---- ground markers: m/z and time, fixed in the scenery (user) ----
  // A lattice in data units, about MARK_SPANS wingspans apart (a round m/z step
  // and a round time step), chosen from the flight scale alone: the markers
  // stay put and keep their gaps whatever the viewpoint, so circling or turning
  // does not make them jump. Each lies flat just above height 0, in a fixed
  // orientation (never turns; upside down seen from the other side), drawn in
  // GL with the depth test so the terrain and the aircraft hide it (marks.ts).
  // The nearest MARK_MAX in view, fainter with distance.
  const MARK_SPANS = 30;
  const MARK_RANGE_SPANS = 170;
  const MARK_MAX = 40;
  /** a marker's width on the ground, spans */
  const MARK_GROUND_W = 12;
  const niceStep = (v: number): number => {
    const k = Math.floor(Math.log10(v));
    const base = 10 ** k;
    const m = v / base;
    return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * base;
  };
  let markKey = "";
  let markMz = 1;
  let markRtMin = 1;
  const markList: GroundMark[] = [];
  function drawMarks(vp: Float32Array): void {
    const key = `${kxs},${kzs},${S}`;
    if (key !== markKey) {
      markKey = key;
      markMz = niceStep((MARK_SPANS * S) / kxs);
      markRtMin = niceStep((MARK_SPANS * S) / kzs / 60);
    }
    const m = host.meta();
    const tg = host.target();
    const ox = tg.mz * kxs;
    const oz = tg.rt * kzs;
    const e = cam.eye();
    const y0 = 0.05 * S;
    const half = (MARK_GROUND_W * S) / 2;
    const range = MARK_RANGE_SPANS * S;
    const nMz = Math.ceil(range / kxs / markMz);
    const nRt = Math.ceil(range / kzs / 60 / markRtMin);
    const i0 = Math.round(body.x / kxs / markMz);
    const j0 = Math.round(body.z / kzs / 60 / markRtMin);
    const dpMz = markMz >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(markMz)));
    const dpRt = markRtMin >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(markRtMin)));
    const found: { x: number; z: number; d: number; mz: number; rtMin: number }[] = [];
    for (let i = i0 - nMz; i <= i0 + nMz; i++) {
      const mz = i * markMz;
      if (mz < m.mz_min || mz > m.mz_max) continue;
      for (let j = j0 - nRt; j <= j0 + nRt; j++) {
        const rtMin = j * markRtMin;
        if (rtMin * 60 < m.rt_min || rtMin * 60 > m.rt_max) continue;
        const x = mz * kxs - ox;
        const z = rtMin * 60 * kzs - oz;
        if (Math.hypot(x + ox - body.x, z + oz - body.z) > range) continue;
        // roughly in view: any part of the quad inside the frustum's side planes
        const cw = vp[3] * x + vp[7] * y0 + vp[11] * z + vp[15];
        if (cw < -half) continue; // well behind the camera
        if (cw > 0) {
          const cx = (vp[0] * x + vp[4] * y0 + vp[8] * z + vp[12]) / cw;
          const cy = (vp[1] * x + vp[5] * y0 + vp[9] * z + vp[13]) / cw;
          if (cx < -1.5 || cx > 1.5 || cy < -1.5 || cy > 1.5) continue;
        }
        found.push({ x, z, d: Math.hypot(x - e[0], y0 - e[1], z - e[2]), mz, rtMin });
      }
    }
    found.sort((a, b) => a.d - b.d);
    markList.length = 0;
    for (const f of found.slice(0, MARK_MAX)) {
      markList.push({
        x: f.x,
        z: f.z,
        text: `${f.mz.toFixed(dpMz)} m/z\n${f.rtMin.toFixed(dpRt)} min`,
        alpha: 0.85 * Math.max(0.2, 1 - f.d / range), // fainter far away
      });
    }
    gpu.marks.draw(vp, markList, y0, MARK_GROUND_W * S);
  }

  function drawAll(vp: Float32Array): void {
    if (gpu.r.stale()) return;
    const gl = host.gl;
    const tg = host.target();
    const ox = tg.mz * kxs;
    const oz = tg.rt * kzs;
    const e = cam.eye();
    const eye: [number, number, number] = [e[0], e[1], e[2]];
    const view = cam.view() as Float32Array;
    const r = gpu.r;
    // screen haze when the camera looks into the sun (typical game glare/bloom)
    const facing = Math.max(0, -view[2] * env.sunDir[0] - view[6] * env.sunDir[1] - view[10] * env.sunDir[2]);
    const dim = weather === "storm" ? 0.3 : weather === "rain" ? 0.18 : 0;
    r.backdrop(vp, eye, env, { glare: env.glare * facing * facing * facing, time: clock, dim, flash: flash * 0.9 });
    drawMarks(vp); // on the ground, under the terrain and the aircraft drawn next
    r.begin(vp, eye, env, flash);
    const info = MESH_INFO[body.craft];
    const set = body.craft === "plane" ? gpu.plane : gpu.heli;
    const bx = body.x - ox;
    const bz = body.z - oz;
    if (mode === "fly") {
      bodyMatrix(M, bx, body.y, bz, false);
      r.draw(set.body, M);
      mat4.translate(N, M, info.spinnerAt);
      if (info.spinnerAxis === "z") mat4.rotateZ(N, N, body.spin);
      else mat4.rotateY(N, N, body.spin);
      r.draw(set.spinner, N);
      if (body.craft === "heli" && info.tailAt) {
        mat4.translate(N, M, info.tailAt);
        mat4.rotateX(N, N, body.spin * 3);
        r.draw(gpu.heli.tail, N);
      }
    }
    for (const d of debris) {
      mat4.fromTranslation(N, [d.x - ox, d.y, d.z - oz]);
      mat4.rotate(N, N, d.spin, [Math.cos(d.ax), 0.6, Math.sin(d.ax)]);
      mat4.scale(N, N, [d.size, d.size, d.size]);
      r.draw(gpu.cube, N, { tint: d.rgb });
    }
    if (mode === "fly") {
      // translucent: the shadow, then the blur of whatever spins
      const h = body.y - groundY;
      const sun = Math.max(0.25, env.sunCol[1]);
      bodyMatrix(N, bx, groundY + 0.02 * S, bz, true);
      r.draw(set.body, N, { tint: [0, 0, 0], lit: false, alpha: 0.4 * sun * Math.max(0.1, 1 - h / (40 * S)) });
      // after dark, the landing light makes a warm pool on the surface below
      const pool = env.lights > 0.5 ? (env.lights - 0.5) * 2 * Math.max(0, 1 - h / (16 * S)) : 0;
      if (pool > 0.01) {
        const pr = S * (0.6 + h / S * 0.12);
        mat4.fromTranslation(N, [bx, groundY + 0.03 * S, bz]);
        mat4.scale(N, N, [pr, pr, pr]);
        r.draw(gpu.pool, N, { lit: false, alpha: 0.5 * pool, additive: true });
      }
      const blur = body.craft === "plane" ? Math.min(0.22, 0.06 + body.throttle * 0.2) : 0.16;
      mat4.translate(N, M, info.spinnerAt);
      mat4.scale(N, N, [info.discRadius, info.discRadius, info.discRadius]);
      r.draw(info.spinnerAxis === "z" ? gpu.disc.z : gpu.disc.y, N, { tint: [0.15, 0.15, 0.17], lit: false, alpha: blur });
      if (body.craft === "heli" && info.tailAt && info.tailRadius) {
        mat4.translate(N, M, info.tailAt);
        mat4.scale(N, N, [info.tailRadius, info.tailRadius, info.tailRadius]);
        r.draw(gpu.disc.x, N, { tint: [0.15, 0.15, 0.17], lit: false, alpha: 0.18 });
      }
    }
    alphaBatch.clear();
    glowBatch.clear();
    if (game) drawGame(vp, ox, oz);
    r.end();

    // sprites: clouds and smoke (sorted, blended), then glows (additive)
    const maxH = host.maxHeight();
    if (cloudsOn)
      writeClouds(puffs, alphaBatch, kxs, kzs, maxH, ox, oz, env.cloud,
        env.cloudGlow > 0.05 ? { glow: glowBatch, eye, sunDir: env.sunDir, discCol: env.discCol, strength: env.cloudGlow } : undefined);
    particles.write(alphaBatch, glowBatch, ox, oz);
    if (mode === "fly") {
      for (const l of LIGHTS[body.craft]) {
        let on = 1;
        if (l.mode === "beacon") on = Math.sin(clock * 2 * Math.PI * 1.1) > 0.4 ? 1 : 0.08;
        if (l.mode === "strobe") on = (clock * 1.2) % 1 < 0.06 ? 1.6 : 0;
        if (on <= 0) continue;
        const p = worldOf(l.p);
        const glow = 0.25 + 0.75 * env.lights;
        glowBatch.push(p[0] - ox, p[1], p[2] - oz, S * (0.035 + 0.07 * glow) * on, l.c, Math.min(1, glow * on), 0, 0, KIND_GLOW);
      }
    }
    alphaBatch.sortFrom(eye[0], eye[1], eye[2]);
    gpu.sprites.draw(vp, view, eye, env, alphaBatch, false, flash);
    gpu.sprites.draw(vp, view, eye, env, glowBatch, true, flash);
    // rain: a GPU-animated box of streaks following the camera, lit by the sky
    if (weather !== "clear") {
      const rc: C3 = [
        Math.min(1.5, env.smoke[0] * 0.7 + 0.05 + flash * 0.4),
        Math.min(1.5, env.smoke[1] * 0.7 + 0.06 + flash * 0.4),
        Math.min(1.6, env.smoke[2] * 0.8 + 0.1 + flash * 0.45),
      ];
      const hard = weather === "storm";
      gpu.rain.draw(vp, view, eye, clock, rc, {
        box: 26 * S,
        fall: 48 * S,
        wind: (hard ? 8 : 4) * S,
        len: (hard ? 1.4 : 1.0) * S,
        wide: 0.05 * S,
        alpha: hard ? 0.6 : 0.42,
      });
    }
    gl.enable(gl.DEPTH_TEST);
    // the viewer's grid lines blend their own alpha into the canvas, so the page shows
    // through them; under clouds that reads as lines drawn over the cloud. Flight
    // makes the whole canvas opaque (colour untouched).
    gl.colorMask(false, false, false, true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.colorMask(true, true, true, true);

    // inside a cloud: the view fogs over
    const fog = cloudsOn ? cloudFog(puffs, eye[0] + ox, eye[1], eye[2] + oz, kxs, kzs, maxH) : 0;
    const fc = env.fog;
    fogEl.style.background = `rgb(${Math.round(fc[0] * 255)},${Math.round(fc[1] * 255)},${Math.round(fc[2] * 255)})`;
    fogEl.style.opacity = (fog * 0.92).toFixed(3);
  }

  let stopped = false;
  function stop(): void {
    if (stopped) return;
    stopped = true;
    window.removeEventListener("keydown", onKeyDown, capture);
    window.removeEventListener("keyup", onKeyUp, capture);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("pointerdown", onPointer, captureActive);
    window.removeEventListener("wheel", onPointer, captureActive);
    window.removeEventListener("dblclick", onPointer, capture);
    window.removeEventListener("pointermove", onMouseMove, capture);
    window.removeEventListener("pointerup", onMouseUp, capture);
    window.removeEventListener("pointercancel", onMouseUp, capture);
    for (const e of [hud, timer, inst, hint, help, perfEl, msg]) e.remove();
    for (const h of hidden) h.el.style.visibility = h.was;
    fogEl.remove();
    arrow.remove();
    delete (window as unknown as Record<string, unknown>).lcmsFlightDebug;
    audio?.dispose();
    if (!gpu.r.stale()) gpu.r.dispose();
    if (!gpu.sprites.stale()) gpu.sprites.dispose();
    if (!gpu.rain.stale()) gpu.rain.dispose();
    if (!gpu.marks.stale()) gpu.marks.dispose();
    delete (window as unknown as Record<string, unknown>).lcmsFlight;
    releaseMouse();
    host.restoreView();
    host.ended();
  }

  // e2e/debug: line up in front of a ring, or set the clock (exists only while flying)
  (window as unknown as Record<string, unknown>).lcmsFlightDebug = {
    placeBefore(i: number, spans = 2): void {
      const ring = game?.course.rings[i];
      if (!ring) return;
      const yaw = Math.atan2(ring.nx, ring.nz);
      const h = Math.hypot(ring.nx, ring.nz) || 1;
      body = newBody(body.craft, ring.x - (ring.nx / h) * spans * S, ring.y, ring.z - (ring.nz / h) * spans * S, yaw, S);
      camYaw = yaw;
      mode = "fly";
    },
    nearCloud(spans = 12): void {
      const p = puffs[Math.floor(puffs.length / 2)];
      const maxH = host.maxHeight();
      const x = p.mz * kxs + p.dx;
      const z = p.rt * kzs + p.dz - spans * S;
      body = newBody(body.craft, x, p.hf * maxH, z, 0, S);
      camYaw = 0;
      mode = "fly";
    },
    probe(i: number) {
      const ring = game?.course.rings[i];
      const ctx = rootsCtx();
      if (!ring || !ctx) return null;
      const h = (w: number): number => (maxInRect(ctx, (ring.x - w) / kxs, (ring.x + w) / kxs, (ring.z - w) / kzs, (ring.z + w) / kzs)?.y ?? 0) / S;
      const peaks = scanPeaks(ctx, ring.x, ring.z, 20 * S);
      return {
        y: ring.y / S, r: ring.r / S, extra: (ring.extra ?? 0) / S,
        foot: h(1.2 * ring.r), box: h(ring.r + 4 * S), wide: h(20 * S),
        peaks: peaks.length, tallest: peaks.reduce((m, p) => Math.max(m, p.h), 0) / S,
        drawn: ctx.drawList.length, maxH: host.maxHeight() / S,
        spots: ring.why?.spots ?? -1, scanned: ring.why?.scanned ?? -1, peak: ring.why?.peak ? 1 : 0, nearAtPlace: ring.near ?? -1,
        gates: ring.why?.gates ?? -1, gate: ring.why?.gate ? 1 : 0,
        cloud: cloudFog(puffs, ring.x, ring.y, ring.z, kxs, kzs, host.maxHeight()),
        step: i > 0 ? (ring.y - game!.course.rings[i - 1].y) / S : (ring.y - game!.course.start.y) / S,
      };
    },
    lastLog() {
      return game?.builder.lastLog ?? [];
    },
    genStats() {
      return { ...genStats };
    },
    level(n: number): void {
      startLevel(n, false);
    },
    setTime(t: number): void {
      if (game) game.timeLeft = t;
    },
    ring(i: number) {
      const r = game?.course.rings[i];
      return r ? { mz: r.x / kxs, rt: r.z / kzs, y: r.y, r: r.r, near: r.near ?? 0 } : null;
    },
  };

  // e2e/debug read-out; exists only while flying
  (window as unknown as Record<string, unknown>).lcmsFlight = () => ({
    craft: body.craft,
    mode,
    paused,
    span: S,
    x: body.x,
    y: body.y,
    z: body.z,
    mz: body.x / kxs,
    rt: body.z / kzs,
    yaw: body.yaw,
    pitch: body.pitch,
    roll: body.roll,
    drawnRoll: drawnRoll(),
    speed: body.speed,
    grounded: body.grounded,
    groundY,
    env: env.name,
    envTarget: ENVS[envIdx].name,
    weather,
    sound: audio ? audio.on : null,
    smoke: smokeOn,
    clouds: cloudsOn,
    particles: particles.list.length,
    ...stats,
    game: game
      ? {
          level: game.level,
          phase: game.phase,
          next: game.next,
          rings: ringTotal(game),
          placed: game.course.rings.length,
          timeLeft: game.timeLeft,
          score: game.score,
        }
      : null,
  });

  return { step, draw, stop };
}
