/**
 * Monoisotopic masses (PLAN_FRAGMENTS 3.2). Pure, table-driven: the values come from
 * the plan and a unit test checks every one of them against it.
 */

/** the 20 standard residues; anything else in a sequence means "no ions" (3.1) */
export const RESIDUE_MASS: Record<string, number> = {
  G: 57.021464,
  A: 71.037114,
  S: 87.032028,
  P: 97.052764,
  V: 99.068414,
  T: 101.047679,
  C: 103.009185,
  L: 113.084064,
  I: 113.084064,
  N: 114.042927,
  D: 115.026943,
  Q: 128.058578,
  K: 128.094963,
  E: 129.042593,
  M: 131.040485,
  H: 137.058912,
  F: 147.068414,
  R: 156.101111,
  Y: 163.06332,
  W: 186.079313,
};

export const WATER = 18.010565;
export const PROTON = 1.007276;
export const CO = 27.994915; // a_i = b_i - CO / z (3.3)
export const NEUTRON = 1.003355; // isotope offsets (3.5)

/** UNIMOD accessions found in mzTab and DIA-NN reports (3.2). Key = UNIMOD accession number. */
export const UNIMOD_MASS: Record<number, { name: string; mass: number }> = {
  1: { name: "Acetyl", mass: 42.010565 },
  4: { name: "Carbamidomethyl", mass: 57.021464 },
  5: { name: "Carbamyl", mass: 43.005814 },
  7: { name: "Deamidated", mass: 0.984016 },
  21: { name: "Phospho", mass: 79.966331 },
  27: { name: "Glu->pyro-Glu", mass: -18.010565 },
  28: { name: "Gln->pyro-Glu", mass: -17.026549 },
  34: { name: "Methyl", mass: 14.01565 },
  35: { name: "Oxidation", mass: 15.994915 },
  36: { name: "Dimethyl", mass: 28.0313 },
  121: { name: "GG", mass: 114.042927 },
  188: { name: "Label:13C(6)", mass: 6.020129 },
  214: { name: "iTRAQ4plex", mass: 144.102063 },
  259: { name: "Label:13C(6)15N(2)", mass: 8.014199 },
  267: { name: "Label:13C(6)15N(4)", mass: 10.008269 },
  481: { name: "Label:2H(4)", mass: 4.025107 },
  737: { name: "TMT6plex", mass: 229.162932 },
  2016: { name: "TMTpro", mass: 304.207146 },
};

/** mass of "UNIMOD:35" / "unimod:35" (mzTab and DIA-NN name form), null when outside the table */
export function unimodMass(name: string): number | null {
  const m = /^unimod:(\d+)$/i.exec(name.trim());
  if (!m) return null;
  return UNIMOD_MASS[Number(m[1])]?.mass ?? null;
}

/** (sum of residues + sum of deltas + water + charge x proton) / charge (3.2).
 * The caller has already excluded residues outside the 20 (3.1); anything else is a bug. */
export function precursorMz(seq: string, modDeltas: [number, number][], charge: number): number {
  let sum = WATER;
  for (const ch of seq) {
    const m = RESIDUE_MASS[ch];
    if (m === undefined) throw new Error(`precursorMz: "${ch}" is not one of the 20 standard residues`);
    sum += m;
  }
  for (const [, d] of modDeltas) sum += d;
  return (sum + charge * PROTON) / charge;
}

/**
 * Mass check (3.5): do the sequence and modifications explain the stated precursor m/z?
 * Tolerance 0.03 m/z after allowing isotope offsets of 0 to 3 neutrons (0.02 was raised
 * to 0.03 by the user on 2026-12-01; see DECISIONS.md). The caller has already excluded
 * non-standard residues and unknown modification masses (3.1).
 */
export function massExplainsPrecursor(seq: string, modDeltas: [number, number][], charge: number, statedMz: number): boolean {
  if (!Number.isFinite(statedMz) || charge < 1) return false;
  const calc = precursorMz(seq, modDeltas, charge);
  for (let k = 0; k <= 3; k++) {
    if (Math.abs(calc + (NEUTRON * k) / charge - statedMz) <= 0.03) return true;
  }
  return false;
}
