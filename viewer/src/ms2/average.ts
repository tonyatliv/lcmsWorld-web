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

/**
 * The m/z range of all the given spectra (null: no peaks). The overlay shows at most 8 of a
 * selection and the merged view all of them, so both use the whole selection's range and
 * switching between them does not shift the peaks (user, 2026-11-25).
 */
export function commonMzRange(spectra: SimpleSpectrum[]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const sp of spectra) {
    for (let i = 0; i < sp.mz.length; i++) {
      lo = Math.min(lo, sp.mz[i]);
      hi = Math.max(hi, sp.mz[i]);
    }
  }
  return hi >= lo ? [lo, hi] : null;
}

/**
 * Merge spectra (user, 2026-11-18): sum the raw intensities (so the spectra
 * near the elution apex weigh most) into bins MERGE_BIN_PPM wide on a log m/z
 * scale; each bin's m/z is the intensity-weighted mean of its peaks. `fraction`
 * is the share of the merged spectra that have a peak in the bin, so peaks seen
 * in only one or two spectra can be drawn fainter. Sorted by m/z.
 */
export const MERGE_BIN_PPM = 10;

export function mergeSpectra(
  spectra: SimpleSpectrum[],
  binPpm = MERGE_BIN_PPM,
): { mz: Float64Array; intensity: Float32Array; fraction: Float32Array } {
  const empty = { mz: new Float64Array(0), intensity: new Float32Array(0), fraction: new Float32Array(0) };
  if (spectra.length === 0) return empty;
  // all peaks, sorted by m/z; a peak joins the current group while it is within
  // binPpm of the group's intensity-weighted mean (no fixed bin edges to split on)
  const mzs: number[] = [];
  const vs: number[] = [];
  const src: number[] = [];
  spectra.forEach((sp, s) => {
    for (let i = 0; i < sp.mz.length; i++) {
      const v = sp.intensity[i];
      if (v > 0 && sp.mz[i] > 0) {
        mzs.push(sp.mz[i]);
        vs.push(v);
        src.push(s);
      }
    }
  });
  const order = mzs.map((_, i) => i).sort((a, b) => mzs[a] - mzs[b]);
  const oMz: number[] = [];
  const oInt: number[] = [];
  const oFrac: number[] = [];
  let w = 0;
  let sum = 0;
  let seen = new Set<number>();
  const flush = (): void => {
    if (sum <= 0) return;
    oMz.push(w / sum);
    oInt.push(sum);
    oFrac.push(seen.size / spectra.length);
  };
  for (const k of order) {
    const mean = sum > 0 ? w / sum : 0;
    if (sum > 0 && ((mzs[k] - mean) / mean) * 1e6 > binPpm) {
      flush();
      w = 0;
      sum = 0;
      seen = new Set<number>();
    }
    w += mzs[k] * vs[k];
    sum += vs[k];
    seen.add(src[k]);
  }
  flush();
  return { mz: Float64Array.from(oMz), intensity: Float32Array.from(oInt), fraction: Float32Array.from(oFrac) };
}
