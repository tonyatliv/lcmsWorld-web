import { FRAG_COMMON, HEIGHT_FN } from "./shaders.ts";

/**
 * Exact tiles as instanced pieces (D1/F7). Shared unit mesh: two boxes per
 * point - sub 0 = the segment/falling side, sub 1 = the rising side. The
 * instance buffer holds [dummy, p0 ... pn-1, dummy] (dummy has rt0 = -1) and
 * is bound three times: aP at byte offset 0, aA at 16, aB at 32, stride 16,
 * divisor 1. The vertex shader implements the D1 piece rule (see
 * render/exactShape.ts, which is the CPU reference).
 */

const VERT_SRC = `#version 300 es
precision highp float;
in vec4 aCorner;   // (u, v, w, sub); v is the height axis; sub 0 right/1 left
in vec4 aP;        // dmz, intensity, rt0, rt1 - previous point of the scan
in vec4 aA;        // same, this point
in vec4 aB;        // same, next point of the scan
uniform mat4 uVP;
uniform vec2 uOrigin;      // tile mz_min/rt_min in camera-relative world (x,z)
uniform float uWorldPerMz;
uniform float uWorldPerSec;
uniform float uProfile;    // 1 profile/mixed, 0 centroid
uniform float uJoinGap;    // G: META.gap_mz for profile, 0 for centroid
uniform float uShoulder;   // S0: gap_mz/5 profile, CENTROID_SHOULDER_MZ centroid
uniform float uPxScale;    // 2*tan(fov/2) / stage height in CSS px
uniform float uLine;       // 1 = wireframe pass
uniform float uShowSmall;  // draw lines whose top is below 0.2% of the height scale
uniform float uMinWidthOff; // F10 debug: 1 disables the per-depth minimum width
${HEIGHT_FN}
out vec3 vWorld;
out float vColorCoord;
out float vFade;

void emit(vec4 pos, vec3 world, float color) {
  gl_Position = pos;
  vWorld = world;
  vColorCoord = color;
}

void main() {
  vFade = 0.0;
  if (aA.z < 0.0) { emit(vec4(2.0, 2.0, 2.0, 1.0), vec3(0.0), 0.0); return; }
  bool sameAB = aB.z >= 0.0 && aB.z == aA.z && aB.w == aA.w;
  bool sameAP = aP.z >= 0.0 && aP.z == aA.z && aP.w == aA.w;
  float tA = heightT(aA.y);

  float mz0, mz1, h0, h1;
  bool joined = false;
  if (aCorner.w < 0.5) { // right side: segment, falling shoulder, cap, end shoulder
    if (sameAB && uProfile > 0.5 && (aB.x - aA.x) <= uJoinGap) {
      mz0 = aA.x; mz1 = aB.x; h0 = tA; h1 = heightT(aB.y); joined = true;
    } else if (sameAB) {
      mz0 = aA.x; mz1 = aA.x + min((aB.x - aA.x) * 0.5, uShoulder); h0 = tA; h1 = 0.0;
    } else if (uProfile > 0.5) {
      mz0 = aA.x; mz1 = aA.x + uShoulder * 0.5; h0 = tA; h1 = tA;
    } else {
      mz0 = aA.x; mz1 = aA.x + uShoulder; h0 = tA; h1 = 0.0;
    }
    if (!joined && uMinWidthOff < 0.5) { // minimum half-width, at the piece's own depth, grows away from A
      vec3 gc = vec3(uOrigin.x + (aA.x + mz1) * 0.5 * uWorldPerMz, 0.0,
                     uOrigin.y + (aA.z + aA.w) * 0.5 * uWorldPerSec);
      float clipW = (uVP * vec4(gc, 1.0)).w;
      float minHalf = max(clipW, 0.0) * uPxScale * 0.5 / uWorldPerMz;
      if (mz1 - aA.x < minHalf) mz1 = aA.x + minHalf;
    }
  } else { // left side: P's segment covers it when joined; else shoulder/cap
    if (sameAP && uProfile > 0.5 && (aA.x - aP.x) <= uJoinGap) {
      emit(vec4(2.0, 2.0, 2.0, 1.0), vec3(0.0), 0.0); return;
    }
    if (sameAP) {
      mz0 = aA.x - min((aA.x - aP.x) * 0.5, uShoulder); mz1 = aA.x; h0 = 0.0; h1 = tA;
    } else if (uProfile > 0.5) {
      mz0 = aA.x - uShoulder * 0.5; mz1 = aA.x; h0 = tA; h1 = tA;
    } else {
      mz0 = aA.x - uShoulder; mz1 = aA.x; h0 = 0.0; h1 = tA;
    }
    if (uMinWidthOff < 0.5) {
      vec3 gc = vec3(uOrigin.x + (aA.x + mz0) * 0.5 * uWorldPerMz, 0.0,
                     uOrigin.y + (aA.z + aA.w) * 0.5 * uWorldPerSec);
      float clipW = (uVP * vec4(gc, 1.0)).w;
      float minHalf = max(clipW, 0.0) * uPxScale * 0.5 / uWorldPerMz;
      if (aA.x - mz0 < minHalf) mz0 = aA.x - minHalf;
    }
  }

  // fade on the on-screen width of the piece: 3 px -> 0, 8 px -> 1 (F9)
  vec3 fc = vec3(uOrigin.x + (mz0 + mz1) * 0.5 * uWorldPerMz, 0.0,
                 uOrigin.y + (aA.z + aA.w) * 0.5 * uWorldPerSec);
  float fW = max((uVP * vec4(fc, 1.0)).w, 1e-4);
  float pxW = (mz1 - mz0) * uWorldPerMz / (uPxScale * fW);
  vFade = clamp((pxW - 3.0) / 5.0, 0.0, 1.0);
  if (uLine > 0.5 && uShowSmall < 0.5 && max(h0, h1) < 0.002) {
    emit(vec4(2.0, 2.0, 2.0, 1.0), vec3(0.0), 0.0);
    return;
  }

  float mzPos = mix(mz0, mz1, aCorner.x);
  float t = mix(h0, h1, aCorner.x);
  float y = aCorner.y * t * uHEIGHT * uSy;
  float x = uOrigin.x + mzPos * uWorldPerMz;
  float z = uOrigin.y + mix(aA.z, aA.w, aCorner.z) * uWorldPerSec;
  vec3 world = vec3(x, y, z);
  emit(uVP * vec4(world, 1.0), world, t / uTClampN);
}
`;

