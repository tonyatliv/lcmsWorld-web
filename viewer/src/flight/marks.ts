/**
 * Secret flight mode: m/z / time markers lying flat on the ground (user).
 * Each is a textured quad drawn with the depth test on (no depth writes), so
 * the terrain and the aircraft hide it. Label texts are drawn once into cells
 * of a texture atlas (a 2D canvas), reused while they stay in use.
 */

/** one atlas cell, CSS-independent texels; the quad keeps this aspect */
export const MARK_CELL_W = 256;
export const MARK_CELL_H = 96;
const ATLAS = 2048;
const COLS = ATLAS / MARK_CELL_W;
const ROWS = Math.floor(ATLAS / MARK_CELL_H);
/** floats per vertex: x y z u v alpha */
const VF = 6;

export interface GroundMark {
  /** centre, camera-relative world (as the scene's vp expects) */
  x: number;
  z: number;
  text: string;
  alpha: number;
}

export class GroundMarks {
  private readonly gl: WebGL2RenderingContext;
  private readonly prog: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vbo: WebGLBuffer;
  private readonly ibo: WebGLBuffer;
  private readonly tex: WebGLTexture;
  private readonly uVP: WebGLUniformLocation;
  private readonly cell = document.createElement("canvas");
  private readonly ctx2d: CanvasRenderingContext2D;
  /** text -> atlas slot */
  private readonly slots = new Map<string, number>();
  private capacity = 0;
  private verts = new Float32Array(0);

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const vs = `#version 300 es
precision highp float;
in vec3 aPos;
in vec2 aUv;
in float aAlpha;
uniform mat4 uVP;
out vec2 vUv;
out float vAlpha;
void main() { vUv = aUv; vAlpha = aAlpha; gl_Position = uVP * vec4(aPos, 1.0); }`;
    const fs = `#version 300 es
precision mediump float;
in vec2 vUv;
in float vAlpha;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  vec4 c = texture(uTex, vUv);
  float a = c.a * vAlpha;
  if (a < 0.01) discard;
  outColor = vec4(c.rgb, a);
}`;
    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`ground marks shader: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`ground marks link: ${gl.getProgramInfoLog(p)}`);
    this.prog = p;
    this.uVP = gl.getUniformLocation(p, "uVP")!;
    this.vao = gl.createVertexArray()!;
    this.vbo = gl.createBuffer()!;
    this.ibo = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const stride = VF * 4;
    const at = (name: string, n: number, off: number): void => {
      const loc = gl.getAttribLocation(p, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, off * 4);
    };
    at("aPos", 3, 0);
    at("aUv", 2, 3);
    at("aAlpha", 1, 5);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bindVertexArray(null);
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texStorage2D(gl.TEXTURE_2D, Math.log2(ATLAS) + 1, gl.RGBA8, ATLAS, ATLAS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.clearAtlas();
    this.cell.width = MARK_CELL_W;
    this.cell.height = MARK_CELL_H;
    this.ctx2d = this.cell.getContext("2d")!;
  }

  stale(): boolean {
    return !this.gl.isProgram(this.prog);
  }

  private clearAtlas(): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ATLAS, ATLAS, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(ATLAS * ATLAS * 4));
    this.slots.clear();
  }

  /** the atlas slot holding `text`, drawing it if new; false if the atlas had to be emptied */
  private slotOf(text: string, used: Set<number>): number {
    const have = this.slots.get(text);
    if (have !== undefined) return have;
    let slot = -1;
    if (this.slots.size < COLS * ROWS) slot = this.slots.size;
    else {
      // full: take a slot no marker uses this frame
      for (const [t, s] of this.slots) {
        if (!used.has(s)) {
          this.slots.delete(t);
          slot = s;
          break;
        }
      }
    }
    if (slot < 0) return -1;
    const c = this.ctx2d;
    c.clearRect(0, 0, MARK_CELL_W, MARK_CELL_H);
    c.font = "700 36px ui-monospace, monospace";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.lineJoin = "round";
    c.lineWidth = 5;
    c.strokeStyle = "rgba(20,20,20,0.45)";
    c.fillStyle = "#cfc8b4"; // warm grey, not white
    const lines = text.split("\n");
    lines.forEach((ln, i) => {
      const y = MARK_CELL_H / 2 + (i - (lines.length - 1) / 2) * 40;
      c.strokeText(ln, MARK_CELL_W / 2, y);
      c.fillText(ln, MARK_CELL_W / 2, y);
    });
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, (slot % COLS) * MARK_CELL_W, Math.floor(slot / COLS) * MARK_CELL_H, gl.RGBA, gl.UNSIGNED_BYTE, this.cell);
    this.slots.set(text, slot);
    this.mipsDirty = true;
    return slot;
  }
  private mipsDirty = false;

  /**
   * Draw the marks as quads at height y, `gw` wide (world), text up towards -z
   * (it reads normally looking towards lower time, the viewer's opening view;
   * the other way it is upside down - fixed, so it never turns).
   */
  draw(vp: Float32Array, marks: GroundMark[], y: number, gw: number): void {
    const gl = this.gl;
    if (marks.length === 0) return;
    const gh = (gw * MARK_CELL_H) / MARK_CELL_W;
    if (marks.length > this.capacity) {
      this.capacity = marks.length;
      this.verts = new Float32Array(this.capacity * 4 * VF);
      const idx = new Uint16Array(this.capacity * 6);
      for (let i = 0; i < this.capacity; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
    }
    const used = new Set<number>();
    for (const m of marks) {
      const s = this.slots.get(m.text);
      if (s !== undefined) used.add(s);
    }
    const v = this.verts;
    let n = 0;
    for (const m of marks) {
      const slot = this.slotOf(m.text, used);
      if (slot < 0) continue;
      used.add(slot);
      const u0 = ((slot % COLS) * MARK_CELL_W) / ATLAS;
      const v0 = (Math.floor(slot / COLS) * MARK_CELL_H) / ATLAS;
      const u1 = u0 + MARK_CELL_W / ATLAS;
      const v1 = v0 + MARK_CELL_H / ATLAS;
      const x0 = m.x - gw / 2;
      const x1 = m.x + gw / 2;
      const z0 = m.z - gh / 2; // top of the text
      const z1 = m.z + gh / 2;
      const o = n * 4 * VF;
      v.set([x0, y, z0, u0, v0, m.alpha, x1, y, z0, u1, v0, m.alpha, x1, y, z1, u1, v1, m.alpha, x0, y, z1, u0, v1, m.alpha], o);
      n++;
    }
    if (n === 0) return;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (this.mipsDirty) {
      gl.generateMipmap(gl.TEXTURE_2D);
      this.mipsDirty = false;
    }
    const offsetOn = gl.isEnabled(gl.POLYGON_OFFSET_FILL);
    const blendOn = gl.isEnabled(gl.BLEND);
    const cullOn = gl.isEnabled(gl.CULL_FACE);
    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.uVP, false, vp);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, v.subarray(0, n * 4 * VF), gl.DYNAMIC_DRAW);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawElements(gl.TRIANGLES, n * 6, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    if (offsetOn) gl.enable(gl.POLYGON_OFFSET_FILL);
    if (!blendOn) gl.disable(gl.BLEND);
    if (cullOn) gl.enable(gl.CULL_FACE);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.vbo);
    gl.deleteBuffer(this.ibo);
    gl.deleteTexture(this.tex);
    gl.deleteProgram(this.prog);
  }
}
