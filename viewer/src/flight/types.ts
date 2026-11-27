import type { OrbitCamera } from "../camera/OrbitCamera.ts";
import type { SurfaceCtx } from "../pick/surface.ts";
import type { Meta } from "../format/meta.ts";
import type { WorldTransform } from "../coords.ts";

/**
 * Secret flight mode: the narrow interface between the viewer (main.ts) and the
 * flight module. main.ts only imports these types (erased at build time); the
 * module itself is a separate chunk fetched by a dynamic import when the secret
 * word is typed, so the normal viewer path neither downloads nor runs it.
 */

/** Surface under a data point: world height and true intensity (null: no drawn tile there). */
export interface SurfaceSample {
  y: number;
  raw: number;
}

export interface FlightHost {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  /** stage element the HUD is placed in */
  stage: HTMLElement;
  /** identity of the open file; flight ends when it changes or becomes null */
  file(): object | null;
  meta(): Meta;
  transform(): WorldTransform;
  camera: OrbitCamera;
  target(): { mz: number; rt: number };
  /** set the orbit target without clamping (the chase camera may look past the data edge) */
  setTarget(mz: number, rt: number): void;
  /** surface query over the tiles drawn last frame, with one context per call */
  surface(): ((mz: number, rt: number) => SurfaceSample | null) | null;
  /** the picking context over the tiles drawn last frame (for area queries) */
  surfaceCtx(): SurfaceCtx | null;
  /** the viewer's last render time (ms, JavaScript) and drawn tile count: for the F read-out */
  renderMs(): number;
  drawnTiles(): number;
  /** the world height of the tallest possible peak with the current height settings */
  maxHeight(): number;
  /** restore the camera that was in use when flight started */
  restoreView(): void;
  /** called once when flight has ended (listeners removed, GL resources freed) */
  ended(): void;
}

/** What main.ts calls each frame while flying. */
export interface FlightHooks {
  /** advance the simulation and place the camera; called at the start of render() */
  step(nowMs: number): void;
  /** draw the aircraft and effects after the tiles (vp: the frame's view-projection) */
  draw(vp: Float32Array): void;
  /** leave flight mode (Esc does this too) */
  stop(): void;
}
