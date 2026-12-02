// R1 (PLAN_FRAGMENTS 3.2/3.5): every table value is checked against the plan's list,
// verbatim; the mass check follows 3.5.
import { describe, expect, it } from "vitest";
import { CO, NEUTRON, PROTON, RESIDUE_MASS, UNIMOD_MASS, WATER, massExplainsPrecursor, precursorMz, unimodMass } from "../src/annotations/masses.ts";

describe("mass tables (PLAN_FRAGMENTS 3.2)", () => {
  it("residue masses match the plan exactly", () => {
    const plan: [string, number][] = [
      ["G", 57.021464],
      ["A", 71.037114],
      ["S", 87.032028],
      ["P", 97.052764],
      ["V", 99.068414],
      ["T", 101.047679],
      ["C", 103.009185],
      ["L", 113.084064],
      ["I", 113.084064],
      ["N", 114.042927],
      ["D", 115.026943],
      ["Q", 128.058578],
      ["K", 128.094963],
      ["E", 129.042593],
      ["M", 131.040485],
      ["H", 137.058912],
      ["F", 147.068414],
      ["R", 156.101111],
      ["Y", 163.06332],
      ["W", 186.079313],
    ];
    expect(Object.keys(RESIDUE_MASS).sort()).toEqual(plan.map((p) => p[0]).sort());
    for (const [ch, m] of plan) expect(RESIDUE_MASS[ch]).toBe(m);
  });

  it("water, proton, CO and the neutron offset match the plan", () => {
    expect(WATER).toBe(18.010565);
    expect(PROTON).toBe(1.007276);
    expect(CO).toBe(27.994915);
    expect(NEUTRON).toBe(1.003355);
  });

  it("the UNIMOD table matches the plan", () => {
    const plan: [number, string, number][] = [
      [1, "Acetyl", 42.010565],
      [4, "Carbamidomethyl", 57.021464],
      [5, "Carbamyl", 43.005814],
      [7, "Deamidated", 0.984016],
      [21, "Phospho", 79.966331],
      [27, "Glu->pyro-Glu", -18.010565],
      [28, "Gln->pyro-Glu", -17.026549],
      [34, "Methyl", 14.01565],
      [35, "Oxidation", 15.994915],
      [36, "Dimethyl", 28.0313],
      [121, "GG", 114.042927],
      [188, "Label:13C(6)", 6.020129],
      [214, "iTRAQ4plex", 144.102063],
      [259, "Label:13C(6)15N(2)", 8.014199],
      [267, "Label:13C(6)15N(4)", 10.008269],
      [481, "Label:2H(4)", 4.025107],
      [737, "TMT6plex", 229.162932],
      [2016, "TMTpro", 304.207146],
    ];
    expect(Object.keys(UNIMOD_MASS).map(Number).sort((a, b) => a - b)).toEqual(plan.map((p) => p[0]));
    for (const [id, name, mass] of plan) {
      expect(UNIMOD_MASS[id].name).toBe(name);
      expect(UNIMOD_MASS[id].mass).toBe(mass);
    }
  });

  it("unimodMass resolves the UNIMOD:<n> name form only", () => {
    expect(unimodMass("UNIMOD:35")).toBe(15.994915);
    expect(unimodMass("unimod:4")).toBe(57.021464);
    expect(unimodMass(" UNIMOD:27 ")).toBe(-18.010565);
    expect(unimodMass("UNIMOD:999")).toBeNull();
    expect(unimodMass("Oxidation")).toBeNull();
    expect(unimodMass("CHEBI:1234")).toBeNull();
  });
});

describe("precursorMz and the mass check (3.2, 3.5)", () => {
  it("is (residues + deltas + water + charge x proton) / charge", () => {
    // glycine, charge 1: 57.021464 + 18.010565 + 1.007276
    expect(precursorMz("G", [], 1)).toBeCloseTo(76.039305, 6);
    // PEPTIDEK with +6.020129 at position 8, charge 2
    const mzs = precursorMz("PEPTIDEK", [[8, 6.020129]], 2);
    // P 97.052764, E 129.042593, P 97.052764, T 101.047679, I 113.084064, D 115.026943, E 129.042593, K 128.094963
    const byHand = (97.052764 + 129.042593 + 97.052764 + 101.047679 + 113.084064 + 115.026943 + 129.042593 + 128.094963 + 6.020129 + WATER + 2 * PROTON) / 2;
    expect(mzs).toBeCloseTo(byHand, 9);
  });

  it("throws on a residue outside the 20 instead of computing 0", () => {
    expect(() => precursorMz("PEXTIDEK", [], 2)).toThrow(/not one of the 20/);
  });

  it("massExplainsPrecursor: 0.03 m/z tolerance (user, 2026-12-01), isotopes 0..3 neutrons", () => {
    const calc = precursorMz("PEPTIDEK", [], 2);
    expect(massExplainsPrecursor("PEPTIDEK", [], 2, calc)).toBe(true);
    expect(massExplainsPrecursor("PEPTIDEK", [], 2, calc + 0.029)).toBe(true);
    expect(massExplainsPrecursor("PEPTIDEK", [], 2, calc + 0.031)).toBe(false);
    expect(massExplainsPrecursor("PEPTIDEK", [], 2, calc - 0.031)).toBe(false);
    // isotope offset k neutrons shifts the stated m/z by 1.003355 * k / charge
    expect(massExplainsPrecursor("PEPTIDEK", [], 2, calc + (NEUTRON * 3) / 2)).toBe(true);
    expect(massExplainsPrecursor("PEPTIDEK", [], 2, calc + (NEUTRON * 4) / 2)).toBe(false);
    expect(massExplainsPrecursor("PEPTIDEK", [], 0, calc)).toBe(false); // charge must be >= 1
    expect(massExplainsPrecursor("PEPTIDEK", [], 2, NaN)).toBe(false);
  });
});
