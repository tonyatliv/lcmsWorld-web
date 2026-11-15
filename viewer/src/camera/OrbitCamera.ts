import { mat4, vec3 } from "gl-matrix";

/**
 * Orbit camera (S7). The data target is the world origin; position is spherical
 * (distance, azimuth, elevation). Perspective 45° FOV, near = distance/100,
 * far = distance*100 (PLAN B7/S7).
 */

export const MIN_ELEVATION = (2 * Math.PI) / 180;
export const MAX_ELEVATION = (89 * Math.PI) / 180;
export const MIN_DISTANCE = 0.001; // deep enough to frame single data points (C++ parity)
export const MAX_DISTANCE = 100;

export class OrbitCamera {
  distance = 3;
  azimuth = 0;
  elevation = 0.7;

  setElevation(e: number): void {
    this.elevation = Math.min(Math.max(e, MIN_ELEVATION), MAX_ELEVATION);
  }

  setAzimuth(a: number): void {
    this.azimuth = a % (2 * Math.PI);
    if (this.azimuth < 0) this.azimuth += 2 * Math.PI;
  }

  setDistance(d: number): void {
    this.distance = Math.min(Math.max(d, MIN_DISTANCE), MAX_DISTANCE);
  }

  /** Multiplicative wheel zoom toward the target (S7: multiplicative). */
  zoomBy(factor: number): void {
    this.setDistance(this.distance * factor);
  }

  eye(): vec3 {
    const ce = Math.cos(this.elevation);
    return [
      Math.sin(this.azimuth) * ce * this.distance,
      Math.sin(this.elevation) * this.distance,
      Math.cos(this.azimuth) * ce * this.distance,
    ];
  }

  view(): mat4 {
    return mat4.lookAt(mat4.create(), this.eye(), [0, 0, 0], [0, 1, 0]);
  }

  projection(width: number, height: number): mat4 {
    return mat4.perspective(
      mat4.create(),
      Math.PI / 4, // 45°
      width / height,
      this.distance / 100,
      this.distance * 100,
    );
  }

  viewProjection(width: number, height: number): mat4 {
    return mat4.multiply(mat4.create(), this.projection(width, height), this.view());
  }

  /**
   * Ground point (world y = 0) under a pixel. Returns null if the ray does not
   * hit the ground plane. `flipY`: pixels are top-left, NDC y is up.
   */
  /** Unproject a screen point to a camera-relative world ray (origin, dir). */
  ray(
    px: number,
    py: number,
    width: number,
    height: number,
  ): { o: vec3; d: vec3 } | null {
    const invVP = mat4.invert(mat4.create(), this.viewProjection(width, height));
    if (!invVP) return null;
    const ndcX = (2 * px) / width - 1;
    const ndcY = 1 - (2 * py) / height;
    const near = vec3.transformMat4(vec3.create(), [ndcX, ndcY, -1], invVP);
    const far = vec3.transformMat4(vec3.create(), [ndcX, ndcY, 1], invVP);
    return { o: near, d: [far[0] - near[0], far[1] - near[1], far[2] - near[2]] };
  }

  rayToGround(
    px: number,
    py: number,
    width: number,
    height: number,
  ): { x: number; z: number } | null {
    const r = this.ray(px, py, width, height);
    if (!r) return null;
    if (Math.abs(r.d[1]) < 1e-12) return null;
    const t = -r.o[1] / r.d[1];
    if (t < 0) return null;
    return { x: r.o[0] + r.d[0] * t, z: r.o[2] + r.d[2] * t };
  }
}
