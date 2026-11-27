import { linkProgram } from "../render/gl.ts";
import type { C3, Env } from "./env.ts";

/**
 * Secret flight mode: soft camera-facing sprites, instanced (one quad, one
 * record per sprite), for smoke, dust, fire, sparks, aircraft lights and
 * clouds. Two batches: alpha-blended (sorted back to front) and additive.
 */

export const SPRITE_FLOATS = 11; // x y z size | r g b a | rot seed kind
export const KIND_SMOKE = 0; // lit by the time of day
export const KIND_CLOUD = 1; // lit, darker underneath, ragged edge
export const KIND_GLOW = 2; // unlit (fire, sparks, lights)

const VS = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPosSize;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec3 aMisc;
uniform mat4 uVP;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uEye;
uniform vec3 uSunDir;
out vec2 vUv;
out vec4 vCol;
out vec2 vSeedKind;
out float vSun;
void main() {
  float c = cos(aMisc.x), s = sin(aMisc.x);
  vec2 q = vec2(c * aCorner.x - s * aCorner.y, s * aCorner.x + c * aCorner.y);
  vec3 p = aPosSize.xyz + (uRight * q.x + uUp * q.y) * aPosSize.w;
  gl_Position = uVP * vec4(p, 1.0);
  vUv = aCorner;
  vCol = aColor;
  vSeedKind = aMisc.yz;
  // how close the sprite sits to the sun's direction: sun-facing clouds light up
  // (the epsilon keeps normalize defined when the camera is inside a cloud)
  vSun = pow(max(dot(normalize(aPosSize.xyz - uEye + vec3(0.0, 1e-5, 0.0)), uSunDir), 0.0), 4.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vUv;
in vec4 vCol;
in vec2 vSeedKind;
in float vSun;
uniform vec3 uLight;
uniform vec3 uCloudUnder;
uniform vec3 uDiscCol;
uniform float uSunGlow;
uniform float uFlash;
out vec4 outColor;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  int kind = int(vSeedKind.y + 0.5);
  float seed = vSeedKind.x;
  vec3 col = vCol.rgb;
  float a;
  if (kind == 2) {
    a = pow(1.0 - r, 2.2);
  } else {
    float n = noise(vUv * 2.3 + seed * 13.7) * 0.6 + noise(vUv * 5.1 - seed * 7.3) * 0.4;
    float rag = kind == 1 ? 0.75 : 0.5;
    // smoothstep needs edge0 < edge1 (reversed edges are undefined in GLSL; 0 on Direct3D)
    a = 1.0 - smoothstep(0.15, 1.0, r + (n - 0.5) * rag);
    // clouds arrive already coloured for the time of day; smoke and dust take the light here
    if (kind == 1) {
      col *= mix(uCloudUnder, vec3(1.0), clamp(vUv.y * 0.6 + 0.55 + (n - 0.5) * 0.3, 0.0, 1.0));
      // near the sun a cloud turns to fire: shift towards the sun colour and brighten
      col = mix(col, uDiscCol * 1.9, vSun * min(1.0, uSunGlow * 0.55));
      col *= 1.0 + vSun * uSunGlow * 0.8;
    } else col *= uLight;
    // lightning lights the clouds, smoke and dust
    col += vec3(0.45, 0.5, 0.7) * uFlash;
  }
  outColor = vec4(col, a * vCol.a);
}`;

export class SpriteBatch {
  data: Float32Array;
  n = 0;
  constructor(cap: number) {
    this.data = new Float32Array(cap * SPRITE_FLOATS);
  }
  clear(): void {
    this.n = 0;
  }
  push(x: number, y: number, z: number, size: number, col: C3, alpha: number, rot: number, seed: number, kind: number): void {
    if ((this.n + 1) * SPRITE_FLOATS > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const o = this.n * SPRITE_FLOATS;
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = size;
    d[o + 4] = col[0]; d[o + 5] = col[1]; d[o + 6] = col[2]; d[o + 7] = alpha;
    d[o + 8] = rot; d[o + 9] = seed; d[o + 10] = kind;
    this.n++;
  }
  /** order back to front for alpha blending (eye relative to the same origin) */
  // sort scratch, reused frame to frame (no allocation per frame)
  private key = new Float32Array(0);
  private idx = new Uint32Array(0);
  private spare: Float32Array = new Float32Array(0);

  sortFrom(ex: number, ey: number, ez: number): void {
    const n = this.n;
    const d = this.data;
    if (this.key.length < n) {
      this.key = new Float32Array(n * 2);
      this.idx = new Uint32Array(n * 2);
    }
    if (this.spare.length < d.length) this.spare = new Float32Array(d.length);
    const key = this.key;
    const idx = this.idx.subarray(0, n);
    for (let i = 0; i < n; i++) {
      const o = i * SPRITE_FLOATS;
      key[i] = (d[o] - ex) ** 2 + (d[o + 1] - ey) ** 2 + (d[o + 2] - ez) ** 2;
      idx[i] = i;
    }
    idx.sort((a, b) => key[b] - key[a]);
    const out = this.spare;
    for (let i = 0; i < n; i++) out.set(d.subarray(idx[i] * SPRITE_FLOATS, idx[i] * SPRITE_FLOATS + SPRITE_FLOATS), i * SPRITE_FLOATS);
    // swap: the sorted copy becomes the data, the old array the next spare
    this.spare = d;
    this.data = out;
  }
}

export class SpriteRenderer {
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private quad: WebGLBuffer;
  private inst: WebGLBuffer;
  private cap = 0;
  private u: Record<
    "uVP" | "uRight" | "uUp" | "uLight" | "uCloudUnder" | "uEye" | "uSunDir" | "uDiscCol" | "uSunGlow" | "uFlash",
    WebGLUniformLocation
  >;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.prog = linkProgram(gl, VS, FS, "flight-sprites");
    const get = (n: string): WebGLUniformLocation => {
      const l = gl.getUniformLocation(this.prog, n);
      if (!l) throw new Error(`flight: uniform ${n} missing`);
      return l;
    };
    this.u = {
      uVP: get("uVP"), uRight: get("uRight"), uUp: get("uUp"), uLight: get("uLight"), uCloudUnder: get("uCloudUnder"),
      uEye: get("uEye"), uSunDir: get("uSunDir"), uDiscCol: get("uDiscCol"), uSunGlow: get("uSunGlow"), uFlash: get("uFlash"),
    };
    const vao = gl.createVertexArray();
    const quad = gl.createBuffer();
    const inst = gl.createBuffer();
    if (!vao || !quad || !inst) throw new Error("flight: could not create buffers");
    this.vao = vao;
    this.quad = quad;
    this.inst = inst;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, inst);
    const stride = SPRITE_FLOATS * 4;
    const attrs: [number, number, number][] = [[1, 4, 0], [2, 4, 16], [3, 3, 32]];
    for (const [loc, size, off] of attrs) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
  }

  /** view: the camera's view matrix (its first two rows give screen right / up);
   *  eye: the camera position in the same eye-relative coordinates the batch uses */
  draw(vp: Float32Array, view: Float32Array, eye: [number, number, number], env: Env, batch: SpriteBatch, additive: boolean, flash = 0): void {
    if (batch.n === 0) return;
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.u.uVP, false, vp);
    gl.uniform3f(this.u.uRight, view[0], view[4], view[8]);
    gl.uniform3f(this.u.uUp, view[1], view[5], view[9]);
    gl.uniform3fv(this.u.uLight, env.smoke);
    gl.uniform3fv(this.u.uCloudUnder, env.cloudUnder);
    gl.uniform3fv(this.u.uEye, eye);
    gl.uniform3fv(this.u.uSunDir, env.sunDir);
    gl.uniform3fv(this.u.uDiscCol, env.discCol);
    gl.uniform1f(this.u.uSunGlow, env.cloudGlow);
    gl.uniform1f(this.u.uFlash, flash);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    const bytes = batch.n * SPRITE_FLOATS * 4;
    if (bytes > this.cap) {
      this.cap = Math.max(bytes, this.cap * 2);
      gl.bufferData(gl.ARRAY_BUFFER, this.cap, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.data, 0, batch.n * SPRITE_FLOATS);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    if (additive) gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
    else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, batch.n);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }

  stale(): boolean {
    return !this.gl.isProgram(this.prog);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.quad);
    gl.deleteBuffer(this.inst);
    gl.deleteProgram(this.prog);
  }
}