// One program for fills and the wireframe pass (F9): the line pass mixes the
// shaded colour 55% toward black with alpha 0.6 * fade; fills are unchanged.
const FRAG_SRC = `#version 300 es
precision highp float;
in vec3 vWorld;
in float vColorCoord;
in float vFade;
out vec4 outColor;
${FRAG_COMMON}
uniform float uMixBlack; // 0.55 for the wireframe pass, 0 for fills
uniform float uUseFade;  // 1 for the wireframe pass (alpha = 0.6 * vFade)
void main() {
  nearFade(); // F10
  vec4 c = shaded(vWorld, vColorCoord);
  float a = uUseFade > 0.5 ? 0.6 * vFade : c.a;
  outColor = vec4(mix(c.rgb, vec3(0.0), uMixBlack), a);
}
`;

function unitPieces(): { vertices: Float32Array; indices: Uint16Array } {
  // two boxes sharing one mesh: sub 0 (segment/falling side), sub 1 (rising
  // side). corners (u, v, w, sub); v is the vertical (height) axis.
  const v: number[] = [];
  for (let sub = 0; sub <= 1; sub++) {
    for (let w = 0; w <= 1; w++) {
      for (let u = 0; u <= 1; u++) {
        for (let vv = 0; vv <= 1; vv++) v.push(u, vv, w, sub);
      }
    }
  }
  // vertex index of (sub, u, vv, w) is sub*8 + w*4 + u*2 + vv
  const vi = (sub: number, u: number, vv: number, w: number) => sub * 8 + w * 4 + u * 2 + vv;
  const idx: number[] = [];
  for (let sub = 0; sub <= 1; sub++) {
    // top (vv=1): quad over u,w
    idx.push(vi(sub, 0, 1, 0), vi(sub, 0, 1, 1), vi(sub, 1, 1, 1), vi(sub, 0, 1, 0), vi(sub, 1, 1, 1), vi(sub, 1, 1, 0));
    // four sides (skip bottom)
    idx.push(vi(sub, 0, 0, 0), vi(sub, 0, 0, 1), vi(sub, 0, 1, 1), vi(sub, 0, 0, 0), vi(sub, 0, 1, 1), vi(sub, 0, 1, 0)); // w=0 side
    idx.push(vi(sub, 1, 0, 0), vi(sub, 1, 1, 0), vi(sub, 1, 1, 1), vi(sub, 1, 0, 0), vi(sub, 1, 1, 1), vi(sub, 1, 0, 1)); // w=1 side
    idx.push(vi(sub, 0, 0, 0), vi(sub, 1, 0, 0), vi(sub, 1, 1, 0), vi(sub, 0, 0, 0), vi(sub, 1, 1, 0), vi(sub, 0, 1, 0)); // u=0 side
    idx.push(vi(sub, 0, 0, 1), vi(sub, 0, 1, 1), vi(sub, 1, 1, 1), vi(sub, 0, 0, 1), vi(sub, 1, 1, 1), vi(sub, 1, 0, 1)); // u=1 side
  }
  return { vertices: new Float32Array(v), indices: new Uint16Array(idx) };
}

