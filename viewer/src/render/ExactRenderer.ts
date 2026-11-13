import { FRAG_COMMON, HEIGHT_FN } from "./shaders.ts";

/**
 * Exact tiles as instanced unit boxes (S10, B7). Shared unit-box geometry
 * (8 corners, top + 4 sides, no bottom); per-tile instance buffer bound twice
 * (attribute A at offset 0, attribute B at offset 16, stride 16, divisor 1).
 */

const VERT_SRC = `#version 300 es
precision highp float;
in vec3 aCorner;   // (u, v, w) in {0,1}^3
in vec4 aA;        // dmz, intensity, rt0, rt1
in vec4 aB;        // same for point i+1
uniform mat4 uVP;
uniform vec2 uOrigin;      // tile mz_min/rt_min in camera-relative world (x,z)
uniform float uWorldPerMz;
uniform float uWorldPerSec;
uniform float uProfile;    // 1 profile, 0 centroid
uniform float uGapMz;      // max mz gap for connecting points
uniform float uStickHalfWidth; // one pixel at target distance, in mz units
${HEIGHT_FN}
out vec3 vWorld;
out float vColorCoord;

void main() {
  if (aA.z < 0.0) { // dummy: emit a degenerate position outside the frustum
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vWorld = vec3(0.0);
    vColorCoord = 0.0;
    return;
  }
  bool sameScan = aB.z == aA.z && aB.w == aA.w;
  bool connected = sameScan && uProfile > 0.5 && (aB.x - aA.x) <= uGapMz;

  float dmz = mix(aA.x, connected ? aB.x : aA.x, aCorner.x);
  float inten = connected ? mix(aA.y, aB.y, aCorner.x) : aA.y;
  if (!connected) {
    // stick: constant height, one-pixel half-width centred on the point
    dmz = aA.x + (aCorner.x * 2.0 - 1.0) * uStickHalfWidth;
    inten = aA.y;
  }
  float t = heightT(inten);
  float y = aCorner.y * t * uHEIGHT * uSy;
  float x = uOrigin.x + dmz * uWorldPerMz;
  float z = uOrigin.y + mix(aA.z, aA.w, aCorner.z) * uWorldPerSec;
  vec3 world = vec3(x, y, z);
  vWorld = world;
  vColorCoord = t / uTClampN;
  gl_Position = uVP * vec4(world, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec3 vWorld;
in float vColorCoord;
out vec4 outColor;
${FRAG_COMMON}
void main() { outColor = shaded(vWorld, vColorCoord); }
`;

function unitBox(): { vertices: Float32Array; indices: Uint16Array } {
  // corners (u,v,w); v is the vertical (height) axis
  const v: number[] = [];
  for (let w = 0; w <= 1; w++) {
    for (let u = 0; u <= 1; u++) {
      for (let vv = 0; vv <= 1; vv++) v.push(u, vv, w);
    }
  }
  // vertex index of (u,vv,w) is w*4 + u*2 + vv
  const vi = (u: number, vv: number, w: number) => w * 4 + u * 2 + vv;
  const idx: number[] = [];
  // top (vv=1): u,v? quad over u,w
  idx.push(vi(0, 1, 0), vi(0, 1, 1), vi(1, 1, 1), vi(0, 1, 0), vi(1, 1, 1), vi(1, 1, 0));
  // four sides (skip bottom)
  idx.push(vi(0, 0, 0), vi(0, 0, 1), vi(0, 1, 1), vi(0, 0, 0), vi(0, 1, 1), vi(0, 1, 0)); // w=0 side
  idx.push(vi(1, 0, 0), vi(1, 1, 0), vi(1, 1, 1), vi(1, 0, 0), vi(1, 1, 1), vi(1, 0, 1)); // w=1 side
  idx.push(vi(0, 0, 0), vi(1, 0, 0), vi(1, 1, 0), vi(0, 0, 0), vi(1, 1, 0), vi(0, 1, 0)); // u=0 side
  idx.push(vi(0, 0, 1), vi(0, 1, 1), vi(1, 1, 1), vi(0, 0, 1), vi(1, 1, 1), vi(1, 0, 1)); // u=1 side
  return { vertices: new Float32Array(v), indices: new Uint16Array(idx) };
}

