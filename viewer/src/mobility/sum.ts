import type { MobilityFrame } from "../format/mobilityBlock.ts";

export interface Slabs {
  tof: Uint32Array;
  intensity: Float64Array;
  /** Length nSlabs + 1: slab g holds points slabOffset[g] .. slabOffset[g + 1]. */
  slabOffset: Uint32Array;
  /** First mobility scan index of each slab. */
  scan0: Uint32Array;
  /** Last mobility scan index (inclusive) of each slab. */
  scan1: Uint32Array;
}

/**
 * Groups scans into contiguous slabs of up to `group` scans across all `frames`,
 * sorting points by TOF within each slab and summing intensities of equal TOFs
 * (PLAN_MOBILITY 3.1).
 */
export function sumSlabs(frames: MobilityFrame[], nScans: number, group: number): Slabs {
  if (nScans < 0 || !Number.isInteger(nScans)) {
    throw new Error(`sumSlabs: invalid nScans ${nScans}`);
  }
  if (group < 1 || !Number.isInteger(group)) {
    throw new Error(`sumSlabs: invalid group ${group}`);
  }
  for (let fi = 0; fi < frames.length; fi++) {
    if (frames[fi].offsets.length < nScans + 1) {
      throw new Error(
        `sumSlabs: frame ${fi} has ${frames[fi].offsets.length - 1} scans, expected ${nScans}`,
      );
    }
  }
  const nSlabs = nScans === 0 ? 0 : Math.ceil(nScans / group);
  const slabOffset = new Uint32Array(nSlabs + 1);
  const scan0 = new Uint32Array(nSlabs);
  const scan1 = new Uint32Array(nSlabs);
  if (nSlabs === 0) {
    return {
      tof: new Uint32Array(0),
      intensity: new Float64Array(0),
      slabOffset,
      scan0,
      scan1,
    };
  }

  let maxPoints = 0;
  for (let fi = 0; fi < frames.length; fi++) {
    maxPoints += frames[fi].offsets[nScans];
  }
  const outTof = new Uint32Array(maxPoints);
  const outInt = new Float64Array(maxPoints);
  let outLen = 0;

  const maxRuns = Math.max(1, frames.length * Math.min(group, nScans));
  const runFrame = new Int32Array(maxRuns);
  const runPos = new Uint32Array(maxRuns);
  const runEnd = new Uint32Array(maxRuns);
  const heap = new Int32Array(maxRuns);

  const tofAt = (r: number): number => frames[runFrame[r]].tof[runPos[r]];

  const siftUp = (idx: number): void => {
    const r = heap[idx];
    const t = tofAt(r);
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pr = heap[parent];
      if (tofAt(pr) <= t) break;
      heap[i] = pr;
      i = parent;
    }
    heap[i] = r;
  };

  const siftDown = (idx: number, size: number): void => {
    const r = heap[idx];
    const t = tofAt(r);
    let i = idx;
    const half = size >> 1;
    while (i < half) {
      let child = (i << 1) + 1;
      let cr = heap[child];
      let ct = tofAt(cr);
      const right = child + 1;
      if (right < size) {
        const rr = heap[right];
        const rt = tofAt(rr);
        if (rt < ct) {
          child = right;
          cr = rr;
          ct = rt;
        }
      }
      if (t <= ct) break;
      heap[i] = cr;
      i = child;
    }
    heap[i] = r;
  };

  for (let g = 0; g < nSlabs; g++) {
    const s0 = g * group;
    const s1 = Math.min((g + 1) * group, nScans) - 1;
    scan0[g] = s0;
    scan1[g] = s1;
    slabOffset[g] = outLen;

    let nRuns = 0;
    let heapSize = 0;
    for (let fi = 0; fi < frames.length; fi++) {
      const f = frames[fi];
      for (let s = s0; s <= s1; s++) {
        const p0 = f.offsets[s];
        const p1 = f.offsets[s + 1];
        if (p0 < p1) {
          const r = nRuns++;
          runFrame[r] = fi;
          runPos[r] = p0;
          runEnd[r] = p1;
          heap[heapSize] = r;
          siftUp(heapSize);
          heapSize++;
        }
      }
    }

    if (heapSize === 1) {
      const r = heap[0];
      const f = frames[runFrame[r]];
      let p = runPos[r];
      const end = runEnd[r];
      while (p < end) {
        const t = f.tof[p];
        let sum = f.intensity[p];
        p++;
        while (p < end && f.tof[p] === t) {
          sum += f.intensity[p];
          p++;
        }
        outTof[outLen] = t;
        outInt[outLen] = sum;
        outLen++;
      }
      continue;
    }

    while (heapSize > 0) {
      const r0 = heap[0];
      const t = tofAt(r0);
      let sum = 0;
      do {
        const r = heap[0];
        const f = frames[runFrame[r]];
        const pos = runPos[r];
        sum += f.intensity[pos];
        const next = pos + 1;
        if (next < runEnd[r]) {
          runPos[r] = next;
          siftDown(0, heapSize);
        } else {
          heapSize--;
          if (heapSize > 0) {
            heap[0] = heap[heapSize];
            siftDown(0, heapSize);
          }
        }
      } while (heapSize > 0 && tofAt(heap[0]) === t);

      outTof[outLen] = t;
      outInt[outLen] = sum;
      outLen++;
    }
  }
  slabOffset[nSlabs] = outLen;

  return {
    tof: outTof.slice(0, outLen),
    intensity: outInt.slice(0, outLen),
    slabOffset,
    scan0,
    scan1,
  };
}

