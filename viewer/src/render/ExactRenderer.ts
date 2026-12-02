import { FRAG_COMMON, HEIGHT_FN, lighting, THIN_PEAK_CONFIG, WIREFRAME_CONFIG } from "./shaders.ts";

/**
 * Exact tiles as instanced pieces, revision 2 (PLAN_FIX2 E2/E3). Shared unit
 * mesh: two boxes per point - sub 0 = the right piece, sub 1 = the left piece.
 * The instance buffer holds [dummy, per-scan points + ghost?, dummy] (dummy
 * has rt0 = -1; a ghost stores -(intensity + 1)) and is bound three times: aP
 * at byte offset 0, aA at 16, aB at 32, stride 16, divisor 1. The vertex
 * shader mirrors render/exactShape.ts pieces(), revision 2.
 */

const VERT_SRC = `#version 300 es
precision highp float;
in vec4 aCorner;   // (u, v, w, sub); v is the height axis; sub 0 = right piece, 1 = left piece
in vec4 aP;        // dmz, intensity, rt0, rt1 - the record before this one
in vec4 aA;        // this record
in vec4 aB;        // the record after this one
uniform mat4 uVP;
uniform vec2 uOrigin;       // tile mz_min/rt_min in camera-relative world (x,z)
uniform float uWorldPerMz;
uniform float uWorldPerSec;
uniform float uZeroGap;     // Z: pairs further apart than this are not joined; <= 0 joins every pair
uniform float uHasGhosts;   // 1 when this tile carries ghost points
uniform float uPxScale;     // 2*tan(fov/2) / stage height in CSS px
uniform float uLine;        // 1 = wireframe pass
uniform float uShowSmall;   // draw lines whose top is below the small-value cutoff
uniform float uSmallCutoff; // lines are left off below this fraction of the height scale
uniform float uMinWidthOff; // debug: 1 disables the per-depth minimum width
${HEIGHT_FN}
out vec3 vWorld;
out float vColorCoord;
out float vFade;

const float SHOULDER_MAX = 0.05; // m/z; must equal SHOULDER_MAX_MZ in exactShape.ts

void hide() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vWorld = vec3(0.0);
  vColorCoord = 0.0;
}

// Mirrors render/exactShape.ts pieces(). Keep the two in step.
void main() {
  vFade = 0.0;
  // dummy records have rt0 < 0; ghost records have intensity < 0. Neither is drawn as a point.
  if (aA.z < 0.0 || aA.y < 0.0) { hide(); return; }
  // B: next record of the same scan (a real point or the scan's ghost)
  bool hasB = aB.z >= 0.0 && aB.z == aA.z && aB.w == aA.w;
  // P: previous real point of the same scan
  bool hasP = aP.z >= 0.0 && aP.y >= 0.0 && aP.z == aA.z && aP.w == aA.w;
  float gapB = aB.x - aA.x;
  float gapP = aA.x - aP.x;
  bool joinB = hasB && (uZeroGap <= 0.0 || gapB <= uZeroGap);
  bool joinP = hasP && (uZeroGap <= 0.0 || gapP <= uZeroGap);
  float tA = heightT(aA.y);

  float mz0;
  float mz1;
  float h0;
  float h1;
  bool shoulder = false;
  bool rightPiece = aCorner.w < 0.5;
  if (rightPiece) {
    if (joinB) {
      float iB = aB.y < 0.0 ? -aB.y - 1.0 : aB.y; // a ghost stores -(intensity + 1)
      mz0 = aA.x; mz1 = aB.x; h0 = tA; h1 = heightT(iB);
    } else {
      float s = hasB ? min(gapB * 0.5, SHOULDER_MAX) : SHOULDER_MAX;
      mz0 = aA.x; mz1 = aA.x + s; h0 = tA; h1 = 0.0; shoulder = true;
    }
  } else {
    // joined to P: P's right piece covers this side. First point of a scan in a tile
    // that has ghosts: the neighbouring tile's ghost block covers this side.
    if (joinP || (!hasP && uHasGhosts > 0.5)) { hide(); return; }
    float s = hasP ? min(gapP * 0.5, SHOULDER_MAX) : SHOULDER_MAX;
    mz0 = aA.x - s; mz1 = aA.x; h0 = 0.0; h1 = tA; shoulder = true;
  }

  // a shoulder is never narrower than THIN_PEAK_CONFIG.minShoulderPx at its own depth; it grows away from A
  if (shoulder && uMinWidthOff < 0.5) {
    vec3 gc = vec3(uOrigin.x + (mz0 + mz1) * 0.5 * uWorldPerMz, 0.0,
                   uOrigin.y + (aA.z + aA.w) * 0.5 * uWorldPerSec);
    float clipW = (uVP * vec4(gc, 1.0)).w;
    float minHalf = max(clipW, 0.0) * uPxScale * ${THIN_PEAK_CONFIG.minShoulderPx.toFixed(4)} / uWorldPerMz;
    if (mz1 - mz0 < minHalf) {
      if (rightPiece) mz1 = mz0 + minHalf;
      else mz0 = mz1 - minHalf;
    }
  }

  // wireframe fade on how close together the lines are on screen: the smaller of the
  // piece width (m/z) and depth (time), WIREFRAME_CONFIG.fadeStartPx .. fadeFullPx
  vec3 fc = vec3(uOrigin.x + (mz0 + mz1) * 0.5 * uWorldPerMz, 0.0,
                 uOrigin.y + (aA.z + aA.w) * 0.5 * uWorldPerSec);
  float fW = max((uVP * vec4(fc, 1.0)).w, 1e-4);
  float pxW = (mz1 - mz0) * uWorldPerMz / (uPxScale * fW);
  float pxD = (aA.w - aA.z) * uWorldPerSec / (uPxScale * fW); // depth of the piece (one scan), px
  float pxLine = min(pxW, pxD);                               // spacing of the closest lines
  vFade = clamp((pxLine - ${WIREFRAME_CONFIG.fadeStartPx.toFixed(4)}) / ${Math.max(1e-3, WIREFRAME_CONFIG.fadeFullPx - WIREFRAME_CONFIG.fadeStartPx).toFixed(4)}, 0.0, 1.0);
  if (uLine > 0.5 && uShowSmall < 0.5 && max(h0, h1) < uSmallCutoff) { hide(); return; }

  float mzPos = mix(mz0, mz1, aCorner.x);
  float t = mix(h0, h1, aCorner.x);
  float y = aCorner.y * t * uHEIGHT * uSy;
  float x = uOrigin.x + mzPos * uWorldPerMz;
  float z = uOrigin.y + mix(aA.z, aA.w, aCorner.z) * uWorldPerSec;
  vec3 world = vec3(x, y, z);
  gl_Position = uVP * vec4(world, 1.0);
  // Wireframe lines lie exactly in the faces they outline. They are drawn at their true
  // position (top edges at the top, vertical edges down to the ground) and only their
  // DEPTH is pulled a little towards the camera so they win against the face. The pull
  // is a fixed fraction of the depth range, so it is the same at every zoom.
  if (uLine > 0.5) gl_Position.z -= ${WIREFRAME_CONFIG.depthBias.toExponential(3)} * gl_Position.w;
  vWorld = world;
  vColorCoord = t / uTClampN;
}
`;

