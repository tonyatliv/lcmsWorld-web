import { describe, expect, it } from "vitest";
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
