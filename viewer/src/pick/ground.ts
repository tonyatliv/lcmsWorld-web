// Ground-plane (y = 0) projection between data (m/z, RT or 1/K0) and canvas CSS pixels,
// shared by the MS2 precursor overlay (`app/ms2pane.ts`) and the ion-mobility view's
// hover read-out (`app/mobility.ts`). Pure math, no DOM.

import type { WorldTransform } from "../coords.ts";
import type { GroundProjection } from "../ms2/dots.ts";

/** The y = 0 ground plane's (m/z, RT) -> CSS pixel projection as linear forms
 * (see GroundProjection), from the frame's view-projection matrix. */
export function groundProjection(
  vp: Float32Array,
  t: WorldTransform,
  target: { mz: number; rt: number },
  cw: number,
  ch: number,
): GroundProjection {
  const kx = t.kx * t.sx;
  const kz = t.kz * t.sz;
  // clip = M * (x, 0, z, 1) with x = kx*(mz - tmz), z = kz*(rt - trt)
  const lin = (a: number, c: number, d: number): [number, number, number] => [
    a * kx,
    c * kz,
    d - a * kx * target.mz - c * kz * target.rt,
  ];
  const [cxm, cxr, cx0] = lin(vp[0], vp[8], vp[12]);
  const [cym, cyr, cy0] = lin(vp[1], vp[9], vp[13]);
  const [wm, wr, w0] = lin(vp[3], vp[11], vp[15]);
  // X = (cx/w * 0.5 + 0.5) * cw ; Y = (0.5 - cy/w * 0.5) * ch
  return {
    xm: 0.5 * cw * (cxm + wm),
    xr: 0.5 * cw * (cxr + wr),
    x0: 0.5 * cw * (cx0 + w0),
    ym: 0.5 * ch * (wm - cym),
    yr: 0.5 * ch * (wr - cyr),
    y0: 0.5 * ch * (w0 - cy0),
    wm,
    wr,
    w0,
  };
}

/** Ground (m/z, RT) under CSS pixel (X, Y), or null when that pixel does not see the ground. */
export function unprojectGround(p: GroundProjection, X: number, Y: number): [number, number] | null {
  // X*W = xm*m + xr*r + x0 and Y*W = ym*m + yr*r + y0, W = wm*m + wr*r + w0
  const a = p.xm - X * p.wm;
  const b = p.xr - X * p.wr;
  const e = X * p.w0 - p.x0;
  const c = p.ym - Y * p.wm;
  const d = p.yr - Y * p.wr;
  const f = Y * p.w0 - p.y0;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-30) return null;
  const mz = (e * d - b * f) / det;
  const rt = (a * f - e * c) / det;
  if (!(p.wm * mz + p.wr * rt + p.w0 > 0)) return null;
  return [mz, rt];
}
