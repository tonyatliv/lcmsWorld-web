import type { Meta } from "../format/meta.ts";
import type { OrbitCamera } from "./OrbitCamera.ts";
import { clampTarget, worldToMz, worldToRt, type WorldTransform } from "../coords.ts";

export interface InputHooks {
  /** the current view meta: must stay fresh (a getter) - attach happens once (fixes.md F5) */
  meta: Meta;
  getTransform(): WorldTransform;
  getTarget(): { mz: number; rt: number };
  setTarget(mz: number, rt: number): void;
  requestRender(): void;
  /** optional S11 override: pick data (mz, rt) under a screen point */
  pickData?(px: number, py: number): { mz: number; rt: number } | null;
  /** F6 (D3): stretch sliders by keyboard/wheel, slider units per event */
  adjustStretch?(axis: "sx" | "sy" | "sz", delta: number): void;
  /** Shift+wheel: stretch the magnify lens one wheel step (+1 more, -1 less); returns
   * false when there is no lens (the wheel then zooms as usual) */
  adjustMagnify?(dir: number): boolean;
  /** how stretched the time axis is around the target (the magnify lens; 1 = not):
   * panning along time is divided by it, so the data moves at its stretched scale */
  timeStretch?(): number;
  /** MS2 view 1.8: a click (< 4 px, < 400 ms, not the first half of a double click) */
  onClick?(px: number, py: number, shift: boolean): void;
  /** MS2 view 1.8: Shift+left-drag rectangle on the ground (canvas CSS pixels) */
  onBoxSelect?(x0: number, y0: number, x1: number, y1: number): void;
  /** Bind global window arrow/W/S keyboard controls (default true; false on secondary views). */
  keyboard?: boolean;
  /** Append the touch `#drag-mode` toggle button to the canvas parent (default true). */
  dragModeButton?: boolean;
}

const ROTATE_SPEED = 0.006; // radians per pixel (C++ Globals::mouseSpeed equivalent)
const ARROW_STEP = 0.02; // fraction of span per key press

/**
 * Camera smoothing: rotation, panning and arrow-key moves are not applied at once but
 * eased in, so the view glides instead of following every mouse event exactly.
 * The value is the time constant in milliseconds: about 63 % of a movement is applied
 * after this long, 95 % after three times this long. 0 = no smoothing.
 * (Wheel zoom has its own easing in OrbitCamera.stepZoom.)
 */
export const CAMERA_SMOOTHING_MS = 60;
/** a double-click zooms in by this factor of the camera distance, toward the point it aims at */
export const DOUBLE_CLICK_ZOOM = 0.5;
/** the second click of a double click lands within this many px of the first */
export const DOUBLE_CLICK_PX = 10;

/**
 * Part of a pending movement to apply for a frame that lasted dtMs: exponential ease
 * with time constant tauMs. Independent of the frame rate: two 8 ms frames apply the
 * same total as one 16 ms frame.
 */
export function easeFraction(dtMs: number, tauMs: number): number {
  if (tauMs <= 0) return 1;
  return 1 - Math.exp(-Math.max(0, dtMs) / tauMs);
}

/**
 * PLAN_CAMERA 1.6: pointer lock belongs to the rotate/pan drag path only. Taking it
 * before the Shift+left-drag box branch made the cursor disappear and clientX/Y freeze
 * in real browsers, so the MS2 selection box never grew and the release counted as a
 * click (e2e missed it: lock is skipped under navigator.webdriver).
 */
export function wantsPointerLock(
  button: number,
  shiftKey: boolean,
  hasBoxSelect: boolean,
  webdriver: boolean,
): boolean {
  if (webdriver) return false;
  if (button === 0 && shiftKey && hasBoxSelect) return false;
  return button === 0 || button === 2;
}

/**
 * Wire mouse/keyboard camera input to a canvas (S7 step 3, C++ Camera.cpp semantics).
 * Returns the smoothing step: call it once per rendered frame with performance.now();
 * it applies the next part of any pending movement and returns true while more remains.
 */
