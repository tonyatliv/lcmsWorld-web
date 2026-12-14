import { mzToWorld, rtToWorld, type WorldTransform } from "../coords.ts";
import { NO_WARP, WARP_FN } from "./shaders.ts";

/**
 * F4: ground grid lines (C++ Landscape.cpp:1117 / Render.cpp:878-963 base mesh).
 * GL LINES on the ground plane at every layout line value, spanning the whole
 * data area; drawn after the ground and before the tiles with the depth test
 * on, so peaks hide them. Text colour at 30 %.
 */

export class GridLinesRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vbo: WebGLBuffer;
  private readonly uVP: WebGLUniformLocation;
  private readonly uColor: WebGLUniformLocation;
  private readonly uWarp: WebGLUniformLocation;
  private capacity = 4096;
  /** magnify lens for the lines (shaders.ts WARP_FN); set each frame by the main view.
   * Lines along time are single segments, so warping their two ends warps the line. */
  warp: [number, number, number, number] = NO_WARP;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const vs = `#version 300 es
precision highp float;
in vec3 aPos;
uniform mat4 uVP;
${WARP_FN}
void main() { gl_Position = uVP * vec4(aPos.x, aPos.y, warpZ(aPos.z), 1.0); }`;
    const fs = `#version 300 es
precision highp float;
uniform vec4 uColor;
out vec4 outColor;
void main() { outColor = uColor; }`;
    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`gridlines shader: ${gl.getShaderInfoLog(s)}`);
      }
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`gridlines link: ${gl.getProgramInfoLog(p)}`);
    }
    this.program = p;
    this.vao = gl.createVertexArray()!;
    this.vbo = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.capacity * 3 * 4, gl.DYNAMIC_DRAW);
    const loc = gl.getAttribLocation(p, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.uVP = gl.getUniformLocation(p, "uVP")!;
    this.uColor = gl.getUniformLocation(p, "uColor")!;
    this.uWarp = gl.getUniformLocation(p, "uWarp")!;
  }

  /**
   * Build line vertices (world, ground y = 0) for the layout values, each line
   * spanning the whole data bbox. Returns the vertex array for upload.
   */
  static buildVertices(
    mzLines: number[],
    rtLines: number[],
    meta: { mz_min: number; mz_max: number; rt_min: number; rt_max: number },
    t: WorldTransform,
    target: { mz: number; rt: number },
  ): Float32Array {
    const n = (mzLines.length + rtLines.length) * 2;
    const v = new Float32Array(n * 3);
    let o = 0;
    const z0 = rtToWorld(meta.rt_min, target.rt, t);
    const z1 = rtToWorld(meta.rt_max, target.rt, t);
    const x0 = mzToWorld(meta.mz_min, target.mz, t);
    const x1 = mzToWorld(meta.mz_max, target.mz, t);
    for (const mz of mzLines) {
      const x = mzToWorld(mz, target.mz, t);
      v[o++] = x; v[o++] = 0; v[o++] = z0;
      v[o++] = x; v[o++] = 0; v[o++] = z1;
    }
    for (const rt of rtLines) {
      const z = rtToWorld(rt, target.rt, t);
      v[o++] = x0; v[o++] = 0; v[o++] = z;
      v[o++] = x1; v[o++] = 0; v[o++] = z;
    }
    return v;
  }

  /**
   * Draw with blending (30 % text colour over the ground). Depth test is on:
   * tiles drawn afterwards are nearer, so peaks hide the lines.
   */
  draw(vp: Float32Array, vertices: Float32Array, rgb: [number, number, number], alpha = 0.3, depth = true): void {
    const gl = this.gl;
    if (vertices.length === 0) return;
    if (vertices.length / 3 > this.capacity) {
      this.capacity = vertices.length / 3;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity * 3 * 4, gl.DYNAMIC_DRAW);
    }
    gl.useProgram(this.program);
    if (depth) gl.enable(gl.DEPTH_TEST);
    else gl.disable(gl.DEPTH_TEST); // overlays (MS2 markers) drawn on top of the surface
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniformMatrix4fv(this.uVP, false, vp);
    // rgb is 0..255 (parseHex); the shader wants 0..1 (every line drew white before)
    gl.uniform4f(this.uColor, rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, alpha);
    gl.uniform4f(this.uWarp, this.warp[0], this.warp[1], this.warp[2], this.warp[3]);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
    gl.drawArrays(gl.LINES, 0, vertices.length / 3);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }
}
