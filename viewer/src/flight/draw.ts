import { mat4 } from "gl-matrix";
import { linkProgram } from "../render/gl.ts";
import type { Env } from "./env.ts";
import { FLOATS } from "./meshes.ts";

/**
 * Secret flight mode: GL programs for the aircraft (lit, smooth, specular),
 * and two full-screen passes (time-of-day tint over the scene, sky behind it).
 * Created when flight starts, deleted when it ends. Leaves the GL state as the
 * viewer expects it (depth test on, blend off, depth writes on, no VAO bound).
 */

const MESH_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNor;
layout(location = 2) in vec3 aCol;
layout(location = 3) in float aShine;
uniform mat4 uVP;
uniform mat4 uM;
uniform vec4 uTint;   // rgb, a = 1: use the tint instead of the vertex colour
out vec3 vCol;
out vec3 vN;
out vec3 vP;
out float vShine;
void main() {
  vec4 wp = uM * vec4(aPos, 1.0);
  vP = wp.xyz;
  gl_Position = uVP * wp;
  vN = mat3(uM) * aNor;
  vCol = mix(aCol, uTint.rgb, uTint.a);
  vShine = aShine;
}`;

const MESH_FS = `#version 300 es
precision highp float;
in vec3 vCol;
in vec3 vN;
in vec3 vP;
in float vShine;
uniform float uLit;
uniform float uAlpha;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyAmb;
uniform vec3 uGroundAmb;
uniform float uFlash;      // lightning: 0..1 momentary sky brightness
out vec4 outColor;
void main() {
  if (uLit < 0.5) { outColor = vec4(vCol, uAlpha); return; }
  vec3 n = normalize(vN);
  vec3 v = normalize(uEye - vP);
  if (dot(n, v) < 0.0) n = -n;               // two-sided
  vec3 amb = mix(uGroundAmb, uSkyAmb, n.y * 0.5 + 0.5) + uFlash * vec3(0.5, 0.55, 0.8);
  float d = max(dot(n, uSunDir), 0.0);
  vec3 h = normalize(uSunDir + v);
  float sp = pow(max(dot(n, h), 0.0), mix(8.0, 90.0, vShine)) * vShine;
  float fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
  vec3 c = vCol * (amb + d * uSunCol) + uSunCol * sp * 0.8 + uSkyAmb * fres * 0.3 * vShine;
  // back-lit rim: glowing edges when the camera faces the sun
  float bl = pow(max(dot(v, -uSunDir), 0.0), 3.0);
  c += uSunCol * fres * bl * 1.2;
  outColor = vec4(c, uAlpha);
}`;

const SCREEN_VS = `#version 300 es
layout(location = 0) in vec2 aPos;
uniform float uDepth;
out vec2 vNdc;
void main() { vNdc = aPos; gl_Position = vec4(aPos, uDepth, 1.0); }`;

const SCREEN_FS = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform int uMode;          // 0: multiply tint, 1: sky, 2: additive sun glare
uniform vec3 uTintCol;
uniform mat4 uInvVP;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyBelow;
uniform float uStars;
uniform float uDiscSize;    // sun / moon disc sharpness
uniform float uTime;        // seconds, for the ray shimmer
uniform float uGodRays;     // 0..1 crepuscular ray strength
uniform float uGlareAmt;    // mode 2: additive haze strength
out vec4 outColor;
float hash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
void main() {
  if (uMode == 0) { outColor = vec4(uTintCol, 1.0); return; }
  if (uMode == 2) { outColor = vec4(uSunCol * uGlareAmt, 1.0); return; }
  vec4 p = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(p.xyz / p.w - uEye);
  float t = dir.y;
  vec3 col = t > 0.0 ? mix(uSkyHorizon, uSkyTop, pow(t, 0.55)) : mix(uSkyHorizon, uSkyBelow, min(1.0, -t * 5.0));
  float s = dot(dir, uSunDir);
  float ang = acos(clamp(s, -1.0, 1.0));
  // the disc, a tight halo and a broad warm haze: a big low sun, game-style
  col += uSunCol * (smoothstep(1.0 - uDiscSize, 1.0 - uDiscSize * 0.55, s) * 2.2);
  col += uSunCol * exp(-ang * 5.5) * 0.5;
  col += uSunCol * exp(-ang * 1.4) * 0.14;
  // crepuscular rays: soft streaks fanning out from the sun, slow shimmer
  if (uGodRays > 0.001 && s > -0.15) {
    vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), uSunDir) + vec3(1e-5, 0.0, 0.0));
    vec3 upr = cross(uSunDir, side);
    vec3 perp = dir - uSunDir * s + vec3(1e-6, 0.0, 0.0); // defined at the ray axis
    float th = atan(dot(perp, upr), dot(perp, side));
    float streak = 0.5 + 0.5 * sin(th * 15.0 + sin(th * 4.0 + uTime * 0.05) * 2.6 + uTime * 0.02);
    float rays = pow(streak, 2.5) * exp(-ang * 3.2) * smoothstep(0.012, 0.09, ang);
    col += uSunCol * rays * uGodRays * 0.22;
  }
  if (uStars > 0.0 && t > 0.0) {
    vec3 g = dir * 260.0;
    vec3 cell = floor(g);
    float h = hash(cell);
    // a point near the cell centre, not the whole cell
    float d = length(fract(g) - 0.5);
    float tw = step(0.9965, h) * (1.0 - smoothstep(0.05, 0.32, d)) * smoothstep(0.0, 0.15, t) * (0.5 + 0.5 * fract(h * 97.0));
    col += vec3(0.9, 0.92, 1.0) * tw * uStars * 1.5;
  }
  outColor = vec4(col, 1.0);
}`;

