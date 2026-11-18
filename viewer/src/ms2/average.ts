// MS2 view 1.6: averaging of selected spectra. Pure, unit-tested.

export interface SimpleSpectrum {
  mz: ArrayLike<number>;
  intensity: ArrayLike<number>;
}

/**
 * Scale each spectrum so its highest peak is 1, sum peaks into bins of
 * `binMz` (bin centre = intensity-weighted mean), divide by the spectrum
 * count, normalise to a highest peak of 1, sort by m/z.
 */
export function averageSpectra(
  spectra: SimpleSpectrum[],
  binMz = 0.01,
): { mz: Float64Array; intensity: Float32Array } {
  if (spectra.length === 0) return { mz: new Float64Array(0), intensity: new Float32Array(0) };
  const sum = new Map<number, { w: number; inten: number }>();
  for (const sp of spectra) {
    let max = 0;
    for (let i = 0; i < sp.intensity.length; i++) max = Math.max(max, sp.intensity[i]);
    const scale = max > 0 ? 1 / max : 0;
    for (let i = 0; i < sp.mz.length; i++) {
      const mz = sp.mz[i];
      const v = sp.intensity[i] * scale;
      if (v <= 0) continue;
      const b = Math.round(mz / binMz);
      const e = sum.get(b) ?? { w: 0, inten: 0 };
      e.w += mz * v;
      e.inten += v;
      sum.set(b, e);
    }
  }
  const n = spectra.length;
  const bins = [...sum.entries()].sort((x, y) => x[0] - y[0]);
  const mz = new Float64Array(bins.length);
  const inten = new Float32Array(bins.length);
  let max = 0;
  for (let i = 0; i < bins.length; i++) {
    const e = bins[i][1];
    mz[i] = e.w / e.inten;
    inten[i] = e.inten / n;
    max = Math.max(max, inten[i]);
  }
  if (max > 0) for (let i = 0; i < inten.length; i++) inten[i] /= max;
  return { mz, intensity: inten };
}