/**
 * "m/z binning": sums the points of each slab into bins of `bins` TOF indices,
 * drawn at the bin's centre TOF. Points are sorted by TOF within a slab, so
 * equal bins are neighbours. `bins` = 1 returns the slabs unchanged.
 */
export function binSlabsTof(slabs: Slabs, bins: number): Slabs {
  if (bins < 1 || !Number.isInteger(bins)) {
    throw new Error(`binSlabsTof: invalid bins ${bins}`);
  }
  if (bins === 1) return slabs;
  const nSlabs = slabs.scan0.length;
  const tof = new Uint32Array(slabs.tof.length);
  const intensity = new Float64Array(slabs.tof.length);
  const slabOffset = new Uint32Array(nSlabs + 1);
  const half = Math.floor(bins / 2);
  let out = 0;
  for (let g = 0; g < nSlabs; g++) {
    slabOffset[g] = out;
    const p1 = slabs.slabOffset[g + 1];
    let p = slabs.slabOffset[g];
    while (p < p1) {
      const bin = Math.floor(slabs.tof[p] / bins);
      let sum = 0;
      while (p < p1 && Math.floor(slabs.tof[p] / bins) === bin) {
        sum += slabs.intensity[p];
        p++;
      }
      tof[out] = bin * bins + half;
      intensity[out] = sum;
      out++;
    }
  }
  slabOffset[nSlabs] = out;
  return {
    tof: tof.slice(0, out),
    intensity: intensity.slice(0, out),
    slabOffset,
    scan0: slabs.scan0,
    scan1: slabs.scan1,
  };
}

/** Largest value in a slab set (0 when empty). */
export function maxIntensity(slabs: Slabs): number {
  let m = 0;
  for (let p = 0; p < slabs.intensity.length; p++) if (slabs.intensity[p] > m) m = slabs.intensity[p];
  return m;
}

/**
 * Magnify lens heights: scales the slabs in place so their tallest point equals
 * `targetMax` (the tallest point of the frame's summed spectrum), so slab peaks sit on
 * the same height scale as the landscape's summed peaks. Empty slabs are left alone.
 */
export function scaleSlabsTo(slabs: Slabs, targetMax: number): void {
  const m = maxIntensity(slabs);
  if (m <= 0 || targetMax <= 0) return;
  const k = targetMax / m;
  for (let p = 0; p < slabs.intensity.length; p++) slabs.intensity[p] *= k;
}