export interface MeshHandle {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  count: number;
}

type U = WebGLUniformLocation;
function uniforms<K extends string>(gl: WebGL2RenderingContext, prog: WebGLProgram, names: readonly K[]): Record<K, U> {
  const out = {} as Record<K, U>;
  for (const n of names) {
    const loc = gl.getUniformLocation(prog, n);
    if (!loc) throw new Error(`flight: uniform ${n} missing`);
    out[n] = loc;
  }
  return out;
}

export class FlightRenderer {
  private gl: WebGL2RenderingContext;
  private mesh: WebGLProgram;
  private mu: Record<"uVP" | "uM" | "uTint" | "uLit" | "uAlpha" | "uEye" | "uSunDir" | "uSunCol" | "uSkyAmb" | "uGroundAmb" | "uFlash", U>;
  private screen: WebGLProgram;
  private su: Record<
    | "uDepth"
    | "uMode"
    | "uTintCol"
    | "uInvVP"
    | "uEye"
    | "uSunDir"
    | "uSunCol"
    | "uSkyTop"
    | "uSkyHorizon"
    | "uSkyBelow"
    | "uStars"
    | "uDiscSize"
    | "uTime"
    | "uGodRays"
    | "uGlareAmt",
    U
  >;
  private quad: MeshHandle;
  private meshes: MeshHandle[] = [];
  private invVP = mat4.create();

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.mesh = linkProgram(gl, MESH_VS, MESH_FS, "flight");
    this.mu = uniforms(gl, this.mesh, ["uVP", "uM", "uTint", "uLit", "uAlpha", "uEye", "uSunDir", "uSunCol", "uSkyAmb", "uGroundAmb", "uFlash"] as const);
    this.screen = linkProgram(gl, SCREEN_VS, SCREEN_FS, "flight-screen");
    this.su = uniforms(gl, this.screen, [
      "uDepth", "uMode", "uTintCol", "uInvVP", "uEye", "uSunDir", "uSunCol", "uSkyTop", "uSkyHorizon", "uSkyBelow", "uStars", "uDiscSize",
      "uTime", "uGodRays", "uGlareAmt",
    ] as const);
    // one triangle covering the screen
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) throw new Error("flight: could not create buffers");
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindVertexArray(null);
    this.quad = { vao, vbo, count: 3 };
  }

  /** true when the context was lost and restored, i.e. our objects are gone */
  stale(): boolean {
    return !this.gl.isProgram(this.mesh);
  }

  upload(data: Float32Array): MeshHandle {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) throw new Error("flight: could not create buffers");
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const stride = FLOATS * 4;
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, stride, i * 12);
    }
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 36);
    gl.bindVertexArray(null);
    const h = { vao, vbo, count: data.length / FLOATS };
    this.meshes.push(h);
    return h;
  }

  /**
   * Time of day over what the viewer drew: tint the scene (multiply), then fill
   * the empty background with the sky (drawn at the far plane, behind everything),
   * then additive washes: a warm haze when the camera faces the sun (glare) and
   * a blue-white one for a lightning flash. dim (0..0.4) greys the scene for rain.
   */
  backdrop(vp: Float32Array, eye: [number, number, number], env: Env, opts: { glare?: number; time?: number; dim?: number; flash?: number } = {}): void {
    const gl = this.gl;
    const u = this.su;
    gl.useProgram(this.screen);
    gl.bindVertexArray(this.quad.vao);
    const dim = opts.dim ?? 0;
    const tinted = dim > 0.004 || env.tint.some((c) => c < 0.999);
    if (tinted) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.DST_COLOR, gl.ZERO, gl.ZERO, gl.ONE);
      gl.uniform1i(u.uMode, 0);
      gl.uniform1f(u.uDepth, 0);
      gl.uniform3fv(u.uTintCol, [
        env.tint[0] * (1 - dim * 0.5),
        env.tint[1] * (1 - dim * 0.45),
        env.tint[2] * (1 - dim * 0.25),
      ]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    mat4.invert(this.invVP, vp);
    gl.uniform1i(u.uMode, 1);
    gl.uniform1f(u.uDepth, 0.999999);
    gl.uniformMatrix4fv(u.uInvVP, false, this.invVP as Float32Array);
    gl.uniform3fv(u.uEye, eye);
    gl.uniform3fv(u.uSunDir, env.sunDir);
    gl.uniform3fv(u.uSunCol, env.discCol);
    gl.uniform3fv(u.uSkyTop, env.skyTop);
    gl.uniform3fv(u.uSkyHorizon, env.skyHorizon);
    gl.uniform3fv(u.uSkyBelow, env.skyBelow);
    gl.uniform1f(u.uStars, env.stars);
    gl.uniform1f(u.uDiscSize, env.discSize);
    gl.uniform1f(u.uTime, opts.time ?? 0);
    gl.uniform1f(u.uGodRays, env.godRays);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // sun glare: an additive warm haze over the whole view (pseudo bloom)
    const glare = opts.glare ?? 0;
    const flash = opts.flash ?? 0;
    if (glare > 0.004 || flash > 0.01) {
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      gl.uniform1i(u.uMode, 2);
      if (glare > 0.004) {
        gl.uniform3fv(u.uSunCol, env.discCol);
        gl.uniform1f(u.uGlareAmt, glare);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      if (flash > 0.01) {
        gl.uniform3fv(u.uSunCol, [0.72, 0.78, 1.0]); // the sky goes white-blue
        gl.uniform1f(u.uGlareAmt, flash);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
    }
    gl.depthMask(true);
  }

  /** Start a batch of mesh draws: program, matrix, light and depth state. */
  begin(vp: Float32Array, eye: [number, number, number], env: Env, flash = 0): void {
    const gl = this.gl;
    const u = this.mu;
    gl.useProgram(this.mesh);
    gl.uniformMatrix4fv(u.uVP, false, vp);
    gl.uniform3fv(u.uEye, eye);
    gl.uniform3fv(u.uSunDir, env.sunDir);
    gl.uniform3fv(u.uSunCol, env.sunCol);
    gl.uniform3fv(u.uSkyAmb, env.skyAmb);
    gl.uniform3fv(u.uGroundAmb, env.groundAmb);
    gl.uniform1f(u.uFlash, flash);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }

  draw(mesh: MeshHandle, model: mat4, opts: { tint?: [number, number, number]; lit?: boolean; alpha?: number; additive?: boolean; solid?: boolean } = {}): void {
    const gl = this.gl;
    const u = this.mu;
    const alpha = opts.alpha ?? 1;
    gl.uniformMatrix4fv(u.uM, false, model as Float32Array);
    const t = opts.tint;
    gl.uniform4f(u.uTint, t ? t[0] : 0, t ? t[1] : 0, t ? t[2] : 0, t ? 1 : 0);
    gl.uniform1f(u.uLit, opts.lit === false ? 0 : 1);
    gl.uniform1f(u.uAlpha, alpha);
    gl.bindVertexArray(mesh.vao);
    if (alpha < 1 && opts.solid) {
      // see-through, but not through itself: depth first, so only its nearest surface is blended
      // (its triangles are not sorted, and its far side would show over its near side)
      gl.colorMask(false, false, false, false);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.LEQUAL);
    }
    if (alpha < 1) {
      gl.enable(gl.BLEND);
      // as the tile renderers: keep the canvas alpha at 1
      if (opts.additive) gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
      else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      gl.depthMask(false);
    }
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    if (alpha < 1) {
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
  }

  end(): void {
    const gl = this.gl;
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  dispose(): void {
    const gl = this.gl;
    for (const m of [...this.meshes, this.quad]) {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
    }
    this.meshes = [];
    gl.deleteProgram(this.mesh);
    gl.deleteProgram(this.screen);
  }
}
