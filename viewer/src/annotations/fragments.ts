/**
 * Fragment ions (PLAN_FRAGMENTS 3.3) and the ion/peak tolerance (3.4): pure, no DOM.
 *
 * 3.3: for cleavage i = 1..n-1 of a peptide with n residues,
 *   b_i = (residues 1..i     + deltas at positions 0..i     + z x proton) / z
 *   a_i = b_i - CO / z
 *   y_i = (residues n-i+1..n + deltas at positions n-i+1..n+1 + water + z x proton) / z
 * each at charges z = 1..max(1, charge-1), at most 3.
 *
 * A modification delta belongs to the bond position it sits on (0 = N-terminus,
 * n + 1 = C-terminus), so a b ion carries every delta up to its cleavage and a y
 * ion every delta at or after its first residue.
 */
import { CO, PROTON, RESIDUE_MASS, WATER, massExplainsPrecursor } from "./masses.ts";
import type { Annotation } from "./parse.ts";
import type { PaneSpectrum } from "../ui/spectrumPane.ts";

/** a/b/y as 3.3 defines them; "other" (R7) is a stored ion type the file names */
export type IonType = "a" | "b" | "y" | "other";

export interface Ion {
  type: IonType;
  /** ion number as 3.3 numbers them: a b/a ion with this number carries residues
   * 1..pos; a y ion with this number carries residues n-pos+1..n */
  pos: number;
  charge: number;
  mz: number;
  /** (R7) display name of an "other" ion type, the file's IonType name without its
   * "frag: " prefix; absent for a/b/y */
  name?: string;
  /** "#rrggbb" set by an embedding host (its `ions` message): the matched peak, and
   * the label text unless labelColor is set. Absent = ION_COLORS of the type. */
  color?: string;
  labelColor?: string;
}

/** m/z tolerance (3.4): ppm of the ion m/z, or a flat Da window */
export interface FragTolerance {
  unit: "ppm" | "da";
  value: number;
}

/** 3.4: what applies when the identification file gives nothing and the user chose nothing */
export const DEFAULT_TOLERANCE: FragTolerance = { unit: "ppm", value: 20 };

/** the user's setting wins over the file's value, the file's over the default (3.4) */
export function resolveTolerance(user: FragTolerance | null | undefined, file: FragTolerance | null | undefined): FragTolerance {
  return user ?? file ?? DEFAULT_TOLERANCE;
}

/** the +/- m/z half-window one ion gets under a tolerance */
export function toleranceWindow(tol: FragTolerance, mz: number): number {
  return tol.unit === "ppm" ? (tol.value * 1e-6 * mz) : tol.value;
}

/** all a/b/y ions of a complete annotation row (3.3). null when the row has no ion data. */
export function fragmentIons(seq: string, modDeltas: [number, number][], charge: number, includeA = true): Ion[] {
  const n = seq.length;
  if (n < 2) return [];
  // mass of residues 1..i (prefix[0] = 0)
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const m = RESIDUE_MASS[seq[i]];
    if (m === undefined) throw new Error(`fragmentIons: "${seq[i]}" is not one of the 20 standard residues`);
    prefix[i + 1] = prefix[i] + m;
  }
  // deltas by position (0..n+1); the contract (3.1) is that positions are valid
  const dsum = new Float64Array(n + 2);
  for (const [p, d] of modDeltas) {
    if (!(p >= 0 && p <= n + 1)) throw new Error(`fragmentIons: delta position ${p} is outside 0..${n + 1}`);
    dsum[p] += d;
  }
  const dPre = new Float64Array(n + 2); // deltas at positions 0..i
  for (let i = 0; i <= n; i++) dPre[i + 1] = dPre[i] + dsum[i]; // dPre[k] = sum of positions 0..k-1
  const totalRes = prefix[n];
  const totalD = dPre[n + 1] + dsum[n + 1]; // hmm: dPre covers 0..n; add C-terminal
  const out: Ion[] = [];
  const maxZ = Math.min(3, Math.max(1, charge - 1));
  for (let i = 1; i <= n - 1; i++) {
    const bMass = prefix[i] + dPre[i + 1]; // residues 1..i + deltas at positions 0..i
    const yMass = totalRes - prefix[i] + (totalD - dPre[i + 1]); // residues i+1..n + deltas at positions i+1..n+1
    for (let z = 1; z <= maxZ; z++) {
      const b = (bMass + z * PROTON) / z;
      out.push({ type: "b", pos: i, charge: z, mz: b });
      if (includeA) out.push({ type: "a", pos: i, charge: z, mz: b - CO / z });
      // 3.3 numbers a y ion by the residues it carries (y_i = residues n-i+1..n),
      // so the fragment after cleavage i is number n - i
      out.push({ type: "y", pos: n - i, charge: z, mz: (yMass + WATER + z * PROTON) / z });
    }
  }
  return out;
}

/** y ion first when two ions sit equally close to a peak (3.3 tie rule); "other" last */
const TIE_RANK: Record<IonType, number> = { y: 0, b: 1, a: 2, other: 3 };

/** (R7) ion type codes in the packed stored-ion info bytes */
export const ION_TYPE_CODE: Record<IonType, number> = { a: 0, b: 1, y: 2, other: 3 };
const CODE_ION_TYPE: IonType[] = ["a", "b", "y", "other"];

/**
 * (R7, 3.8) ions stored by the identification file, packed as the plan states: one
 * `Float32Array` of m/z and one `Uint8Array` of (type, charge, position, name index)
 * four bytes per ion, with an offset and length on each identification. The name index
 * points into `names` (index 0 = none); only "other" types carry a name.
 */
export interface FragIonStore {
  mz: Float32Array;
  info: Uint8Array;
  names: string[];
}