export function attachCameraInput(
  canvas: HTMLCanvasElement,
  cam: OrbitCamera,
  h: InputHooks,
): (nowMs: number) => boolean {
  // Automated browsers (the e2e run) get every movement at once: the tests read the
  // camera straight after an input event.
  const tau = navigator.webdriver ? 0 : CAMERA_SMOOTHING_MS;
  // movement received but not yet applied
  const pend = { az: 0, el: 0, panX: 0, panY: 0, mz: 0, rt: 0 };
  let lastStep = 0;
  const step = (nowMs: number): boolean => {
    const idle = pend.az === 0 && pend.el === 0 && pend.panX === 0 && pend.panY === 0 && pend.mz === 0 && pend.rt === 0;
    // after a pause the first frame counts as one 60 Hz frame; long frames are capped
    const dt = lastStep === 0 || nowMs - lastStep > 100 ? 16.7 : Math.min(nowMs - lastStep, 50);
    lastStep = nowMs;
    if (idle) return false;
    let k = easeFraction(dt, tau);
    // close enough to finished: apply the rest (0.02 degrees, 1/20 pixel, 1e-6 of the span)
    const spanMz = h.meta.mz_max - h.meta.mz_min;
    const spanRt = h.meta.rt_max - h.meta.rt_min;
    if (
      Math.abs(pend.az) < 3e-4 && Math.abs(pend.el) < 3e-4 &&
      Math.abs(pend.panX) < 0.05 && Math.abs(pend.panY) < 0.05 &&
      Math.abs(pend.mz) <= spanMz * 1e-6 && Math.abs(pend.rt) <= spanRt * 1e-6
    ) {
      k = 1;
    }
    if (pend.az !== 0 || pend.el !== 0) {
      cam.setAzimuth(cam.azimuth + pend.az * k);
      cam.setElevation(cam.elevation + pend.el * k);
    }
    if (pend.panX !== 0 || pend.panY !== 0) {
      panPixels(cam, h, pend.panX * k, pend.panY * k, canvas.clientHeight || 800);
    }
    if (pend.mz !== 0 || pend.rt !== 0) {
      const cur = h.getTarget();
      setClamped(h, cur.mz + pend.mz * k, cur.rt + (pend.rt * k) / (h.timeStretch?.() ?? 1));
    }
    for (const key of ["az", "el", "panX", "panY", "mz", "rt"] as const) pend[key] = k >= 1 ? 0 : pend[key] * (1 - k);
    return k < 1;
  };
  /** queue a movement; without smoothing it is applied immediately */
  const queue = (): void => {
    if (tau <= 0) step(performance.now());
    h.requestRender();
  };

  let dragging: "rotate" | "pan" | null = null;
  let lastX = 0;
  let lastY = 0;
  // C++ (Camera.cpp): rotation is a grab of the world about the target, so its
  // sign depends on which half of the screen the pointer grabbed: lower half,
  // drag left turns the world clockwise; upper half it reverses. Pointer lock
  // (while dragging) keeps the cursor inside the window.
  let grabBelow = true;

  // Touch: one finger drags (rotate, or move when swapped), two fingers pinch to zoom.
  // The mode button (bottom right of the view) swaps what the left button / one finger does.
  let swapped = false;
  const touches = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  canvas.style.touchAction = "none";
  if (h.dragModeButton !== false) {
    const modeBtn = document.createElement("button");
    modeBtn.id = "drag-mode";
    modeBtn.type = "button";
    modeBtn.title = "Swap what dragging does: rotate or move";
    const modeLabel = (): void => {
      modeBtn.textContent = swapped ? "Drag: move" : "Drag: rotate";
    };
    modeLabel();
    modeBtn.addEventListener("click", () => {
      swapped = !swapped;
      modeLabel();
    });
    canvas.parentElement?.append(modeBtn);
  }
  const pinchSpan = (): number => {
    const p = [...touches.values()];
    return p.length < 2 ? 0 : Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  };
  const oneFinger = (): "rotate" | "pan" => (swapped ? "pan" : "rotate");

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  // MS2 view 1.8: click (with the double-click window respected) and Shift+drag
  // box selection. A click is down+up with < 4 px movement and < 400 ms,
  // delivered after 250 ms so a double click (retarget above) does not also pick.
  let downPt: { x: number; y: number; t: number; shift: boolean } | null = null;
  // Times are when the events happened (timeStamp), not when they were handled: a slow frame
  // between press and release must not turn a quick click into a long one.
  // The movement of the press, for telling a click from a drag: the farthest it got from
  // where it began. Not the distance from start to end: under pointer lock clientX/Y do
  // not move, so every short drag looked like a click, and a drag can end where it began.
  let moveX = 0;
  let moveY = 0;
  let travel = 0;
  const pressed = (): void => {
    moveX = moveY = travel = 0;
  };
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  let suppressClick = false; // second press of a double click: never pick
  /** where the last click was released (client px): a second press near it makes a double click */
  let lastClickAt: [number, number] = [NaN, NaN];
  let boxMode = false;
  let boxEl: HTMLElement | null = null;
  const boxStart = { x: 0, y: 0 };
  const clearBox = (): void => {
    if (boxEl) {
      boxEl.remove();
      boxEl = null;
    }
  };

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === "touch") {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size >= 2) {
        dragging = null;
        pinchDist = pinchSpan();
        downPt = null; // a second finger: this gesture is never a tap
        suppressClick = true;
        return;
      }
      if (clickTimer !== null) {
        clearTimeout(clickTimer); // second tap of a double tap: dblclick retargets instead
        clickTimer = null;
        suppressClick = true;
      }
      // a one-finger tap must behave like a mouse click (endDrag uses downPt):
      // this is how the spectrum pane opens on touch screens
      downPt = { x: e.clientX, y: e.clientY, t: e.timeStamp, shift: false };
      pressed();
      const r = canvas.getBoundingClientRect();
      grabBelow = e.clientY - r.top > canvas.clientHeight / 2;
      dragging = oneFinger();
      lastX = e.clientX;
      lastY = e.clientY;
      return;
    }
    const rect = canvas.getBoundingClientRect();
    grabBelow = e.clientY - rect.top > canvas.clientHeight / 2;
    const boxPath = e.button === 0 && e.shiftKey && (h.onBoxSelect || h.onClick);
    // Pointer lock keeps the cursor inside the window while dragging (the C++
    // app could confine it too). Headless browsers (the e2e run) crash or
    // misreport under pointer lock, so only take it outside automation;
    // setPointerCapture above already keeps the drag itself alive.
    // PLAN_CAMERA 1.6: the Shift+drag box path must not take the lock (the
    // cursor disappears and clientX/Y freeze, so the box never grows).
    if (wantsPointerLock(e.button, e.shiftKey, h.onBoxSelect !== undefined || h.onClick !== undefined, navigator.webdriver)) {
      try {
        void canvas.requestPointerLock();
      } catch {
        /* refused; capture alone still works */
      }
    }
    if (boxPath) {
      // Shift+left-drag: box selection instead of rotating. A press-release
      // under 4 px is a Shift+click (toggle add), not a box.
      boxMode = true;
      downPt = { x: e.clientX, y: e.clientY, t: e.timeStamp, shift: true };
      const rect = canvas.getBoundingClientRect();
      boxStart.x = e.clientX - rect.left;
      boxStart.y = e.clientY - rect.top;
      boxEl = document.createElement("div");
      boxEl.className = "ms2-box";
      canvas.parentElement?.append(boxEl);
      updateBox(e.clientX - rect.left, e.clientY - rect.top);
      return;
    }
    if (clickTimer !== null && Math.hypot(e.clientX - lastClickAt[0], e.clientY - lastClickAt[1]) <= DOUBLE_CLICK_PX) {
      clearTimeout(clickTimer); // a second press inside the window: a double click, not a pick
      clickTimer = null;
      suppressClick = true;
    }
    downPt = { x: e.clientX, y: e.clientY, t: e.timeStamp, shift: e.shiftKey };
    pressed();
    const left: "rotate" | "pan" = swapped ? "pan" : "rotate";
    const right: "rotate" | "pan" = swapped ? "rotate" : "pan";
    dragging = e.button === 2 ? right : e.button === 0 ? left : null;
    lastX = e.clientX;
    lastY = e.clientY;
  });

  const updateBox = (x: number, y: number): void => {
    if (!boxEl) return;
    const x0 = Math.min(boxStart.x, x);
    const x1 = Math.max(boxStart.x, x);
    const y0 = Math.min(boxStart.y, y);
    const y1 = Math.max(boxStart.y, y);
    boxEl.style.left = `${x0}px`;
    boxEl.style.top = `${y0}px`;
    boxEl.style.width = `${x1 - x0}px`;
    boxEl.style.height = `${y1 - y0}px`;
  };

  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") {
      const t = touches.get(e.pointerId);
      if (!t) return;
      t.x = e.clientX;
      t.y = e.clientY;
      if (touches.size >= 2) {
        const d = pinchSpan();
        if (pinchDist > 0 && d > 0) {
          cam.zoomToward(pinchDist / d);
          h.requestRender();
        }
        pinchDist = d;
        return;
      }
    }
    if (boxMode) {
      const rect = canvas.getBoundingClientRect();
      updateBox(e.clientX - rect.left, e.clientY - rect.top);
      return;
    }
    if (!dragging) return;
    let dx: number;
    let dy: number;
    if (document.pointerLockElement === canvas) {
      dx = e.movementX;
      dy = e.movementY;
    } else {
      dx = e.clientX - lastX;
      dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
    }
    moveX += dx;
    moveY += dy;
    travel = Math.max(travel, Math.hypot(moveX, moveY));
    if (dragging === "rotate") {
      const s = grabBelow ? 1 : -1;
      pend.az -= s * dx * ROTATE_SPEED;
      pend.el += s * dy * ROTATE_SPEED;
    } else {
      pend.panX += dx;
      pend.panY += dy;
    }
    queue();
  });

  const endDrag = (e: PointerEvent) => {
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    if (boxMode) {
      boxMode = false;
      const rect = canvas.getBoundingClientRect();
      const x1 = e.clientX - rect.left;
      const y1 = e.clientY - rect.top;
      clearBox();
      if (Math.abs(x1 - boxStart.x) >= 4 && Math.abs(y1 - boxStart.y) >= 4) {
        h.onBoxSelect?.(boxStart.x, boxStart.y, x1, y1);
      } else if (downPt && h.onClick) {
        // Shift+click: toggle the nearest spectrum in the selection
        const dur = e.timeStamp - downPt.t;
        const shift = downPt.shift;
        downPt = null;
        if (dur < 400) {
          if (clickTimer !== null) clearTimeout(clickTimer);
          clickTimer = setTimeout(() => {
            clickTimer = null;
            h.onClick?.(x1, y1, shift);
          }, 250);
        }
      }
      return;
    }
    if (downPt) {
      const moved = Math.max(travel, Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y));
      const dur = e.timeStamp - downPt.t;
      const shift = downPt.shift;
      const px = e.clientX;
      const py = e.clientY;
      downPt = null;
      const quick = moved < 4 && dur < 400 && e.type !== "pointercancel";
      const rect = canvas.getBoundingClientRect();
      if (quick && suppressClick) {
        doubleClickAt(px - rect.left, py - rect.top); // the second click of a double click
      } else if (quick) {
        // a click, delivered after 250 ms unless a second press makes it a double click
        lastClickAt = [px, py];
        clickTimer = setTimeout(() => {
          clickTimer = null;
          h.onClick?.(px - rect.left, py - rect.top, shift);
        }, 250);
      }
    }
    suppressClick = false;
    if (e.pointerType === "touch") {
      touches.delete(e.pointerId);
      pinchDist = 0;
      const rest = [...touches.values()];
      if (rest.length === 1) {
        // back to a one-finger drag from where the remaining finger is
        dragging = oneFinger();
        lastX = rest[0].x;
        lastY = rest[0].y;
        return;
      }
    }
    dragging = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    // F6 (D3): Ctrl+wheel m/z stretch, Ctrl+Shift+wheel time stretch (Input2.cpp:142)
    if ((e.ctrlKey || e.metaKey) && h.adjustStretch && e.deltaY !== 0) {
      h.adjustStretch(e.shiftKey ? "sz" : "sx", (e.deltaY < 0 ? 1 : -1) * 0.1);
      h.requestRender();
      return;
    }
    // Shift+wheel stretches the magnify lens (app/magnify.ts); browsers may report a
    // Shift+wheel as a sideways scroll (deltaX), so either delta counts
    const shiftDelta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
    if (e.shiftKey && !e.altKey && h.adjustMagnify && shiftDelta !== 0 && h.adjustMagnify(shiftDelta < 0 ? 1 : -1)) {
      h.requestRender();
      return;
    }
    cam.zoomToward(Math.exp(e.deltaY * 0.0015)); // animated multiplicative zoom (G-fix3)
    h.requestRender();
  });

  /**
   * Double-click at canvas px (px, py): glide to the point there and zoom in. Detected from
   * the pointer events (endDrag), not the browser's dblclick: with pointer lock taken on each
   * press and released on each release, Chrome does not reliably send click or dblclick
   * (user report 2026-11-27; e2e missed it, as the lock is skipped under automation).
   */
  const doubleClickAt = (px: number, py: number): void => {
    const rect = canvas.getBoundingClientRect();
    let mz: number;
    let rt: number;
    const picked = h.pickData?.(px, py);
    if (picked) {
      mz = picked.mz;
      rt = picked.rt;
    } else {
      const hit = cam.rayToGround(px, py, rect.width, rect.height);
      if (!hit) return;
      const t = h.getTransform();
      const g = clampTarget(worldToMz(hit.x, h.getTarget().mz, t), worldToRt(hit.z, h.getTarget().rt, t), h.meta);
      mz = g.mz;
      rt = g.rt;
    }
    // glide to the point and zoom in (user, 2026-11-27): the move eases like a pan, the
    // zoom like the wheel's; a new move replaces any pan still easing out
    const target = clampTarget(mz, rt, h.meta);
    const cur = h.getTarget();
    pend.panX = pend.panY = 0;
    pend.mz = target.mz - cur.mz;
    pend.rt = target.rt - cur.rt;
    cam.zoomToward(DOUBLE_CLICK_ZOOM);
    queue();
    h.requestRender();
  };

  if (h.keyboard !== false) {
    window.addEventListener("keydown", (e) => {
      // never treat typing in a field (file input, dialog inputs) as camera keys (F2)
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      // F6 (D3): Ctrl-arrow stretch before plain-arrow panning (0.1 units/event,
      // key repeat gives continuous change; clamped in the hook)
      if ((e.ctrlKey || e.metaKey) && h.adjustStretch) {
        let axis: "sx" | "sy" | "sz" | null = null;
        let delta = 0;
        switch (e.key) {
          case "ArrowLeft":
            axis = "sx";
            delta = -0.1;
            break;
          case "ArrowRight":
            axis = "sx";
            delta = 0.1;
            break;
          case "ArrowUp":
            axis = e.shiftKey ? "sz" : "sy";
            delta = 0.1;
            break;
          case "ArrowDown":
            axis = e.shiftKey ? "sz" : "sy";
            delta = -0.1;
            break;
        }
        if (axis) {
          e.preventDefault();
          h.adjustStretch(axis, delta);
          h.requestRender();
          return;
        }
      }
      const mx = (h.meta.mz_max - h.meta.mz_min) * ARROW_STEP;
      const rt = (h.meta.rt_max - h.meta.rt_min) * ARROW_STEP;
      let moved = true;
      switch (e.key) {
        case "ArrowLeft":
          pend.mz -= mx;
          queue();
          break;
        case "ArrowRight":
          pend.mz += mx;
          queue();
          break;
        case "ArrowUp":
          pend.rt -= rt;
          queue();
          break;
        case "ArrowDown":
          pend.rt += rt;
          queue();
          break;
        case "w":
        case "W":
          cam.zoomBy(0.9);
          break;
        case "s":
        case "S":
          cam.zoomBy(1.1);
          break;
        default:
          moved = false;
      }
      if (moved) {
        e.preventDefault();
        h.requestRender();
      }
    });
  }
  return step;
}

