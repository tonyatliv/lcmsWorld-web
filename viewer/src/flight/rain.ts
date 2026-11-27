import { linkProgram } from "../render/gl.ts";
import type { C3 } from "./env.ts";

/**
 * Secret flight mode: rain. Thousands of falling streaks in a box that follows
 * the camera, animated entirely on the GPU (instance seeds + time, positions
 * wrapped in the box), so a frame costs one instanced draw and no CPU work.
 * Depth-tested, so peaks hide the rain behind them.
 */

const COUNT = 1800;

const VS = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aSeed; // three stable randoms per drop
uniform mat4 uVP;
uniform vec3 uRight; // camera right (from the view matrix)
uniform vec3 uCam;   // camera position, eye-relative coordinates
uniform float uTime; // seconds
uniform float uBox;  // rain box: half width / depth, world units
uniform float uFall; // fall speed, world/s
uniform float uWind; // sideways drift, world/s
uniform float uLen;  // streak length, world
uniform float uWide; // streak width, world
out vec2 vUv;
float hash(float p) { return fract(sin(p * 91.37) * 47311.7); }
void main() {
  // per-drop variation, from the seed (never changes between frames)
  float sp = 0.8 + 0.45 * hash(aSeed.x * 31.0 + aSeed.z);
  float hx = (aSeed.x * 2.0 - 1.0) * uBox + uWind * uTime * sp;
  hx = mod(hx + uBox, 2.0 * uBox) - uBox;                 // wrap sideways
  float hz = (aSeed.z * 2.0 - 1.0) * uBox;
  float top = 2.2 * uBox;
  float hy = mod(aSeed.y * top - uTime * uFall * sp, top) - top * 0.45;
  vec3 c = uCam + vec3(hx, hy, hz);
  vec3 dir = normalize(vec3(uWind * 0.06 * sp, -1.0, 0.0)); // slant with the wind
  vec3 p = c + uRight * (aCorner.x * uWide) + dir * (aCorner.y * uLen * 0.5);
  gl_Position = uVP * vec4(p, 1.0);
  vUv = aCorner;
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uCol;
uniform float uAlpha;
out vec4 outColor;
void main() {
  float across = 1.0 - abs(vUv.x);          // thin bright core, soft edges
  float along = smoothstep(-1.0, -0.3, vUv.y) * smoothstep(1.0, 0.5, vUv.y); // tapered ends
  float a = across * across * along * uAlpha;
  if (a < 0.01) discard;
  outColor = vec4(uCol, a);
}`;

export class RainRenderer {
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private quad: WebGLBuffer;
  private seeds: WebGLBuffer;
  private u: Record<
    "uVP" | "uRight" | "uCam" | "uTime" | "uBox" | "uFall" | "uWind" | "uLen" | "uWide" | "uCol" | "uAlpha",
    WebGLUniformLocation
  >;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.prog = linkProgram(gl, VS, FS, "flight-rain");
    const get = (n: string): WebGLUniformLocation => {
      const l = gl.getUniformLocation(this.prog, n);
      if (!l) throw new Error(`flight: uniform ${n} missing`);
      return l;
    };
    this.u = {
      uVP: get("uVP"), uRight: get("uRight"), uCam: get("uCam"), uTime: get("uTime"), uBox: get("uBox"),
      uFall: get("uFall"), uWind: get("uWind"), uLen: get("uLen"), uWide: get("uWide"), uCol: get("uCol"), uAlpha: get("uAlpha"),
    };
    const vao = gl.createVertexArray();
    const quad = gl.createBuffer();
    const seeds = gl.createBuffer();
    if (!vao || !quad || !seeds) throw new Error("flight: could not create buffers");
    this.vao = vao;
    this.quad = quad;
    this.seeds = seeds;
    const seed = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT * 3; i++) seed[i] = Math.random();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, seeds);
    gl.bufferData(gl.ARRAY_BUFFER, seed, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 12, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
  }

  stale(): boolean {
    return !this.gl.isProgram(this.prog);
  }

  /**
   * box: how wide the rain cloud is around the camera (world); fall / wind /
   * alpha scale with the weather; lit colours come from the time of day.
   */
  draw(vp: Float32Array, view: Float32Array, cam: [number, number, number], time: number, col: C3, opts: { box: number; fall: number; wind: number; len: number; wide: number; alpha: number }): void {
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.u.uVP, false, vp);
    gl.uniform3f(this.u.uRight, view[0], view[4], view[8]);
    gl.uniform3fv(this.u.uCam, cam);
    gl.uniform1f(this.u.uTime, time);
    gl.uniform1f(this.u.uBox, opts.box);
    gl.uniform1f(this.u.uFall, opts.fall);
    gl.uniform1f(this.u.uWind, opts.wind);
    gl.uniform1f(this.u.uLen, opts.len);
    gl.uniform1f(this.u.uWide, opts.wide);
    gl.uniform3fv(this.u.uCol, col);
    gl.uniform1f(this.u.uAlpha, opts.alpha);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, COUNT);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.quad);
    gl.deleteBuffer(this.seeds);
    gl.deleteProgram(this.prog);
  }
}