/** ions [start, start+count) of a stored-ion file (R7); a ions only when includeA */
export function ionsFromStore(store: FragIonStore, start: number, count: number, includeA: boolean): Ion[] {
  const out: Ion[] = [];
  for (let i = 0; i < count; i++) {
    const k = start + i;
    const type = CODE_ION_TYPE[store.info[k * 4]] ?? "other";
    if (type === "a" && !includeA) continue;
    const nameIdx = store.info[k * 4 + 3];
    out.push({
      mz: store.mz[k],
      type,
      pos: store.info[k * 4 + 2],
      charge: store.info[k * 4 + 1],
      ...(nameIdx > 0 && nameIdx < store.names.length ? { name: store.names[nameIdx] } : {}),
    });
  }
  return out;
}

export interface IonMatch {
  ion: Ion;
  /** index of the matched peak in the spectrum */
  peak: number;
  /** |ion.mz - peak mz| */
  delta: number;
}

/**
 * Match ions against a pane spectrum (3.3): each ion takes the most intense peak
 * within its tolerance window; a peak several ions reached is kept only by the
 * closest one (ties: y before b before a). Other ions are simply unmatched.
 */
export function matchIons(ions: Ion[], spec: PaneSpectrum, tol: FragTolerance): IonMatch[] {
  const n = spec.mz.length;
  if (n === 0) return [];
  // peaks by m/z for a binary search (stored peaks are ascending, merged ones need not be)
  let order: number[] | null = null;
  for (let i = 1; i < n; i++) {
    if (spec.mz[i] < spec.mz[i - 1]) {
      order = Array.from({ length: n }, (_, k) => k).sort((x, y) => spec.mz[x] - spec.mz[y]);
      break;
    }
  }
  const mzOf = (k: number): number => spec.mz[order === null ? k : order[k]];

  const matches = new Map<number, IonMatch>(); // peak index -> best current claim
  for (const ion of ions) {
    const half = toleranceWindow(tol, ion.mz);
    const lo = ion.mz - half;
    const hi = ion.mz + half;
    // binary search the first sorted peak >= lo, walk while <= hi
    let a = 0;
    let bnd = n;
    while (a < bnd) {
      const mid = (a + bnd) >> 1;
      if (mzOf(mid) < lo) a = mid + 1;
      else bnd = mid;
    }
    let best = -1;
    let bestIntensity = -1;
    let bestDelta = 0;
    for (let k = a; k < n; k++) {
      const mz = mzOf(k);
      if (mz > hi) break;
      const peak = order === null ? k : order[k];
      const inten = spec.intensity[peak];
      const delta = Math.abs(mz - ion.mz);
      if (inten > bestIntensity || (inten === bestIntensity && delta < bestDelta)) {
        best = peak;
        bestIntensity = inten;
        bestDelta = delta;
      }
    }
    if (best < 0) continue;
    const held = matches.get(best);
    const cand: IonMatch = { ion, peak: best, delta: bestDelta };
    if (held === undefined || cand.delta < held.delta || (cand.delta === held.delta && TIE_RANK[cand.ion.type] < TIE_RANK[held.ion.type])) {
      matches.set(best, cand);
    }
  }
  return [...matches.values()];
}

/** share of the spectrum's total intensity carried by the matched peaks (3.11's measure) */
export function matchedIntensityShare(matches: IonMatch[], spec: PaneSpectrum): number {
  let total = 0;
  for (let i = 0; i < spec.intensity.length; i++) total += spec.intensity[i];
  if (total <= 0) return 0;
  let hit = 0;
  for (const m of matches) hit += spec.intensity[m.peak];
  return hit / total;
}

/**
 * The ions to draw for one annotation (3.1, 3.3, 3.5, and 3.8's one source per
 * spectrum). `source` tells which was used: the host's ions (embed `ions` message)
 * when it sent any, else the identification's stored ions when it has any, else the
 * calculated ones. Host ions are drawn as sent: no a-ion filter and no 3.5 mass check
 * (the host made them). `{ why }` = no ions:
 * "no-data" (3.1 incomplete row), "bad-mass" (3.5: sequence and modifications do not
 * explain the stated precursor) or "short" (fewer than two residues).
 * Rows with `mzCalculated` skip the 3.5 check (the m/z came from the sequence itself);
 * a row with stored ions but no sequence cannot be checked, and is drawn as stored.
 */
export type IonSource = "host" | "file" | "calculated";

export function ionsForAnnotation(a: Annotation, includeA: boolean, store?: FragIonStore | null): { ions: Ion[]; source: IonSource } | { why: "no-data" | "bad-mass" | "short" } {
  if (a.hostIons !== undefined) return { ions: a.hostIons, source: "host" };
  if (store !== null && store !== undefined && a.ionStart !== undefined && a.ionCount !== undefined && a.ionCount > 0) {
    if (a.seq !== undefined && a.charge !== undefined && a.modDeltas !== undefined && !a.mzCalculated && !massExplainsPrecursor(a.seq, a.modDeltas, a.charge, a.mz)) {
      return { why: "bad-mass" }; // 3.5 applies to a stored source too
    }
    return { ions: ionsFromStore(store, a.ionStart, a.ionCount, includeA), source: "file" };
  }
  if (a.seq === undefined || a.charge === undefined || a.modDeltas === undefined) return { why: "no-data" };
  if (!a.mzCalculated && !massExplainsPrecursor(a.seq, a.modDeltas, a.charge, a.mz)) return { why: "bad-mass" };
  if (a.seq.length < 2) return { why: "short" };
  return { ions: fragmentIons(a.seq, a.modDeltas, a.charge, includeA), source: "calculated" };
}
