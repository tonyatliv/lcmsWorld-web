// Recent peptide picks (user, 2026-12-02): the pure rule behind the main-view list.
import { describe, expect, it } from "vitest";
import { addRecentPick, RECENT_MAX } from "../src/app/recents.ts";
import type { Annotation } from "../src/annotations/parse.ts";

const ann = (label: string): Annotation => ({
  mz: 500,
  rt: 100,
  label,
  score: null,
  accession: "",
  mods: "",
  seq: label,
  charge: 2,
  modDeltas: [],
});

describe("addRecentPick (user 2026-12-02)", () => {
  it("prepends: newest first", () => {
    const a = ann("AAAAK");
    const b = ann("PEPTIDEK");
    expect(addRecentPick(addRecentPick([], a), b).map((x) => x.label)).toEqual(["PEPTIDEK", "AAAAK"]);
  });
  it("a re-pick moves the identification to the front, never duplicated", () => {
    const a = ann("AAAAK");
    const b = ann("PEPTIDEK");
    const c = ann("GAGGSK");
    let list = addRecentPick(addRecentPick(addRecentPick([], a), b), c);
    list = addRecentPick(list, a);
    expect(list.map((x) => x.label)).toEqual(["AAAAK", "GAGGSK", "PEPTIDEK"]);
  });
  it("keeps the last RECENT_MAX, dropping the oldest", () => {
    let list: Annotation[] = [];
    const anns = Array.from({ length: RECENT_MAX + 12 }, (_, i) => ann(`P${i}`));
    for (const a of anns) list = addRecentPick(list, a);
    expect(list.length).toBe(RECENT_MAX);
    expect(list[0]).toBe(anns[anns.length - 1]); // newest kept
    expect(list[list.length - 1]).toBe(anns[12]); // everything older dropped
  });
});
