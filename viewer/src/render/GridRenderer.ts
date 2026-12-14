
/**
 * Grid tile rendering (S8, B7). One R32F 2D array texture GRID_W x GRID_H x LAYERS,
 * one R32F texture (GRID_H x LAYERS) for row_rt. A tile owns a layer slot.
 * Shared mesh: GRID_W x GRID_H vertices (col,row,skirt) + skirt ring.
 */

export const GRID_W = 128;
export const GRID_H = 64;
import { HEIGHT } from "../coords.ts"; // F1/R13: one definition (coords.ts)
export { HEIGHT };

import { FRAG_COMMON, HEIGHT_FN, lighting, NO_WARP, WARP_FN, WIREFRAME_CONFIG } from "./shaders.ts";
import { RAMP_SIZE, rampRgba } from "./rampData.ts";

const VERT_SRC = `#version 300 es
precision highp float;
precision highp sampler2DArray;
precision highp sampler2D;
in vec3 aMesh; // col, row, skirt flag
uniform mat4 uVP;
// per tile (computed in doubles on the CPU, cast here)
uniform vec3 uOrigin;        // tile corner in world (camera-relative)
uniform float uCellX;        // world units per m/z cell
uniform float uLine;         // 1 = wireframe pass
uniform float uWorldPerSec;  // world units per second
uniform ivec2 uSize;         // tile w,h
uniform int uLayer;
uniform float uExtent;       // tile time extent in world units (rt_max - rt_min)
uniform float uShowSmall;    // F9: draw lines whose top is below the small-value cutoff
uniform float uSmallCutoff;  // lines are left off below this fraction of the height scale
uniform float uFade;         // F9: wireframe line fade for this tile (0..1)
uniform float uSmooth;       // 1 = "Smooth surface": output vNormal for the fragment shader
// globals
uniform sampler2DArray uGrid;
uniform sampler2D uRowRt;
${HEIGHT_FN}
${WARP_FN}
out vec3 vWorld;
out float vColorCoord;
out float vFade;
out vec3 vNormal;            // smooth normal (zero when uSmooth is off)
out float vZPre;             // world z before the magnify lens (WARP_FN)

// "Smooth surface": the grid is one connected height map, so a vertex normal comes from
// central differences to the neighbouring cells (one-sided at the tile's edges).
float cellY(int c, int r) { return heightT(texelFetch(uGrid, ivec3(c, r, uLayer), 0).r) * uHEIGHT * uSy; }
float rowZ(int r) { return texelFetch(uRowRt, ivec2(r, uLayer), 0).r * uWorldPerSec; }
vec3 gridNormal(int col, int row) {
  int c0 = max(col - 1, 0);
  int c1 = min(col + 1, uSize.x - 1);
  int r0 = max(row - 1, 0);
  int r1 = min(row + 1, uSize.y - 1);
  vec3 alongMz = vec3(float(c1 - c0) * uCellX, cellY(c1, row) - cellY(c0, row), 0.0);
  vec3 alongRt = vec3(0.0, cellY(col, r1) - cellY(col, r0), rowZ(r1) - rowZ(r0));
  return cross(alongRt, alongMz); // points up; zero length if the tile is one cell wide
}

void main() {
  vFade = uFade;
  vNormal = vec3(0.0);
  vZPre = 0.0;
  int col = min(int(aMesh.x), uSize.x - 1);
  int row = min(int(aMesh.y), uSize.y - 1);
  float x;
  if (aMesh.x <= 0.0) x = 0.0;
  else if (aMesh.x >= float(uSize.x - 1)) x = float(uSize.x) * uCellX;
  else x = (aMesh.x + 0.5) * uCellX;
  float z;
  if (aMesh.y <= 0.0) z = 0.0;
  else if (aMesh.y >= float(uSize.y - 1)) z = uExtent;
  else z = texelFetch(uRowRt, ivec2(row, uLayer), 0).r * uWorldPerSec;
  float t = heightT(texelFetch(uGrid, ivec3(col, row, uLayer), 0).r);
  if (uLine > 0.5 && uShowSmall < 0.5 && t < uSmallCutoff) {
    // not off-screen: a line to a vertex parked outside the clip box is
    // clipped to the screen edge, which paints long straight lines over the
    // picture. Stay at the vertex's ground position and fade to 0 instead, so
    // both-small segments are invisible and half-small ones drop to the floor.
    vFade = 0.0;
    vec3 ground = uOrigin + vec3(x, 0.0, z);
    vZPre = ground.z;
    ground.z = warpZ(ground.z);
    gl_Position = uVP * vec4(ground, 1.0);
    vWorld = ground;
    vColorCoord = 0.0;
    return;
  }
  float y = aMesh.z > 0.0 ? 0.0 : t * uHEIGHT * uSy;
  if (uSmooth > 0.5) vNormal = gridNormal(col, row);
  vColorCoord = t / uTClampN;
  vec3 world = uOrigin + vec3(x, y, z);
  vZPre = world.z;
  world.z = warpZ(world.z);
  vWorld = world;
  gl_Position = uVP * vec4(world, 1.0);
  if (uLine > 0.5) gl_Position.z -= ${WIREFRAME_CONFIG.depthBias.toExponential(3)} * gl_Position.w; // see ExactRenderer
}
`;

