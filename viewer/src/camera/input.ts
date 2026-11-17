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
      setClamped(h, cur.mz + pend.mz * k, cur.rt + pend.rt * k);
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

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    grabBelow = e.clientY - rect.top > canvas.clientHeight / 2;
    // Pointer lock keeps the cursor inside the window while dragging (the C++
    // app could confine it too). Headless browsers (the e2e run) crash or
    // misreport under pointer lock, so only take it outside automation;
    // setPointerCapture above already keeps the drag itself alive.
    if (!navigator.webdriver) {
      try {
        void canvas.requestPointerLock();
      } catch {
        /* refused; capture alone still works */
      }
    }
    dragging = e.button === 2 ? "pan" : e.button === 0 ? "rotate" : null;
    lastX = e.clientX;
    lastY = e.clientY;
  });

  canvas.addEventListener("pointermove", (e) => {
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
    cam.zoomToward(Math.exp(e.deltaY * 0.0015)); // animated multiplicative zoom (G-fix3)
    h.requestRender();
  });

  canvas.addEventListener("dblclick", (e) => {
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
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
    const target = clampTarget(mz, rt, h.meta);
    pend.panX = pend.panY = pend.mz = pend.rt = 0; // a jump cancels any pan still easing out
    h.setTarget(target.mz, target.rt);
    h.requestRender();
  });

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
  const wz = -dx * gs * rightZ + dy * gs * awayZ;
  const t = h.getTransform();
  const cur = h.getTarget();
  setClamped(h, worldToMz(wx, cur.mz, t), worldToRt(wz, cur.rt, t));
}
