/**
 * Returns the `n` SCAN row indices that have mobility records in `recordOfScan`
 * nearest `targetRt`, centred around the closest row and clipped to the ends of
 * the run, in ascending order (PLAN_MOBILITY 3.1).
 */
export function framesFor(
  scanRt: Float64Array,
  recordOfScan: ReadonlyMap<number, number>,
  targetRt: number,
  n: number,
): number[] {
  if (n <= 0 || scanRt.length === 0 || recordOfScan.size === 0) return [];

  // Fast path when every SCAN row 0..scanRt.length-1 has a mobility record (.d and synthetic builds)
  if (recordOfScan.size === scanRt.length) {
    const m = scanRt.length;
    let lo = 0;
    let hi = m;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (scanRt[mid] < targetRt) lo = mid + 1;
      else hi = mid;
    }
    let centre = lo < m ? lo : m - 1;
    if (lo > 0) {
      const dPrev = Math.abs(scanRt[lo - 1] - targetRt);
      const dCur = lo < m ? Math.abs(scanRt[lo] - targetRt) : Infinity;
      if (dPrev <= dCur) centre = lo - 1;
    }
    if (!recordOfScan.has(centre)) {
      // Fallback below if keys are non-standard
    } else {
      const k = Math.min(n, m);
      let start = centre - Math.floor((k - 1) / 2);
      if (start < 0) start = 0;
      if (start + k > m) start = m - k;
      const out: number[] = new Array<number>(k);
      let allPresent = true;
      for (let i = 0; i < k; i++) {
        const s = start + i;
        if (!recordOfScan.has(s)) {
          allPresent = false;
          break;
        }
        out[i] = s;
      }
      if (allPresent) return out;
    }
  }

  const avail: number[] = [];
  for (let s = 0; s < scanRt.length; s++) {
    if (recordOfScan.has(s)) avail.push(s);
  }
  const m = avail.length;
  if (m === 0) return [];

  let lo = 0;
  let hi = m;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (scanRt[avail[mid]] < targetRt) lo = mid + 1;
    else hi = mid;
  }
  let centre = lo < m ? lo : m - 1;
  if (lo > 0) {
    const dPrev = Math.abs(scanRt[avail[lo - 1]] - targetRt);
    const dCur = lo < m ? Math.abs(scanRt[avail[lo]] - targetRt) : Infinity;
    if (dPrev <= dCur) centre = lo - 1;
  }

  const k = Math.min(n, m);
  let start = centre - Math.floor((k - 1) / 2);
  if (start < 0) start = 0;
  if (start + k > m) start = m - k;
  return avail.slice(start, start + k);
}