// One program for fills and the wireframe pass (F9), as in ExactRenderer.
const FRAG_SRC = `#version 300 es
precision highp float;
in vec3 vWorld;
in float vColorCoord;
in float vFade;
in vec3 vNormal;
in float vZPre;
out vec4 outColor;
${FRAG_COMMON}
uniform float uMixBlack; // unused (kept so the uniform list is unchanged)
uniform float uUseFade;  // 1 for the wireframe pass
uniform float uSmooth;   // 1 = "Smooth surface"
uniform vec4 uWarp;      // magnify lens (WARP_FN): mode 1 leaves the window to the slabs
uniform vec4 uClip;      // world x0, x1, z0, z1
uniform float uUseClip;  // 1 = discard outside uClip
void main() {
  if (uUseClip > 0.5 && (vWorld.x < uClip.x || vWorld.x > uClip.y || vZPre < uClip.z || vZPre > uClip.w)) discard;
  if (uWarp.z > 1.0 && uWarp.w > 0.5 && abs(vZPre - uWarp.x) < uWarp.y) discard;
  // wireframe pass: as in the C++ original the lines are not lit; they are a dark
  // version of the surface colour (see WIREFRAME_CONFIG in shaders.ts)
  if (uPickDepth > 0.5) { outColor = packDepth24(gl_FragCoord.z); return; }
  if (uUseFade > 0.5) { outColor = wireColour(vColorCoord, vFade); return; }
  vec3 nFlat = flatNormal(vWorld);
  // the skirts round a tile's edge are vertical walls: kept flat
  if (uSmooth > 0.5 && abs(nFlat.y) > 0.01) outColor = litColour(vWorld, vColorCoord, smoothOr(vNormal, vWorld));
  else outColor = litColour(vWorld, vColorCoord, nFlat);
}
`;