// One program for fills and the wireframe pass (F9): the line pass mixes the
// unlit dark surface colour (WIREFRAME_CONFIG); fills are unchanged.
const FRAG_SRC = `#version 300 es
precision highp float;
in vec3 vWorld;
in float vColorCoord;
in float vFade;
out vec4 outColor;
${FRAG_COMMON}
uniform float uMixBlack; // unused (kept so the uniform list is unchanged)
uniform float uUseFade;  // 1 for the wireframe pass
void main() {
  // wireframe pass: as in the C++ original the lines are not lit; they are a dark
  // version of the surface colour (see WIREFRAME_CONFIG in shaders.ts)
  if (uPickDepth > 0.5) { outColor = packDepth24(gl_FragCoord.z); return; }
  if (uUseFade > 0.5) { outColor = wireColour(vColorCoord, vFade); return; }
  outColor = shaded(vWorld, vColorCoord);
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
      "uVP", "uOrigin", "uWorldPerMz", "uWorldPerSec", "uZeroGap",
      "uHasGhosts", "uPxScale", "uGain", "uClampN", "uTClampN", "uMode", "uIntensityMax",
      "uSy", "uHEIGHT", "uRamp", "uLightPos", "uEyePos", "uLightGain", "uFlatLighting", "uPickDepth", "uLine", "uShowSmall",
      "uSmallCutoff", "uMixBlack", "uUseFade", "uMinWidthOff",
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
    opts: { zeroGap: number; hasGhosts: boolean; pxScale: number; minWidthOff?: boolean },
    ui: {
      gain: number;
      clampN: number;
      mode: number;
      intensityMax: number;
      sy: number;
      flatLighting: boolean;
      smallCutoff: number;
      pickDepth?: boolean;
    },
    rampTex: WebGLTexture,
    height: number,
    showSmallValues = false,
  ): void {
    const gl = this.gl;
    this.uniforms(vp, originX, originZ, worldPerMz, worldPerSec, opts, ui, rampTex, height, 0, showSmallValues, 0, 0);
    gl.depthFunc(gl.LESS);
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
    opts: { zeroGap: number; hasGhosts: boolean; pxScale: number; minWidthOff?: boolean },
    ui: {
      gain: number;
      clampN: number;
      mode: number;
      intensityMax: number;
      sy: number;
      flatLighting: boolean;
      smallCutoff: number;
      pickDepth?: boolean;
    },
    rampTex: WebGLTexture,
    height: number,
    showSmallValues: boolean,
  ): void {
    const gl = this.gl;
    this.uniforms(vp, originX, originZ, worldPerMz, worldPerSec, opts, ui, rampTex, height, 1, showSmallValues, 0.55, 1);
    gl.enable(gl.BLEND);
    // colour blends by the line alpha; the canvas alpha stays 1 (otherwise the page shows through the lines)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.depthMask(false);
    gl.depthFunc(gl.LEQUAL);
    gl.bindVertexArray(b.vaoLine);
    gl.drawElementsInstanced(gl.LINES, this.lineIndexCount, gl.UNSIGNED_SHORT, 0, b.instanceCount);
    gl.bindVertexArray(null);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private uniforms(
    vp: Float32Array,
    originX: number,
    originZ: number,
    worldPerMz: number,
    worldPerSec: number,
    opts: { zeroGap: number; hasGhosts: boolean; pxScale: number; minWidthOff?: boolean },
    ui: { gain: number; clampN: number; mode: number; intensityMax: number; sy: number; flatLighting: boolean; smallCutoff: number; pickDepth?: boolean },
    rampTex: WebGLTexture,
    height: number,
    line: number,
    showSmallValues: boolean,
    mixBlack: number,
    useFade: number,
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
    gl.uniform1f(u.uZeroGap, opts.zeroGap);
    gl.uniform1f(u.uHasGhosts, opts.hasGhosts ? 1 : 0);
    gl.uniform1f(u.uPxScale, opts.pxScale);
    gl.uniform1f(u.uLine, line);
    gl.uniform1f(u.uShowSmall, showSmallValues ? 1 : 0);
    gl.uniform1f(u.uSmallCutoff, ui.smallCutoff);
    gl.uniform1f(u.uGain, ui.gain);
    gl.uniform1f(u.uClampN, ui.clampN);
    gl.uniform1f(u.uTClampN, tOfLocal(ui.clampN, ui.mode, ui.intensityMax));
    gl.uniform1i(u.uMode, ui.mode);
    gl.uniform1f(u.uIntensityMax, ui.intensityMax);
    gl.uniform1f(u.uSy, ui.sy);
    gl.uniform1f(u.uHEIGHT, height);
    gl.uniform1f(u.uMixBlack, mixBlack);
    gl.uniform1f(u.uUseFade, useFade);
    gl.uniform1f(u.uMinWidthOff, opts.minWidthOff ? 1 : 0);
    gl.uniform3f(u.uLightPos, lighting.lightPos[0], lighting.lightPos[1], lighting.lightPos[2]);
    gl.uniform3f(u.uEyePos, lighting.eyePos[0], lighting.eyePos[1], lighting.eyePos[2]);
    gl.uniform1f(u.uLightGain, lighting.gain);
    gl.uniform1f(u.uFlatLighting, ui.flatLighting ? 1 : 0);
    gl.uniform1f(u.uPickDepth, ui.pickDepth ? 1 : 0);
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
