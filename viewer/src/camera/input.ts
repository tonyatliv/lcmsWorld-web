import type { Meta } from "../format/meta.ts";
import type { OrbitCamera } from "./OrbitCamera.ts";
import { clampTarget, worldToMz, worldToRt, type WorldTransform } from "../coords.ts";

export interface InputHooks {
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

/** Wire mouse/keyboard camera input to a canvas (S7 step 3, C++ Camera.cpp semantics). */
export function attachCameraInput(canvas: HTMLCanvasElement, cam: OrbitCamera, h: InputHooks): void {
  let dragging: "rotate" | "pan" | null = null;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    dragging = e.button === 2 ? "pan" : e.button === 0 ? "rotate" : null;
    lastX = e.clientX;
    lastY = e.clientY;
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (dragging === "rotate") {
      cam.setAzimuth(cam.azimuth - dx * ROTATE_SPEED);
      cam.setElevation(cam.elevation - dy * ROTATE_SPEED);
    } else {
      panPixels(cam, h, dx, dy, canvas.clientHeight || 800);
    }
    h.requestRender();
  });

  const endDrag = (e: PointerEvent) => {
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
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
    cam.zoomBy(Math.exp(e.deltaY * 0.0015)); // multiplicative toward the target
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
    const cur = h.getTarget();
    let moved = true;
    switch (e.key) {
      case "ArrowLeft":
        setClamped(h, cur.mz - mx, cur.rt);
        break;
      case "ArrowRight":
        setClamped(h, cur.mz + mx, cur.rt);
        break;
      case "ArrowUp":
        setClamped(h, cur.mz, cur.rt - rt);
        break;
      case "ArrowDown":
        setClamped(h, cur.mz, cur.rt + rt);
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

function setClamped(h: InputHooks, mz: number, rt: number): void {
  const c = clampTarget(mz, rt, h.meta);
  h.setTarget(c.mz, c.rt);
}

/** Right-drag: move the target over the ground by screen pixels (C++ dragTranslate). */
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
  // ground "away" direction (from camera into the scene) and right direction
  const awayX = -Math.sin(az);
  const awayZ = -Math.cos(az);
  const rightX = awayZ; // rotate away by 90°: (x,z) -> (z,-x)
  const rightZ = -awayX;
  const wx = -dx * gs * rightX - dy * gs * awayX;
  const wz = -dx * gs * rightZ - dy * gs * awayZ;
  const t = h.getTransform();
  const cur = h.getTarget();
  setClamped(h, worldToMz(wx, cur.mz, t), worldToRt(wz, cur.rt, t));
}