function setClamped(h: InputHooks, mz: number, rt: number): void {
  const c = clampTarget(mz, rt, h.meta);
  h.setTarget(c.mz, c.rt);
}

/** Right-drag: move the target over the ground by screen pixels (C++ dragTranslate).
 * The world follows the cursor, so the camera moves the opposite way. */
function panPixels(
  cam: OrbitCamera,
  h: InputHooks,
  dx: number,
  dy: number,
  heightPx: number,
): void {
  // world units per pixel on the ground plane at the target distance
  const gs = (2 * Math.tan(Math.PI / 8) * cam.distance) / heightPx;
  const az = cam.azimuth;
  // ground "away" direction (from camera into the scene = screen up) and the
  // screen-right direction: rotate away by +90 deg, (x,z) -> (-z, x)
  const awayX = -Math.sin(az);
  const awayZ = -Math.cos(az);
  const rightX = -awayZ;
  const rightZ = awayX;
  const wx = -dx * gs * rightX + dy * gs * awayX;
  const wz = (-dx * gs * rightZ + dy * gs * awayZ) / (h.timeStretch?.() ?? 1);
  const t = h.getTransform();
  const cur = h.getTarget();
  setClamped(h, worldToMz(wx, cur.mz, t), worldToRt(wz, cur.rt, t));
}