export class GridRenderer {
  readonly layers: number;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vaoLine: WebGLVertexArrayObject;
  private readonly indexCount: number;
  private readonly lineIndexCount: number;
  private readonly gridTex: WebGLTexture;
  private readonly rowRtTex: WebGLTexture;
  private readonly rampTex: WebGLTexture;
  private readonly free: number[];
  private readonly u: Record<string, WebGLUniformLocation | null> = {};

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number;
    this.layers = Math.min(2048, maxLayers);
    this.program = this.link(VERT_SRC, FRAG_SRC);
    const UNIS = [
      "uVP", "uOrigin", "uCellX", "uWorldPerSec", "uSize", "uLayer", "uExtent",
      "uGrid", "uRowRt", "uGain", "uClampN", "uTClampN", "uMode",
      "uIntensityMax", "uSy", "uHEIGHT", "uRamp", "uLightPos", "uEyePos", "uLightGain", "uFlatLighting", "uPickDepth", "uSmooth", "uFloor", "uWarp",
      "uLine", "uShowSmall", "uSmallCutoff", "uFade", "uMixBlack", "uUseFade",
      "uClip", "uUseClip",
    ];
    for (const name of UNIS) this.u[name] = gl.getUniformLocation(this.program, name);
    const mesh = this.buildMesh();
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(this.program, "aMesh");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
    const ibo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    // F9: the fill VAO's element binding is complete; bind null before the line
    // index buffer, otherwise the line buffer overwrites the fill VAO's ibo.
    gl.bindVertexArray(null);
    // F9: wireframe index buffer over the same mesh - for each cell the edge to
    // the next column and the edge to the next row (skirt ring excluded)
    const lineIdx: number[] = [];
    const mvi = (c: number, r: number) => r * GRID_W + c;
    for (let r = 0; r < GRID_H; r++) {
      for (let c = 0; c < GRID_W; c++) {
        if (c + 1 < GRID_W) lineIdx.push(mvi(c, r), mvi(c + 1, r));
        if (r + 1 < GRID_H) lineIdx.push(mvi(c, r), mvi(c, r + 1));
      }
    }
    const lineIbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(lineIdx), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    const vaoLine = gl.createVertexArray()!;
    gl.bindVertexArray(vaoLine);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const locL = gl.getAttribLocation(this.program, "aMesh");
    gl.enableVertexAttribArray(locL);
    gl.vertexAttribPointer(locL, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineIbo);
    gl.bindVertexArray(null);
    this.vaoLine = vaoLine;
    this.lineIndexCount = lineIdx.length;
    this.indexCount = mesh.indices.length;

