// Host 3D overlay (user request 2026-12-05, DECISIONS.md): small chunks of 3D data
// from the host (e.g. ion mobility traces), drawn as received - never through the
// tile/LOD pipeline - on a 2D canvas above the WebGL canvas, through the same
// projector the annotation overlay uses. The parsing here is pure (Vitest drives it);
// the drawing takes the canvas and the projector per call, following the getter
// pattern of annotations/draw.ts - this module must not import main.ts.

export interface OverlayLine {
  /** [mz, rt, height] in data units; height is the surface's world y (0 = ground) */
  points: [number, number, number][];
  color: string; // "#rrggbb"
  width: number; // CSS pixels
}

export const MAX_LINES = 1000;
export const MAX_POINTS = 50_000;
export const DEFAULT_COLOR = "#e8590c";
export const DEFAULT_WIDTH = 2;

/** the `overlay3d` message's lines, validated with named-field errors (3.5 style).
 * Returns the parsed lines, or the error string naming the bad field. */
export function parseOverlayLines(v: unknown): { lines: OverlayLine[] } | { error: string } {
  if (!Array.isArray(v)) return { error: "overlay3d.lines must be an array of {points, color?, width?}" };
  if (v.length > MAX_LINES) return { error: `overlay3d.lines has ${v.length} lines (max ${MAX_LINES})` };
  const lines: OverlayLine[] = [];
  let points = 0;
  for (let i = 0; i < v.length; i++) {
    const l = v[i] as Record<string, unknown> | null;
    if (l === null || typeof l !== "object") return { error: `overlay3d.lines[${i}] must be an object` };
    const pts = l.points;
    if (!Array.isArray(pts) || pts.length === 0)
      return { error: `overlay3d.lines[${i}].points must be a non-empty array of [mz, rt, height]` };
    const out: [number, number, number][] = [];
    for (let j = 0; j < pts.length; j++) {
      const p = pts[j] as unknown;
      if (!Array.isArray(p) || p.length !== 3 || p.some((c) => typeof c !== "number" || !Number.isFinite(c)))
        return { error: `overlay3d.lines[${i}].points[${j}] must be [mz, rt, height] finite numbers` };
      out.push([p[0] as number, p[1] as number, p[2] as number]);
    }
    points += out.length;
    if (points > MAX_POINTS) return { error: `overlay3d has ${points} points in total (max ${MAX_POINTS})` };
    let color = DEFAULT_COLOR;
    if (l.color !== undefined) {
      if (typeof l.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(l.color))
        return { error: `overlay3d.lines[${i}].color must be "#rrggbb"` };
      color = l.color;
    }
    let width = DEFAULT_WIDTH;
    if (l.width !== undefined) {
      if (typeof l.width !== "number" || !Number.isFinite(l.width) || l.width <= 0)
        return { error: `overlay3d.lines[${i}].width must be a positive number` };
      width = l.width;
    }
    lines.push({ points: out, color, width });
  }
  return { lines };
}

// ---------------------------------------------------------------- drawing

let current: OverlayLine[] | null = null;

/** set (or clear, with null or an empty array) the overlay the next render draws */
export function setOverlay(lines: OverlayLine[] | null): void {
  current = lines !== null && lines.length > 0 ? lines : null;
}

/** draw the current overlay on its canvas through the given projector (CSS pixels);
 * a null projector (no file open) clears the canvas */
export function drawOverlay3d(
  canvas: HTMLCanvasElement | null,
  project: ((mz: number, rt: number, y: number) => [number, number] | null) | null,
): void {
  if (!canvas) return;
  const cw = canvas.clientWidth || 1;
  const ch = canvas.clientHeight || 1;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(cw * dpr);
  const h = Math.round(ch * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  if (current === null || project === null) return;
  for (const line of current) {
    if (line.points.length === 1) {
      // a single point: a dot of the line's width
      const p = project(line.points[0][0], line.points[0][1], line.points[0][2]);
      if (p === null) continue; // behind the camera
      ctx.fillStyle = line.color;
      ctx.beginPath();
      ctx.arc(p[0], p[1], Math.max(1, line.width), 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.strokeStyle = line.color;
    ctx.lineWidth = line.width;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    let open = false;
    for (const [mz, rt, y] of line.points) {
      const p = project(mz, rt, y);
      if (p === null) {
        open = false; // behind the camera: break the polyline
        continue;
      }
      if (open) ctx.lineTo(p[0], p[1]);
      else {
        ctx.moveTo(p[0], p[1]);
        open = true;
      }
    }
    ctx.stroke();
  }
}
