import { OrbitCamera } from "../camera/OrbitCamera.ts";

/**
 * F5 orientation marker (C++ Render.cpp:692-758 drawCubeMeshDirection, top-left,
 * camera rotation only). A 96x96 CSS-px canvas; three arrows from the centre
 * using only the rotation part of the view matrix (orthographic); arrows
 * pointing away from the viewer are drawn at 50 % opacity.
 */

export interface Arrow2D {
  x: number; // tip in unit box, screen coords (y down)
  y: number;
  depth: number; // camera-space z of the tip; < 0 points away from the viewer
  label: string;
}

/**
 * Pure: the three unit arrow tips for a given azimuth/elevation.
 * +x world = m/z, +z world = time, +y world = intensity.
 */
export function orientationArrows(azimuth: number, elevation: number): Arrow2D[] {
  const cam = new OrbitCamera();
  cam.setAzimuth(azimuth);
  cam.setElevation(elevation);
  const v = cam.view();
  // rotation part only (lookAt: orthonormal, no scale)
  const r00 = v[0], r01 = v[4], r02 = v[8];
  const r10 = v[1], r11 = v[5], r12 = v[9];
  const r20 = v[2], r21 = v[6], r22 = v[10];
  const axes: [number, number, number, string][] = [
    [1, 0, 0, "m/z"],
    [0, 0, 1, "time"],
    [0, 1, 0, "int."],
  ];
  return axes.map(([ax, ay, az, label]) => {
    const cx = r00 * ax + r01 * ay + r02 * az; // camera x
    const cy = r10 * ax + r11 * ay + r12 * az; // camera y (up)
    const cz = r20 * ax + r21 * ay + r22 * az; // camera z (+ toward the viewer)
    return { x: cx, y: -cy, depth: cz, label };
  });
}

export interface OrientationMarker {
  el: HTMLCanvasElement;
  /** redraw when azimuth/elevation/ink change */
  draw: (azimuth: number, elevation: number, ink: string) => void;
}

const SIZE = 96;

export function createOrientationMarker(): OrientationMarker {
  const el = document.createElement("canvas");
  el.id = "orient";
  el.title = "orientation";
  const ctx = el.getContext("2d")!;
  let lastSig = "";
  const draw = (azimuth: number, elevation: number, ink: string): void => {
    const sig = `${azimuth.toFixed(6)},${elevation.toFixed(6)},${ink}`;
    if (sig === lastSig) return; // redraw only when it changes
    lastSig = sig;
    const dpr = window.devicePixelRatio || 1;
    el.width = SIZE * dpr;
    el.height = SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    const cx = SIZE / 2;
    const cy = SIZE / 2;
    const len = 30;
    const arrows = orientationArrows(azimuth, elevation).sort((a, b) => a.depth - b.depth);
    ctx.font = "11px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const a of arrows) {
      const away = a.depth < 0;
      ctx.globalAlpha = away ? 0.5 : 1;
      ctx.strokeStyle = ink;
      ctx.fillStyle = ink;
      const tx = cx + a.x * len;
      const ty = cy + a.y * len;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      // arrow head: two short strokes along the arrow direction
      const ux = a.x;
      const uy = a.y;
      const ul = Math.hypot(ux, uy) || 1;
      const px = -uy / ul;
      const py = ux / ul;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - (ux / ul) * 7 + px * 3.5, ty - (uy / ul) * 7 + py * 3.5);
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - (ux / ul) * 7 - px * 3.5, ty - (uy / ul) * 7 - py * 3.5);
      ctx.stroke();
      ctx.fillText(a.label, tx + (ux / ul) * 12, ty + (uy / ul) * 12);
    }
    ctx.globalAlpha = 1;
  };
  return { el, draw };
}
