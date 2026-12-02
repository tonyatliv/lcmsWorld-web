// Shared e2e helper (not a spec): zoom in on one MS2 spectrum until its marker is distinct,
// so that a click there selects it. A click selects a spectrum only when its marker is close
// to the cursor and no other marker is within DISTINCT_PX of it (clickableSpectrum,
// src/ms2/select.ts; user, 2026-11-27), so the tests can no longer click at the opening zoom.
import type { Page } from "@playwright/test";

/**
 * Centre the view on spectrum `row` and zoom in until no other spectrum's marker (DIA: the
 * same window's other cycles) is within `sepPx` of it; then wait for a drawn frame.
 * Returns the marker's position in canvas pixels (add the canvas box's x and y to click).
 */
export async function zoomToSpectrum(page: Page, row: number, sepPx = 10): Promise<[number, number]> {
  const pt = await page.evaluate(
    ([row, sepPx]) => {
      const ix = window.lcmsMs2Index()!;
      const dia = ix.window[row] !== 0xffff;
      const markMz = (i: number): number => {
        const pm = ix.precursorMz[i];
        return Number.isNaN(pm) ? (ix.isoLo[i] + ix.isoHi[i]) / 2 : pm;
      };
      const mz = dia ? (ix.isoLo[row] + ix.isoHi[row]) / 2 : markMz(row);
      const rt = ix.rt[row];
      const s = window.lcmsState;
      s.target = { mz, rt };
      for (const d of [0.3, 0.15, 0.08, 0.04, 0.02, 0.01, 0.005, 0.0025, 0.00125]) {
        s.camera.distance = d;
        s.camera.distanceTarget = d;
        const p = window.lcmsProject(mz, rt, 0)!;
        let nearest = Infinity;
        for (let j = Math.max(0, row - 400); j < Math.min(ix.count, row + 400); j++) {
          if (j === row) continue;
          if (dia && (ix.isoLo[j] !== ix.isoLo[row] || ix.isoHi[j] !== ix.isoHi[row])) continue;
          const q = window.lcmsProject(dia ? mz : markMz(j), ix.rt[j], 0);
          if (q) nearest = Math.min(nearest, Math.hypot(q[0] - p[0], q[1] - p[1]));
        }
        if (nearest >= sepPx) break;
      }
      const gain = window.lcmsUi.gain;
      window.lcmsUi.gain = gain; // a set repaints: the click handler uses the drawn frame's view
      return window.lcmsProject(mz, rt, 0)!;
    },
    [row, sepPx] as const,
  );
  await page.evaluate(() => new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res()))));
  return pt;
}

/** The camera target and distance, to put back after zoomToSpectrum. */
export async function saveView(page: Page): Promise<{ mz: number; rt: number; d: number }> {
  return page.evaluate(() => {
    const s = window.lcmsState;
    return { mz: s.target.mz, rt: s.target.rt, d: s.camera.distance };
  });
}

/** Put a saved view back and wait for a drawn frame. */
export async function restoreView(page: Page, v: { mz: number; rt: number; d: number }): Promise<void> {
  await page.evaluate((v) => {
    const s = window.lcmsState;
    s.target = { mz: v.mz, rt: v.rt };
    s.camera.distance = v.d;
    s.camera.distanceTarget = v.d;
    const gain = window.lcmsUi.gain;
    window.lcmsUi.gain = gain; // a set repaints
  }, v);
  await page.evaluate(() => new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res()))));
}
