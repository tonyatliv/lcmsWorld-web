import { describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotations/parse.ts";
import {
  MAX_SHOWN,
  SHOWN_STEPS,
  bareSequence,
  drawList,
  entryLead,
  entryState,
  filteredEntries,
  makeAnnotationSet,
  nearestStep,
  setShown,
  showOnly,
  shownEntryCount,
} from "../src/annotations/selection.ts";

const ann = (label: string, score: number | null, accession = "", mz = 500, rt = 100): Annotation => ({
  mz,
  rt,
  label,
  score,
  accession,
  mods: "",
});

// 6 annotations, 4 identities; PEPTIDEK appears 3 times
const sample = (): Annotation[] => [
  ann("PEPTIDEK", 10, "sp|P02768|ALBU_HUMAN", 500, 100),
  ann("SAMPLER", null, "sp|P01234|OTHER_HUMAN"),
  ann("PEPTIDEK", 50, "sp|P02768|ALBU_HUMAN", 501, 200),
  ann("LM(ox)NK", 30, "sp|P99999|ZZZ_HUMAN"),
  ann("peptidek", 20, "sp|P02768|ALBU_HUMAN", 502, 300),
  ann("AAAK", 40, ""),
];

describe("annotation selection (PLAN_ANNOTATIONS2 N1)", () => {
  it("sorts best first, unscored last", () => {
    const s = makeAnnotationSet(sample());
    expect(s.list.map((a) => a.score)).toEqual([50, 40, 30, 20, 10, null]);
    expect(s.shown.every((v) => v === 1)).toBe(true);
  });

  it("groups the same label, ignoring case, numbered best first", () => {
    const s = makeAnnotationSet(sample());
    expect(s.groups.length).toBe(4);
    expect(s.groups[0].map((i) => s.list[i].score)).toEqual([50, 20, 10]);
    expect(s.list[s.groups[1][0]].label).toBe("AAAK");
  });

  it("bare sequence drops modifications and flanks' punctuation", () => {
    expect(bareSequence("_PEPM(ox)TIDE_")).toBe("PEPMTIDE");
    expect(bareSequence("K.PEPT[+80]IDE.R")).toBe("KPEPTIDER");
    expect(bareSequence("AC{Carbamidomethyl}K")).toBe("ACK");
  });

  it("filter: label, protein accession, AA subsequence across a modification", () => {
    const s = makeAnnotationSet(sample());
    const labels = (f: string) => filteredEntries(s, f, false).map((i) => s.list[i].label);
    expect(labels("")).toHaveLength(6);
    expect(labels("tide")).toEqual(["PEPTIDEK", "peptidek", "PEPTIDEK"]);
    expect(labels("albu")).toEqual(["PEPTIDEK", "peptidek", "PEPTIDEK"]);
    expect(labels("LMN")).toEqual(["LM(ox)NK"]);
    expect(labels("p01234")).toEqual(["SAMPLER"]);
    expect(labels("zzzz")).toEqual([]);
  });

  it("merge: one entry per identity", () => {
    const s = makeAnnotationSet(sample());
    expect(filteredEntries(s, "", true)).toEqual([0, 1, 2, 3]);
    expect(filteredEntries(s, "albu", true)).toEqual([0]);
  });

  it("show / hide / show only these, and entry state", () => {
    const s = makeAnnotationSet(sample());
    const v0 = s.version;
    setShown(s, filteredEntries(s, "albu", false), false, false);
    expect(s.version).toBeGreaterThan(v0);
    expect(shownEntryCount(s, false)).toBe(3);
    setShown(s, [0], false, true); // the best PEPTIDEK only
    expect(entryState(s, 0, true)).toBe("some");
    expect(entryLead(s, 0, true)).toBe(s.groups[0][0]);
    showOnly(s, filteredEntries(s, "aaak", true), true);
    expect(shownEntryCount(s, true)).toBe(1);
    expect(entryState(s, 1, true)).toBe("all");
    expect(entryState(s, 0, true)).toBe("none");
  });

  it("draw list: best first, limited, one per identity when merged", () => {
    const s = makeAnnotationSet(sample());
    expect(drawList(s, false, 3).map((i) => s.list[i].score)).toEqual([50, 40, 30]);
    expect(drawList(s, true, 10).map((i) => s.list[i].label)).toEqual(["PEPTIDEK", "AAAK", "LM(ox)NK", "SAMPLER"]);
    // hiding the best member moves the merged entry to its next shown member
    setShown(s, [s.groups[0][0]], false, false);
    expect(s.list[drawList(s, true, 1)[0]].score).toBe(20);
    expect(drawList(s, false, 0)).toEqual([]);
  });

  it("draw list is capped at MAX_SHOWN whatever the limit", () => {
    const many: Annotation[] = [];
    for (let i = 0; i < 5000; i++) many.push(ann(`P${i}`, i));
    const s = makeAnnotationSet(many);
    const d = drawList(s, false, 1e9);
    expect(d.length).toBe(MAX_SHOWN);
    expect(s.list[d[0]].score).toBe(4999);
    expect(drawList(s, false, 1e9)).toBe(d); // cached
  });

  it("slider steps", () => {
    expect(SHOWN_STEPS[SHOWN_STEPS.length - 1]).toBe(MAX_SHOWN);
    expect(SHOWN_STEPS[nearestStep(50)]).toBe(50);
    expect(SHOWN_STEPS[nearestStep(120)]).toBe(100);
    expect(SHOWN_STEPS[nearestStep(99999)]).toBe(1000);
  });

  it("200,000 annotations: set-up and a filter are quick", () => {
    const many: Annotation[] = [];
    const aa = "ACDEFGHIKLMNPQRSTVWY";
    for (let i = 0; i < 200000; i++) {
      let p = "";
      for (let k = 0; k < 10; k++) p += aa[(i * 7 + k * 13 + (i >> k)) % 20];
      many.push(ann(p, (i * 7919) % 1000, `sp|P${i % 3000}|X`));
    }
    const t0 = performance.now();
    const s = makeAnnotationSet(many);
    const t1 = performance.now();
    filteredEntries(s, "albu", true);
    filteredEntries(s, "PEPT", false);
    const t2 = performance.now();
    expect(t1 - t0).toBeLessThan(3000);
    expect(t2 - t1).toBeLessThan(1000);
  });
});
