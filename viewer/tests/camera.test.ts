import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mat4, vec3 } from "gl-matrix";
import {
  MAX_DISTANCE,
  MAX_ELEVATION,
  MIN_DISTANCE,
  MIN_ELEVATION,
  OrbitCamera,
} from "../src/camera/OrbitCamera.ts";

describe("OrbitCamera", () => {
  it("projects the target (world origin) to the screen centre", () => {
    const cam = new OrbitCamera();
    const vp = cam.viewProjection(800, 600);
    const clip = vec3.transformMat4(vec3.create(), [0, 0, 0], vp);
    // transformMat4 applies the w divide
    expect(clip[0]).toBeCloseTo(0, 5);
    expect(clip[1]).toBeCloseTo(0, 5);
    // NDC (0,0) -> pixel centre
    expect(800 / 2 + (clip[0] * 800) / 2).toBeCloseTo(400);
    expect(600 / 2 - (clip[1] * 600) / 2).toBeCloseTo(300);
  });

  it("rayToGround at the centre hits the world origin (the ground under the target)", () => {
    const cam = new OrbitCamera();
    const hit = cam.rayToGround(400, 300, 800, 600);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(0, 3);
    expect(hit!.z).toBeCloseTo(0, 3);
  });

  it("clamps elevation to 2..89 degrees and distance", () => {
    const cam = new OrbitCamera();
    cam.setElevation(-5);
    expect(cam.elevation).toBe(MIN_ELEVATION);
    cam.setElevation(9);
    expect(cam.elevation).toBe(MAX_ELEVATION);
    cam.setDistance(1e-9);
    expect(cam.distance).toBe(MIN_DISTANCE);
    cam.setDistance(1e12);
    expect(cam.distance).toBe(MAX_DISTANCE);
  });

  it("wheel zoom is multiplicative", () => {
    const cam = new OrbitCamera();
    const d = cam.distance;
    cam.zoomBy(0.5);
    expect(cam.distance).toBeCloseTo(d * 0.5);
  });

  it("uses 45 degree FOV with near = distance/100 and far = distance*100", () => {
    const cam = new OrbitCamera();
    cam.setDistance(7);
    const p = cam.projection(1600, 900);
    const cot225 = 1 / Math.tan(Math.PI / 8);
    expect(p[5]).toBeCloseTo(cot225, 5);
    expect(p[0]).toBeCloseTo(cot225 / (1600 / 900), 5);
    // m10 = (near+far)/(near-far), m14 = 2*near*far/(near-far)
    const near = 7 / 100;
    const far = 7 * 100;
    expect(p[10]).toBeCloseTo((near + far) / (near - far), 4);
    expect(p[14]).toBeCloseTo((2 * near * far) / (near - far), 2);
  });

  it("eye position is spherical around the origin", () => {
    const cam = new OrbitCamera();
    cam.setDistance(5);
    cam.setAzimuth(0);
    cam.setElevation(Math.PI / 4);
    const e = cam.eye();
    const len = Math.hypot(e[0], e[1], e[2]);
    expect(len).toBeCloseTo(5);
    expect(e[0]).toBeCloseTo(0, 10);
    expect(e[2]).toBeGreaterThan(0);
  });

  it("mat4 viewProjection is invertible and rayToGround is consistent with eye projection", () => {
    const cam = new OrbitCamera();
    cam.setElevation(0.3);
    cam.setDistance(4);
    // a point 1 world unit in +z on the ground should be behind the origin
    const vp = cam.viewProjection(1000, 1000);
    const near = vec3.transformMat4(vec3.create(), [0, 0, 1], vp);
    const origin = vec3.transformMat4(vec3.create(), [0, 0, 0], vp);
    expect(near[1]).toBeLessThan(origin[1]); // projects lower on screen (camera looks down)
    expect(mat4.invert(mat4.create(), vp)).not.toBeNull();
  });
});

import { attachCameraInput, DOUBLE_CLICK_PX, DOUBLE_CLICK_ZOOM, easeFraction, wantsPointerLock } from "../src/camera/input.ts";

describe("camera smoothing (easeFraction)", () => {
  it("applies everything at once when smoothing is off", () => {
    expect(easeFraction(16, 0)).toBe(1);
  });
  it("applies about 63 % after one time constant and never more than all of it", () => {
    expect(easeFraction(60, 60)).toBeCloseTo(1 - Math.exp(-1), 10);
    expect(easeFraction(1e6, 60)).toBeLessThanOrEqual(1);
    expect(easeFraction(0, 60)).toBe(0);
  });
  it("does not depend on the frame rate", () => {
    // remaining after two 8 ms frames equals remaining after one 16 ms frame
    const two = (1 - easeFraction(8, 60)) * (1 - easeFraction(8, 60));
    expect(two).toBeCloseTo(1 - easeFraction(16, 60), 12);
  });
});

