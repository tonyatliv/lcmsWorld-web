// The depth-pick pass, GL side: a tiny offscreen target the size of the pick window, a
// way to draw into it, and reading it back. The maths (window matrix, decoding,
// unprojection) is in pick/depth.ts; what to draw is decided by the caller.
//
// The read waits for the GPU (see doPick in app/pick.ts for why it is not asynchronous);
// the target is only 5 x 5 pixels and holds only the tiles under the cursor.

export class DepthPicker {
  private readonly fbo: WebGLFramebuffer;
  private readonly color: WebGLRenderbuffer;
  private readonly depth: WebGLRenderbuffer;
  private readonly gl: WebGL2RenderingContext;
  readonly size: number;

  constructor(gl: WebGL2RenderingContext, size: number) {
    this.gl = gl;
    this.size = size;
    this.color = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.color);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, size, size);
    this.depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, size, size);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`depth-pick framebuffer incomplete (0x${status.toString(16)})`);
  }

  /**
   * Draw into the pick target: cleared to "nothing drawn", depth test on, no blending.
   * `draw` must draw with the pick-window matrix and the depth output switched on.
   * The default framebuffer, viewport, blend state and clear colour are restored afterwards.
   */
  render(draw: () => void, restoreViewport: [number, number]): void {
    const gl = this.gl;
    const blend = gl.isEnabled(gl.BLEND);
    const clear = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.size, this.size);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    draw();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, restoreViewport[0], restoreViewport[1]);
    if (blend) gl.enable(gl.BLEND);
    gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
  }

  /** Read the target (waits for the GPU to finish drawing it). */
  read(): Uint8Array {
    const gl = this.gl;
    const out = new Uint8Array(this.size * this.size * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.readPixels(0, 0, this.size, this.size, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteFramebuffer(this.fbo);
    gl.deleteRenderbuffer(this.color);
    gl.deleteRenderbuffer(this.depth);
  }
}
