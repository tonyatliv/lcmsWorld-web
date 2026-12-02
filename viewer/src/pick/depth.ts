// Depth picking, the maths (no GL): which pixels to draw, how depth is stored in a colour,
// and how a pixel's depth becomes a world point. The C++ viewer reads the depth buffer in a
// 5 x 5 window round the cursor and uses the nearest depth (Input2.cpp); WebGL cannot read
// the depth buffer, so the tile shaders write their depth as a colour instead
// (`uPickDepth`, render/shaders.ts) and render/depthPick.ts reads that back.

import { mat4 } from "gl-matrix";

/** Side of the pick window in drawing-buffer pixels (C++: xs = ys = 5). */
export const PICK_WINDOW = 5;

/** 24-bit depth packed in R, G, B by the shaders' packDepth24; alpha 0 means nothing drawn. */
export function decodeDepth24(r: number, g: number, b: number): number {
  return (r * 65536 + g * 256 + b) / 16777215;
}

/**
 * The nearest depth among the window's pixels (RGBA8, row 0 at the bottom, as readPixels
 * returns it), and the pixel it came from; null when no pixel was drawn.
 */
export function nearestDepth(pixels: Uint8Array, size: number): { depth: number; ix: number; iy: number } | null {
  let best: { depth: number; ix: number; iy: number } | null = null;
  for (let iy = 0; iy < size; iy++) {
    for (let ix = 0; ix < size; ix++) {
      const o = (iy * size + ix) * 4;
      if (pixels[o + 3] === 0) continue;
      const depth = decodeDepth24(pixels[o], pixels[o + 1], pixels[o + 2]);
      if (!best || depth < best.depth) best = { depth, ix, iy };
    }
  }
  return best;
}

/** The pick window: `size` drawing-buffer pixels centred on (cx, cy) (y down) of a W x H buffer. */
export interface PickWindow {
  cx: number;
  cy: number;
  size: number;
  bufferW: number;
  bufferH: number;
}

/**
 * The view-projection that draws only the pick window, scaled up to fill a size x size
 * target (like gluPickMatrix). Depth is unchanged, so the window's pixels get exactly the
 * depths the full frame has there.
 */
export function pickMatrix(vp: ArrayLike<number>, w: PickWindow): mat4 {
  const ncx = (2 * w.cx) / w.bufferW - 1;
  const ncy = 1 - (2 * w.cy) / w.bufferH;
  const sx = w.size / w.bufferW; // half-width of the window in NDC
  const sy = w.size / w.bufferH;
  // clip' = M * clip with x' = (x - ncx * w) / sx, y' = (y - ncy * w) / sy (column-major)
  const m = mat4.fromValues(1 / sx, 0, 0, 0, 0, 1 / sy, 0, 0, 0, 0, 1, 0, -ncx / sx, -ncy / sy, 0, 1);
  return mat4.multiply(mat4.create(), m, vp as mat4);
}

/** NDC (x, y) of the centre of window pixel (ix, iy); iy counts from the bottom row. */
export function windowPixelNdc(w: PickWindow, ix: number, iy: number): [number, number] {
  const x = w.cx - w.size / 2 + ix + 0.5;
  const y = w.cy + w.size / 2 - (iy + 0.5); // buffer y down
  return [(2 * x) / w.bufferW - 1, 1 - (2 * y) / w.bufferH];
}

/** The inverse of a view-projection, in 64-bit floats (unprojecting near the far plane is sensitive). */
export function invertVp(vp: ArrayLike<number>): Float64Array | null {
  const out = new Float64Array(16);
  return mat4.invert(out as unknown as mat4, Float64Array.from(vp) as unknown as mat4) ? out : null;
}

/** World point (camera-relative) at NDC (x, y) and window depth (0..1), through the inverse view-projection. */
export function unprojectDepth(invVp: ArrayLike<number>, ndcX: number, ndcY: number, depth: number): [number, number, number] | null {
  const z = depth * 2 - 1;
  const m = invVp;
  const x = m[0] * ndcX + m[4] * ndcY + m[8] * z + m[12];
  const y = m[1] * ndcX + m[5] * ndcY + m[9] * z + m[13];
  const zz = m[2] * ndcX + m[6] * ndcY + m[10] * z + m[14];
  const w = m[3] * ndcX + m[7] * ndcY + m[11] * z + m[15];
  if (!(Math.abs(w) > 1e-300)) return null;
  return [x / w, y / w, zz / w];
}

/**
 * Tiles whose screen rectangle may contain the window (the box's eight corners projected;
 * a corner behind the camera keeps the tile). Only these are drawn in the pick pass.
 * Boxes are camera-relative world [x0, x1, 0, maxHeight, z0, z1].
 */
export function tilesUnderWindow(
  tiles: Iterable<{ idx: number; box: [number, number, number, number] }>, // x0, x1, z0, z1
  maxHeight: number,
  vp: ArrayLike<number>,
  w: PickWindow,
): Set<number> {
  const out = new Set<number>();
  const half = w.size / 2;
  const wx0 = w.cx - half;
  const wx1 = w.cx + half;
  const wy0 = w.cy - half;
  const wy1 = w.cy + half;
  for (const { idx, box } of tiles) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let behind = false;
    for (const x of [box[0], box[1]])
      for (const y of [0, maxHeight])
        for (const z of [box[2], box[3]]) {
          const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
          if (!(cw > 0)) {
            behind = true;
            continue;
          }
          const sx = (((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw) * 0.5 + 0.5) * w.bufferW;
          const sy = (0.5 - ((vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw) * 0.5) * w.bufferH;
          minX = Math.min(minX, sx);
          maxX = Math.max(maxX, sx);
          minY = Math.min(minY, sy);
          maxY = Math.max(maxY, sy);
        }
    if (behind || (maxX >= wx0 && minX <= wx1 && maxY >= wy0 && minY <= wy1)) out.add(idx);
  }
  return out;
}

/**
 * A surface hit moved a quarter of a pixel further along the view ray, so it lies inside the
 * body it was read from: a hit exactly on a body's face can otherwise round to just outside
 * it (into the neighbouring scan or m/z gap). fovY: the camera's vertical field of view.
 */
export function insideSurface(eye: ArrayLike<number>, p: [number, number, number], viewH: number, fovY: number): [number, number, number] {
  const d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!(len > 0)) return p;
  const pixel = (2 * Math.tan(fovY / 2) * len) / viewH; // world size of one pixel at the hit
  const k = (0.25 * pixel) / len;
  return [p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k];
}