describe("wantsPointerLock (PLAN_CAMERA 1.6)", () => {
  it("never locks under automated browsers", () => {
    expect(wantsPointerLock(0, false, false, true)).toBe(false);
    expect(wantsPointerLock(2, false, false, true)).toBe(false);
    expect(wantsPointerLock(0, true, true, true)).toBe(false);
  });
  it("Shift+left with box select is the box path: no lock (the bug)", () => {
    expect(wantsPointerLock(0, true, true, false)).toBe(false);
  });
  it("Shift+left with no box select falls through to rotate: lock", () => {
    expect(wantsPointerLock(0, true, false, false)).toBe(true);
  });
  it("plain left and right drags lock", () => {
    expect(wantsPointerLock(0, false, true, false)).toBe(true);
    expect(wantsPointerLock(2, false, true, false)).toBe(true);
    expect(wantsPointerLock(2, true, true, false)).toBe(true);
  });
  it("middle and other buttons never lock", () => {
    expect(wantsPointerLock(1, false, false, false)).toBe(false);
    expect(wantsPointerLock(4, false, false, false)).toBe(false);
  });
});

describe("a click or the end of a drag (user: a drag must not open the MS2 window)", () => {
  type Ev = { type: string; clientX: number; clientY: number; movementX: number; movementY: number; pointerId: number; pointerType: string; button: number; shiftKey: boolean; timeStamp: number; preventDefault(): void };
  let handlers: Map<string, ((e: Ev) => void)[]>;
  let clicks: [number, number, boolean][];
  let locked: boolean;
  const x0 = 100;
  const y0 = 200;

  beforeEach(() => {
    vi.useFakeTimers();
    handlers = new Map();
    clicks = [];
    locked = false;
    const listen = (type: string, fn: (e: Ev) => void): void => {
      handlers.set(type, [...(handlers.get(type) ?? []), fn]);
    };
    const canvas = {
      style: {},
      parentElement: null,
      clientWidth: 800,
      clientHeight: 600,
      addEventListener: listen,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
      releasePointerCapture: () => {},
      requestPointerLock: () => {
        locked = true;
      },
    };
    vi.stubGlobal("navigator", { webdriver: false });
    vi.stubGlobal("window", { addEventListener: () => {} });
    vi.stubGlobal("document", {
      createElement: () => ({ addEventListener: () => {}, style: {} }),
      get pointerLockElement() {
        return locked ? canvas : null;
      },
      exitPointerLock: () => {
        locked = false;
      },
    });
    attachCameraInput(canvas as unknown as HTMLCanvasElement, new OrbitCamera(), {
      meta: { mz_min: 0, mz_max: 1000, rt_min: 0, rt_max: 100 } as never,
      getTransform: () => ({ kx: 1, kz: 1, sx: 1, sz: 1 }),
      getTarget: () => ({ mz: 500, rt: 50 }),
      setTarget: () => {},
      requestRender: () => {},
      onClick: (x, y, shift) => clicks.push([x, y, shift]),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** press, move by each step 10 ms apart, release; true if it counted as a click */
  function press(steps: [number, number][], opts: { lock?: boolean; touch?: boolean; end?: string; button?: number; holdMs?: number; lateMs?: number } = {}): boolean {
    let x = x0;
    let y = y0;
    const fire = (type: string, mx = 0, my = 0): void => {
      // under pointer lock the position stays where the lock was taken
      const at = locked ? [x0, y0] : [x, y];
      const e: Ev = { type, clientX: at[0], clientY: at[1], movementX: mx, movementY: my, pointerId: 1, pointerType: opts.touch ? "touch" : "mouse", button: opts.button ?? 0, shiftKey: false, timeStamp: Date.now() - (opts.lateMs ?? 0) * (type === "pointerup" ? 1 : 0), preventDefault: () => {} };
      for (const fn of handlers.get(type) ?? []) fn(e);
    };
    fire("pointerdown");
    locked = locked && (opts.lock ?? false);
    for (const [mx, my] of steps) {
      vi.advanceTimersByTime(10);
      x += mx;
      y += my;
      fire("pointermove", mx, my);
    }
    vi.advanceTimersByTime(opts.holdMs ?? 0);
    fire(opts.end ?? "pointerup");
    const before = clicks.length;
    vi.advanceTimersByTime(1000);
    return clicks.length > before;
  }

  it("a click is a click, with a little jitter, with or without pointer lock, and by touch", () => {
    expect(press([])).toBe(true);
    expect(press([[1, 0], [-1, 1]])).toBe(true);
    expect(press([[1, 0], [1, 1]], { lock: true })).toBe(true);
    expect(press([[2, 1]], { touch: true })).toBe(true);
    expect(clicks[0]).toEqual([x0, y0, false]);
  });
  it("a quick click whose release is handled late (a slow frame) is still a click", () => {
    expect(press([], { holdMs: 900, lateMs: 850 })).toBe(true);
    expect(press([], { holdMs: 900 })).toBe(false); // held that long
  });
  it("a short quick drag under pointer lock is not a click", () => {
    expect(press([[20, 0], [10, 5]], { lock: true })).toBe(false);
    expect(press([[0, 5]], { lock: true })).toBe(false);
    expect(press([[10, 0], [10, 0]], { lock: true, button: 2 })).toBe(false);
  });
  it("a drag that ends where it began is not a click", () => {
    expect(press([[30, 0], [0, 20], [-30, -20]])).toBe(false);
    expect(press([[30, 0], [-30, 0]], { lock: true })).toBe(false);
    expect(press([[30, 0], [-30, 0]], { touch: true })).toBe(false);
  });
  it("a cancelled press, or a long one, is not a click; the press after a drag is judged afresh", () => {
    expect(press([], { end: "pointercancel" })).toBe(false);
    expect(press([], { holdMs: 500 })).toBe(false);
    expect(press([[40, 0]], { lock: true })).toBe(false);
    expect(press([], { lock: true })).toBe(true);
  });
});

describe("double-click glides to the point under the cursor and zooms in", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setup(webdriver: boolean) {
    vi.useFakeTimers();
    const handlers = new Map<string, ((e: unknown) => void)[]>();
    let locked = false;
    const canvas = {
      style: {},
      parentElement: null,
      clientWidth: 800,
      clientHeight: 600,
      addEventListener: (type: string, fn: (e: unknown) => void) => handlers.set(type, [...(handlers.get(type) ?? []), fn]),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
      releasePointerCapture: () => {},
      requestPointerLock: () => {
        locked = true; // real browsers: each press takes the lock (no dblclick event then)
      },
    };
    vi.stubGlobal("navigator", { webdriver });
    vi.stubGlobal("window", { addEventListener: () => {} });
    vi.stubGlobal("document", {
      createElement: () => ({ addEventListener: () => {}, style: {} }),
      get pointerLockElement() {
        return locked ? canvas : null;
      },
      exitPointerLock: () => {
        locked = false;
      },
    });
    const cam = new OrbitCamera();
    cam.setDistance(3);
    let target = { mz: 500, rt: 50 };
    const clicks: number[][] = [];
    const step = attachCameraInput(canvas as unknown as HTMLCanvasElement, cam, {
      meta: { mz_min: 0, mz_max: 1000, rt_min: 0, rt_max: 100 } as never,
      getTransform: () => ({ kx: 1, kz: 1, sx: 1, sz: 1 }),
      getTarget: () => target,
      setTarget: (mz, rt) => {
        target = { mz, rt };
      },
      requestRender: () => {},
      pickData: () => ({ mz: 600, rt: 70 }),
      onClick: (x, y) => clicks.push([x, y]),
    });
    const fire = (type: string, x: number, y: number): void => {
      const e = { type, clientX: x, clientY: y, movementX: 0, movementY: 0, pointerId: 1, pointerType: "mouse", button: 0, shiftKey: false, timeStamp: Date.now(), preventDefault: () => {} };
      for (const fn of handlers.get(type) ?? []) fn(e);
    };
    /** press and release; `gapMs` before the press */
    const click = (x: number, y: number, gapMs = 0): void => {
      vi.advanceTimersByTime(gapMs);
      fire("pointerdown", x, y);
      vi.advanceTimersByTime(60);
      fire("pointerup", x, y);
    };
    return { cam, step, click, clicks, target: () => target };
  }

  it("two quick clicks (pointer lock on each press, as in Chrome) glide to the point and halve the zoom target", () => {
    const { cam, step, click, clicks, target } = setup(false);
    click(400, 300);
    click(401, 300, 100);
    vi.advanceTimersByTime(1000);
    expect(clicks).toEqual([]); // a double click is not also a click
    expect(cam.distanceTarget).toBeCloseTo(3 * DOUBLE_CLICK_ZOOM);
    step(1000);
    const first = target();
    expect(first.mz).toBeGreaterThan(500); // on its way...
    expect(first.mz).toBeLessThan(600); // ...not there in one frame
    for (let t = 1016; t < 3000; t += 16) step(t);
    expect(target().mz).toBeCloseTo(600, 6);
    expect(target().rt).toBeCloseTo(70, 6);
  });

  it("an automated browser gets the move at once (the e2e tests read the camera straight away)", () => {
    const { click, target } = setup(true);
    click(400, 300);
    click(400, 300, 100);
    expect(target()).toEqual({ mz: 600, rt: 70 });
  });

  it("two clicks far apart, or slower than the click window, are two clicks", () => {
    const far = setup(false);
    far.click(400, 300);
    far.click(400 + DOUBLE_CLICK_PX + 20, 300, 100);
    vi.advanceTimersByTime(1000);
    expect(far.clicks.length).toBe(2);
    expect(far.cam.distanceTarget).toBeCloseTo(3);
    vi.unstubAllGlobals();
    const slow = setup(false);
    slow.click(400, 300);
    slow.click(400, 300, 600);
    vi.advanceTimersByTime(1000);
    expect(slow.clicks.length).toBe(2);
    expect(slow.cam.distanceTarget).toBeCloseTo(3);
  });
});