    this.gridTex = this.makeArrayTexture();
    this.rowRtTex = this.makeRowRtTexture();
    this.rampTex = this.makeRampTexture();
    this.free = [];
    for (let i = this.layers - 1; i >= 0; i--) this.free.push(i);
  }

  static create(gl: WebGL2RenderingContext): GridRenderer {
    return new GridRenderer(gl);
  }

  private link(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`grid shader: ${gl.getShaderInfoLog(s)}`);
      }
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`grid link: ${gl.getProgramInfoLog(p)}`);
    }
    return p;
  }

  private makeArrayTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    // drop any earlier error, so the check below is about this allocation only
    while (gl.getError() !== gl.NO_ERROR) { /* clear */ }
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R32F, GRID_W, GRID_H, this.layers);
    // phone GPUs can refuse this one large block (GL_OUT_OF_MEMORY) without throwing;
    // every tile upload would then fail silently and no surface would be drawn
    const storageErr = gl.getError();
    if (storageErr !== gl.NO_ERROR) {
      const mb = (GRID_W * GRID_H * 4 * this.layers) / 2 ** 20;
      throw new Error(`grid texture: the GPU could not allocate ${this.layers} layers of ${GRID_W}x${GRID_H} R32F (${mb.toFixed(0)} MB), GL error 0x${storageErr.toString(16)}`);
    }
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return tex;
  }

  private makeRowRtTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, GRID_H, this.layers);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const zero = new Float32Array(GRID_H * this.layers);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GRID_H, this.layers, gl.RED, gl.FLOAT, zero);
    return tex;
  }

  private makeRampTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, RAMP_SIZE, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, RAMP_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, rampRgba());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return tex;
  }

  /** GRID_W x GRID_H quad grid + skirt ring (S8 step 2). */
  private buildMesh(): { vertices: Float32Array; indices: Uint32Array } {
    const verts: number[] = [];
    const idx: number[] = [];
    const vi = (c: number, r: number) => r * GRID_W + c;
    for (let r = 0; r < GRID_H; r++) {
      for (let c = 0; c < GRID_W; c++) verts.push(c, r, 0);
    }
    for (let r = 0; r < GRID_H - 1; r++) {
      for (let c = 0; c < GRID_W - 1; c++) {
        const a = vi(c, r);
        const b = vi(c + 1, r);
        const d = vi(c, r + 1);
        const e = vi(c + 1, r + 1);
        idx.push(a, b, e, a, e, d);
      }
    }
    const ring: number[] = [];
    for (let c = 0; c < GRID_W; c++) ring.push(vi(c, 0));
    for (let r = 1; r < GRID_H; r++) ring.push(vi(GRID_W - 1, r));
    for (let c = GRID_W - 2; c >= 0; c--) ring.push(vi(c, GRID_H - 1));
    for (let r = GRID_H - 2; r >= 1; r--) ring.push(vi(0, r));
    const skirtBase = GRID_W * GRID_H;
    for (const v of ring) {
      verts.push(v % GRID_W, Math.floor(v / GRID_W), 1);
    }
    for (let i = 0; i < ring.length; i++) {
      const b0 = ring[i];
      const b1 = ring[(i + 1) % ring.length];
      const r0 = skirtBase + i;
      const r1 = skirtBase + ((i + 1) % ring.length);
      idx.push(b0, r0, r1, b0, r1, b1);
    }
    return { vertices: new Float32Array(verts), indices: new Uint32Array(idx) };
  }

  allocLayer(): number | null {
    return this.free.pop() ?? null;
  }

  /** F1/R6 e2e hook: how many layer slots are unallocated. */
  get freeLayers(): number {
    return this.free.length;
  }

  freeLayer(layer: number): void {
    this.free.push(layer);
  }

  /** Install a worker-produced padded plane (128*64) + padded rowRt (64) into a layer. */
  uploadPlane(layer: number, plane: Float32Array, rowRt: Float32Array): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.gridTex);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, GRID_W, GRID_H, 1, gl.RED, gl.FLOAT, plane);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.rowRtTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, layer, GRID_H, 1, gl.RED, gl.FLOAT, rowRt);
  }

  draw(
    vp: Float32Array,
    tile: GridDrawInfo,
    layer: number,
    cellX: number,
    worldPerSec: number,
    originX: number,
    originZ: number,
    ui: GridUniforms,
    clip: [number, number, number, number] | null,
  ): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.uniformMatrix4fv(this.u.uVP, false, vp);
    gl.uniform3f(this.u.uOrigin, originX, 0, originZ);
    gl.uniform1f(this.u.uCellX, cellX);
    gl.uniform1f(this.u.uWorldPerSec, worldPerSec);
    gl.uniform2i(this.u.uSize, tile.gridW, tile.gridH);
    gl.uniform1i(this.u.uLayer, layer);
    gl.uniform1f(this.u.uExtent, (tile.rtMax - tile.rtMin) * worldPerSec);
    gl.uniform1f(this.u.uLine, 0);
    gl.uniform1f(this.u.uMixBlack, 0);
    gl.uniform1f(this.u.uUseFade, 0);
    gl.uniform1f(this.u.uUseClip, clip ? 1 : 0);
    if (clip) gl.uniform4f(this.u.uClip, clip[0], clip[1], clip[2], clip[3]);
    this.setSharedUniforms(ui);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.gridTex);
    gl.uniform1i(this.u.uGrid, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.rowRtTex);
    gl.uniform1i(this.u.uRowRt, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.rampTex);
    gl.uniform1i(this.u.uRamp, 2);
    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }

  /** Wireframe pass (F9): caller skips the call when the tile fade < 0.02. */
  drawLine(
    vp: Float32Array,
    tile: GridDrawInfo,
    layer: number,
    cellX: number,
    worldPerSec: number,
    originX: number,
    originZ: number,
    ui: GridUniforms,
    fade: number,
    showSmallValues: boolean,
    clip: [number, number, number, number] | null,
  ): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.uniformMatrix4fv(this.u.uVP, false, vp);
    gl.uniform3f(this.u.uOrigin, originX, 0, originZ);
    gl.uniform1f(this.u.uCellX, cellX);
    gl.uniform1f(this.u.uWorldPerSec, worldPerSec);
    gl.uniform2i(this.u.uSize, tile.gridW, tile.gridH);
    gl.uniform1i(this.u.uLayer, layer);
    gl.uniform1f(this.u.uExtent, (tile.rtMax - tile.rtMin) * worldPerSec);
    gl.uniform1f(this.u.uLine, 1);
    gl.uniform1f(this.u.uShowSmall, showSmallValues ? 1 : 0);
    gl.uniform1f(this.u.uFade, fade);
    gl.uniform1f(this.u.uMixBlack, 0.55);
    gl.uniform1f(this.u.uUseFade, 1);
    gl.uniform1f(this.u.uUseClip, clip ? 1 : 0);
    if (clip) gl.uniform4f(this.u.uClip, clip[0], clip[1], clip[2], clip[3]);
    this.setSharedUniformsOn(this.u, ui);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.gridTex);
    gl.uniform1i(this.u.uGrid, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.rowRtTex);
    gl.uniform1i(this.u.uRowRt, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.rampTex);
    gl.uniform1i(this.u.uRamp, 2);
    gl.enable(gl.BLEND);
    // colour blends by the line alpha; the canvas alpha stays 1 (otherwise the page shows through the lines)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.depthMask(false);
    gl.bindVertexArray(this.vaoLine);
    gl.drawElements(gl.LINES, this.lineIndexCount, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private setSharedUniforms(ui: GridUniforms): void {
    this.setSharedUniformsOn(this.u, ui);
  }

  private setSharedUniformsOn(u: Record<string, WebGLUniformLocation | null>, ui: GridUniforms): void {
    const gl = this.gl;
    gl.uniform1f(u.uGain, ui.gain);
    gl.uniform1f(u.uClampN, ui.clampN);
    gl.uniform1f(u.uTClampN, tOf(ui.clampN, ui.mode, ui.intensityMax));
    gl.uniform1i(u.uMode, ui.mode);
    gl.uniform1f(u.uIntensityMax, ui.intensityMax);
    gl.uniform1f(u.uSy, ui.sy);
    gl.uniform1f(u.uHEIGHT, HEIGHT);
    gl.uniform3f(u.uLightPos, lighting.lightPos[0], lighting.lightPos[1], lighting.lightPos[2]);
    gl.uniform3f(u.uEyePos, lighting.eyePos[0], lighting.eyePos[1], lighting.eyePos[2]);
    gl.uniform1f(u.uLightGain, lighting.gain);
    gl.uniform1f(u.uFlatLighting, ui.flatLighting ? 1 : 0);
    gl.uniform1f(u.uPickDepth, ui.pickDepth ? 1 : 0);
    gl.uniform1f(u.uSmallCutoff, ui.smallCutoff);
    gl.uniform1f(u.uSmooth, ui.smooth ? 1 : 0);
    gl.uniform1f(u.uFloor, ui.floor ?? 0);
    const w = ui.warp ?? NO_WARP;
    gl.uniform4f(u.uWarp, w[0], w[1], w[2], w[3]);
  }

  /** Shared GPU state for other programs that reuse the ramp texture. */
  get rampTexture(): WebGLTexture {
    return this.rampTex;
  }
}

export interface GridUniforms {
  gain: number;
  clampN: number;
  mode: number; // 0 linear, 1 sqrt, 2 log
  intensityMax: number;
  sy: number;
  flatLighting: boolean;
  smallCutoff: number; // wireframe: lines off below this fraction of the height scale
  pickDepth?: boolean; // depth-pick pass: write packed depth instead of colour (pick/depth.ts)
  smooth?: boolean; // "Smooth surface": normals averaged between neighbouring cells
  floor?: number; // noise floor in intensity units (0 = off)
  warp?: [number, number, number, number]; // magnify lens (shaders.ts WARP_FN)
}

export interface GridDrawInfo {
  gridW: number;
  gridH: number;
  mzMin: number;
  mzMax: number;
  rtMin: number;
  rtMax: number;
}

export function tOf(n: number, mode: number, intensityMax: number): number {
  if (mode === 0) return n;
  if (mode === 1) return Math.sqrt(n);
  return Math.log2(1 + n * intensityMax) / Math.log2(1 + intensityMax);
}