export interface TileBuffers {
  vbo: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  instanceCount: number; // points (excluding the dummy)
}

export class ExactRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly boxVbo: WebGLBuffer;
  private readonly boxIbo: WebGLBuffer;
  private readonly indexCount: number;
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
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT_SRC));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAG_SRC));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`exact link: ${gl.getProgramInfoLog(p)}`);
    }
    this.program = p;
    for (const name of [
      "uVP", "uOrigin", "uWorldPerMz", "uWorldPerSec", "uProfile", "uGapMz",
      "uStickHalfWidth", "uGain", "uClampN", "uTClampN", "uMode", "uIntensityMax",
      "uSy", "uHEIGHT", "uRamp", "uLightDir", "uFlatLighting",
    ]) {
      this.u[name] = gl.getUniformLocation(p, name);
    }
    const box = unitBox();
    this.boxVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.boxVbo);
    gl.bufferData(gl.ARRAY_BUFFER, box.vertices, gl.STATIC_DRAW);
    this.boxIbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, box.indices, gl.STATIC_DRAW);
    this.indexCount = box.indices.length;
  }

  /** Per-tile VAO: shared box (divisor 0) + the instance buffer bound twice (divisor 1). */
  createTileBuffers(instances: Float32Array): TileBuffers {
    const gl = this.gl;
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STATIC_DRAW);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.boxVbo);
    const locA = gl.getAttribLocation(this.program, "aCorner");
    gl.enableVertexAttribArray(locA);
    gl.vertexAttribPointer(locA, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(locA, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const locA2 = gl.getAttribLocation(this.program, "aA");
    const locB2 = gl.getAttribLocation(this.program, "aB");
    gl.enableVertexAttribArray(locA2);
    gl.vertexAttribPointer(locA2, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(locA2, 1);
    gl.enableVertexAttribArray(locB2);
    gl.vertexAttribPointer(locB2, 4, gl.FLOAT, false, 16, 16);
    gl.vertexAttribDivisor(locB2, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxIbo);
    gl.bindVertexArray(null);
    return { vbo, vao, instanceCount: instances.length / 4 - 1 };
  }

  freeTileBuffers(b: TileBuffers): void {
    this.gl.deleteBuffer(b.vbo);
    this.gl.deleteVertexArray(b.vao);
  }

  draw(
    b: TileBuffers,
    vp: Float32Array,
    originX: number,
    originZ: number,
    worldPerMz: number,
    worldPerSec: number,
    opts: { profile: boolean; gapMz: number; stickHalfWidthMz: number },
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
  ): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.uniformMatrix4fv(this.u.uVP, false, vp);
    gl.uniform2f(this.u.uOrigin, originX, originZ);
    gl.uniform1f(this.u.uWorldPerMz, worldPerMz);
    gl.uniform1f(this.u.uWorldPerSec, worldPerSec);
    gl.uniform1f(this.u.uProfile, opts.profile ? 1 : 0);
    gl.uniform1f(this.u.uGapMz, opts.gapMz);
    gl.uniform1f(this.u.uStickHalfWidth, opts.stickHalfWidthMz);
    gl.uniform1f(this.u.uGain, ui.gain);
    gl.uniform1f(this.u.uClampN, ui.clampN);
    gl.uniform1f(this.u.uTClampN, tOfLocal(ui.clampN, ui.mode, ui.intensityMax));
    gl.uniform1i(this.u.uMode, ui.mode);
    gl.uniform1f(this.u.uIntensityMax, ui.intensityMax);
    gl.uniform1f(this.u.uSy, ui.sy);
    gl.uniform1f(this.u.uHEIGHT, height);
    gl.uniform3f(this.u.uLightDir, 0.4, 0.9, 0.3);
    gl.uniform1f(this.u.uFlatLighting, ui.flatLighting ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, rampTex);
    gl.uniform1i(this.u.uRamp, 2);
    gl.bindVertexArray(b.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, b.instanceCount);
    gl.bindVertexArray(null);
  }
}

function tOfLocal(n: number, mode: number, intensityMax: number): number {
  if (mode === 0) return n;
  if (mode === 1) return Math.sqrt(n);
  return Math.log2(1 + n * intensityMax) / Math.log2(1 + intensityMax);
}