function unitLines(): Uint16Array {
  // four top edges of each piece box + the two vertical edges at its start
  const vi = (sub: number, u: number, vv: number, w: number) => sub * 8 + w * 4 + u * 2 + vv;
  const idx: number[] = [];
  for (let sub = 0; sub <= 1; sub++) {
    const top = (u: number, w: number) => vi(sub, u, 1, w);
    idx.push(top(0, 0), top(0, 1), top(0, 1), top(1, 1), top(1, 1), top(1, 0), top(1, 0), top(0, 0));
    idx.push(vi(sub, 0, 0, 0), vi(sub, 0, 1, 0), vi(sub, 0, 0, 1), vi(sub, 0, 1, 1));
  }
  return new Uint16Array(idx);
}

export interface TileBuffers {
  vbo: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  vaoLine: WebGLVertexArrayObject;
  instanceCount: number; // points (excluding the dummy)
}

export class ExactRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly boxVbo: WebGLBuffer;
  private readonly boxIbo: WebGLBuffer;
  private readonly lineIbo: WebGLBuffer;
  private readonly indexCount: number;
  private readonly lineIndexCount: number;
  private readonly u: Record<string, WebGLUniformLocation | null> = {};

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`exact shader: ${gl.getShaderInfoLog(s)}`);
      }
      return s;
    };
    const mk = (fs: string): WebGLProgram => {
      const pr = gl.createProgram()!;
      gl.attachShader(pr, compile(gl.VERTEX_SHADER, VERT_SRC));
      gl.attachShader(pr, compile(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) {
        throw new Error(`exact link: ${gl.getProgramInfoLog(pr)}`);
      }
      return pr;
    };
    this.program = mk(FRAG_SRC);
    for (const name of [
      "uVP", "uOrigin", "uWorldPerMz", "uWorldPerSec", "uProfile", "uJoinGap",
      "uShoulder", "uPxScale", "uGain", "uClampN", "uTClampN", "uMode", "uIntensityMax",
      "uSy", "uHEIGHT", "uRamp", "uLightDir", "uFlatLighting", "uLine", "uShowSmall",
      "uMixBlack", "uUseFade", "uCamDist", "uMinWidthOff",
    ]) {
      this.u[name] = gl.getUniformLocation(this.program, name);
    }
    const box = unitPieces();
    this.boxVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.boxVbo);
    gl.bufferData(gl.ARRAY_BUFFER, box.vertices, gl.STATIC_DRAW);
    this.boxIbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, box.indices, gl.STATIC_DRAW);
    this.indexCount = box.indices.length;
    this.lineIbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.lineIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, unitLines(), gl.STATIC_DRAW);
    this.lineIndexCount = 24;
  }

  /** Per-tile VAOs: shared box (divisor 0) + the instance buffer bound three times
   * (divisor 1); one VAO per index buffer (fill triangles / wireframe lines). */
  createTileBuffers(instances: Float32Array): TileBuffers {
    const gl = this.gl;
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STATIC_DRAW);
    const bind = (program: WebGLProgram, ibo: WebGLBuffer): WebGLVertexArrayObject => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.boxVbo);
      const locA = gl.getAttribLocation(program, "aCorner");
      gl.enableVertexAttribArray(locA);
      gl.vertexAttribPointer(locA, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(locA, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const locP = gl.getAttribLocation(program, "aP");
      const locA2 = gl.getAttribLocation(program, "aA");
      const locB2 = gl.getAttribLocation(program, "aB");
      for (const [loc, byteOff] of [[locP, 0], [locA2, 16], [locB2, 32]] as const) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 16, byteOff);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bindVertexArray(null);
      return vao;
    };
    const vao = bind(this.program, this.boxIbo);
    const vaoLine = bind(this.program, this.lineIbo);
    return { vbo, vao, vaoLine, instanceCount: instances.length / 4 - 2 };
  }

  freeTileBuffers(b: TileBuffers): void {
    const gl = this.gl;
    gl.deleteBuffer(b.vbo);
    gl.deleteVertexArray(b.vao);
    gl.deleteVertexArray(b.vaoLine);
  }

  draw(
    b: TileBuffers,
    vp: Float32Array,
    originX: number,
    originZ: number,
    worldPerMz: number,
    worldPerSec: number,
    opts: { profile: boolean; joinGap: number; shoulder: number; pxScale: number; minWidthOff?: boolean },
    ui: {
      gain: number;
      clampN: number;
      mode: number;
      intensityMax: number;
      sy: number;
      flatLighting: boolean;
    },
    rampTex: WebGLTexture,
    height: number,
    camDist: number,
    showSmallValues = false,
  ): void {
    const gl = this.gl;
    this.uniforms(vp, originX, originZ, worldPerMz, worldPerSec, opts, ui, rampTex, height, 0, showSmallValues, 0, 0, camDist);
    gl.bindVertexArray(b.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, b.instanceCount);
    gl.bindVertexArray(null);
  }

  /** Wireframe pass (F9): caller skips the call when the tile fade < 0.02. */
  drawLines(
    b: TileBuffers,
    vp: Float32Array,
    originX: number,
    originZ: number,
    worldPerMz: number,
    worldPerSec: number,
    opts: { profile: boolean; joinGap: number; shoulder: number; pxScale: number; minWidthOff?: boolean },
    ui: {
      gain: number;
      clampN: number;
      mode: number;
      intensityMax: number;
      sy: number;
      flatLighting: boolean;
    },
    rampTex: WebGLTexture,
    height: number,
    camDist: number,
    showSmallValues: boolean,
  ): void {
    const gl = this.gl;
    this.uniforms(vp, originX, originZ, worldPerMz, worldPerSec, opts, ui, rampTex, height, 1, showSmallValues, 0.55, 1, camDist);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindVertexArray(b.vaoLine);
    gl.drawElementsInstanced(gl.LINES, this.lineIndexCount, gl.UNSIGNED_SHORT, 0, b.instanceCount);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private uniforms(
    vp: Float32Array,
    originX: number,
    originZ: number,
    worldPerMz: number,
    worldPerSec: number,
    opts: { profile: boolean; joinGap: number; shoulder: number; pxScale: number; minWidthOff?: boolean },
    ui: { gain: number; clampN: number; mode: number; intensityMax: number; sy: number; flatLighting: boolean },
    rampTex: WebGLTexture,
    height: number,
    line: number,
    showSmallValues: boolean,
    mixBlack: number,
    useFade: number,
    camDist: number,
  ): void {
    const gl = this.gl;
    const u = this.u;
    gl.useProgram(this.program);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.uniformMatrix4fv(u.uVP, false, vp);
    gl.uniform2f(u.uOrigin, originX, originZ);
    gl.uniform1f(u.uWorldPerMz, worldPerMz);
    gl.uniform1f(u.uWorldPerSec, worldPerSec);
    gl.uniform1f(u.uProfile, opts.profile ? 1 : 0);
    gl.uniform1f(u.uJoinGap, opts.joinGap);
    gl.uniform1f(u.uShoulder, opts.shoulder);
    gl.uniform1f(u.uPxScale, opts.pxScale);
    gl.uniform1f(u.uLine, line);
    gl.uniform1f(u.uShowSmall, showSmallValues ? 1 : 0);
    gl.uniform1f(u.uGain, ui.gain);
    gl.uniform1f(u.uClampN, ui.clampN);
    gl.uniform1f(u.uTClampN, tOfLocal(ui.clampN, ui.mode, ui.intensityMax));
    gl.uniform1i(u.uMode, ui.mode);
    gl.uniform1f(u.uIntensityMax, ui.intensityMax);
    gl.uniform1f(u.uSy, ui.sy);
    gl.uniform1f(u.uHEIGHT, height);
    gl.uniform1f(u.uMixBlack, mixBlack);
    gl.uniform1f(u.uUseFade, useFade);
    gl.uniform1f(u.uCamDist, camDist);
    gl.uniform1f(u.uMinWidthOff, opts.minWidthOff ? 1 : 0);
    gl.uniform3f(u.uLightDir, 0.4, 0.9, 0.3);
    gl.uniform1f(u.uFlatLighting, ui.flatLighting ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, rampTex);
    gl.uniform1i(u.uRamp, 2);
  }
}

function tOfLocal(n: number, mode: number, intensityMax: number): number {
  if (mode === 0) return n;
  if (mode === 1) return Math.sqrt(n);
  return Math.log2(1 + n * intensityMax) / Math.log2(1 + intensityMax);
}
