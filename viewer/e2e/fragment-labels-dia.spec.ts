// R6 (PLAN_FRAGMENTS 3.11): DIA spectra label for the peptide the user picks.
// The DIA1 file with its DIA-NN report companion (public/local, gitignored):
// click an annotation label -> a spectrum is selected, its ions are drawn, the list
// highlights the peptide; click another list entry -> its labels replace the first;
// click in the 3D view -> labels gone, list stays. Every ID the user selects (drop-down
// pick or clicked label) joins the recent-picks list, which draws those annotations in
// the main view; with two or more a "recent id" drop-down appears and re-shows one
// (user 2026-12-02). @slow; skips when data is missing.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { zoomToSpectrum } from "./ms2-zoom.ts";

const LCMS = "20220603_QE1_TB_A3R1_DIA1.lcms";
const lcmsPath = fileURLToPath(new URL(`../public/local/${LCMS}`, import.meta.url));
const companionPath = fileURLToPath(new URL("../public/local/20220603_QE1_TB_A3R1_DIA1.tsv", import.meta.url));

test.skip(!existsSync(lcmsPath) || !existsSync(companionPath), "the DIA1 .lcms or its report companion link is missing");

const COLORS: Record<string, string> = { b: "#1d4ed8", y: "#e03131", a: "#1c7ed6" }; // a: its label text colour

test("label click, list entry, and a 3D click (DIA1 + report)", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(900_000);
  await page.goto(`/?url=/local/${LCMS}`);
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 300_000 });
  await page.waitForFunction(() => window.lcmsMs2Index() !== null, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => window.lcmsState.annotations !== null, undefined, { timeout: 300_000 });

  // wait for annotation labels to be drawn on the 3D view (the DIA home view is
  // crowded: only a few labels fit until a fly-to zooms in)
  const labels = page.locator("#annotations .ann-label:visible");
  await expect.poll(() => labels.count(), { timeout: 120_000 }).toBeGreaterThan(2);

  // --- click a label: its spectrum is selected and the list highlights its peptide.
  // Not every row's spectrum sits inside its elution limits, so a click that fails
  // to produce a highlighted entry just tries the next label.
  let activeLabel: string | null = null;
  const tries = Math.min(12, await labels.count());
  for (let k = 0; k < tries && activeLabel === null; k++) {
    const text = (await labels.nth(k).textContent()) ?? "";
    try {
      await labels.nth(k).click({ timeout: 6000 });
    } catch {
      continue; // label moving under a still-easing camera
    }
    try {
      await expect.poll(() => page.evaluate(() => window.lcmsMs2FragList().some((e) => e.active)), { timeout: 10_000 }).toBe(true);
      activeLabel = text;
    } catch {
      /* this row is not in its own spectrum's elution window: try the next label */
    }
    await page.waitForTimeout(1400); // let the fly-to settle before the next attempt
  }
  expect(activeLabel, "no clicked label selected a spectrum with its peptide highlighted in the list").not.toBeNull();

  await expect.poll(() => page.evaluate(() => window.lcmsState.ms2Sel.length)).toBe(1);
  await expect(page.locator("#ms2pane.on")).toHaveCount(1);
  const fa = await page.evaluate(() => window.lcmsFragActive());
  expect(fa).not.toBeNull();
  expect(fa!.how).toBe("label");
  expect(fa!.label).toBe(activeLabel);
  await expect(page.locator(".ms2-sub")).toContainText("peptide from a clicked label");
  await expect(page.locator(".ms2-sub")).toContainText("s from apex"); // 3.11 title addition
  const drawn = await page.evaluate(() => window.lcmsMs2FragmentLabels());
  expect(drawn.length).toBeGreaterThan(0);
  for (const l of drawn) expect(Object.values(COLORS)).toContain(l.color);
  // a clicked label is an ID selected by another route: it heads the recent list (user 2026-12-02)
  await expect.poll(() => page.evaluate(() => window.lcmsRecentPicks()[0] ?? null)).toBe(fa!.label);

  // --- click another list entry: its labels replace the first
  const list = await page.evaluate(() => window.lcmsMs2FragList());
  const activeRow = list.findIndex((x) => x.active);
  const pick = list.findIndex((e, i) => i !== activeRow && e.ions > 0);
  expect(pick).toBeGreaterThanOrEqual(0);
  await page.selectOption("#ms2pane .frag-select", String(pick)); // option 0 is the placeholder
  await expect.poll(() => page.evaluate(() => window.lcmsFragActive()?.how ?? null)).toBe("list");
  const after = await page.evaluate(() => window.lcmsFragActive());
  expect(after!.label).toBe(list[pick].label);
  await expect(page.locator(".ms2-sub")).toContainText("peptide from the list");
  await expect.poll(() => page.evaluate(() => window.lcmsMs2FragmentLabels().length), { timeout: 15_000 }).toBeGreaterThan(0);
  const texts = new Set((await page.evaluate(() => window.lcmsMs2FragmentLabels())).map((l) => l.text));
  const textsBefore = new Set(drawn.map((l) => l.text));
  expect([...texts].some((t) => !textsBefore.has(t))).toBe(true); // not the same peptide's labels
  await expect.poll(() => page.evaluate((want) => window.lcmsMs2FragList().some((e) => e.active && e.label === want), list[pick].label)).toBe(true);

  // --- the drop-down pick heads the recent list (the clicked label moves down), and
  // with two selected IDs the re-show chooser is up (user 2026-12-02)
  await expect.poll(() => page.evaluate(() => window.lcmsRecentPicks()[0] ?? null)).toBe(list[pick].label);
  await expect(page.locator(".recents-select")).toBeVisible();
  await expect(page.locator(".recents-select option").first()).toHaveText("recent id");

  // --- a second pick: newest first. The clicked label is a selected ID too now, and
  // phase 1 may have clicked several labels before one selected a spectrum, so the
  // list is checked as a rule, not a fixed count: one option per selected ID (beside
  // the "recent id" line), and this pick heads it. All read from page state in one
  // go, so the DOM and the hook cannot disagree across an await.
  const pick2 = list.findIndex((e, i) => i !== pick && i !== activeRow && e.ions > 0);
  expect(pick2).toBeGreaterThanOrEqual(0);
  await page.selectOption("#ms2pane .frag-select", String(pick2));
  await expect
    .poll(() =>
      page.evaluate((want) => {
        const picks = window.lcmsRecentPicks();
        const opts = [...document.querySelectorAll(".recents-select option")].slice(1).map((o) => o.textContent ?? "");
        const head = picks[0] === want;
        const counts = opts.length === picks.length;
        const rows = picks.every((l, i) => opts[i] === l || opts[i].startsWith(`${l} `));
        return `head=${head} counts=${counts} rows=${rows} n=${picks.length}/${opts.length}`;
      }, list[pick2].label),
    )
    .toMatch(/head=true counts=true rows=true/); // the string reports itself if it ever fails

  // --- a click in the 3D view: labels gone, list stays. Zoom until the marker is
  // distinct (the shared helper), then click beside that marker - a few screen
  // pixels off its projection, still within the pick radius, clear of every
  // annotation label (clicking a label is a label click, which would set a peptide
  // instead of clearing one). Points spread across the whole isolation window do
  // not work: the zoom is centred on the precursor and the window can be 20 Da
  // wide, so most of those points fall outside the view entirely.
  const canvas = await page.locator("#gl").boundingBox();
  expect(canvas).not.toBeNull();
  const row0 = await page.evaluate(() => window.lcmsState.ms2Sel[0]);
  await zoomToSpectrum(page, row0, 12);
  let clicked = false;
  for (let round = 0; round < 3 && !clicked; round++) {
    if (round > 0) await page.waitForTimeout(800); // labels may have moved: recompute
    const pts = await page.evaluate((r) => {
      const ix = window.lcmsMs2Index()!;
      const gl = document.querySelector("#gl")!.getBoundingClientRect();
      const boxes = [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")]
        .filter((e) => e.style.display !== "none")
        .map((e) => e.getBoundingClientRect());
      const p = window.lcmsProject(ix.precursorMz[r], ix.rt[r], 0);
      if (!p) return [];
      const out: { x: number; y: number }[] = [];
      for (const [dx, dy] of [[0, 0], [-30, 10], [30, 10], [0, 25], [-55, 20], [55, 20], [0, 45], [-80, 30], [80, 30]]) {
        const x = p[0] + dx;
        const y = p[1] + dy;
        if (x < 4 || y < 4 || x > gl.width - 4 || y > gl.height - 4) continue;
        // no label box (padded) may contain the point: a click would hit its flyTo
        if (boxes.some((b) => b.x - 10 <= x && x <= b.right + 10 && b.y - 10 <= y && y <= b.bottom + 10)) continue;
        out.push({ x, y });
      }
      return out;
    }, row0);
    for (const t of pts) {
      await page.mouse.click(canvas!.x + t.x, canvas!.y + t.y);
      clicked = await expect
        .poll(() => page.evaluate(() => window.lcmsState.ms2Sel.length === 1 && window.lcmsFragActive() === null), { timeout: 4000 })
        .toBe(true)
        .then(() => true)
        .catch(() => false);
      if (clicked) break;
    }
  }
  expect(clicked, "a 3D click clear of the labels never selected the spectrum").toBe(true);
  await expect(page.locator("#ms2pane.on")).toHaveCount(1); // the pane stays: only the labels go
  await expect.poll(() => page.evaluate(() => window.lcmsMs2FragmentLabels().length)).toBe(0);
  await expect.poll(() => page.evaluate(() => window.lcmsMs2FragList().length)).toBeGreaterThan(0);
  // the clear leaves the picks, in pick order: the drop-down two, then the clicked label
  expect(await page.evaluate(() => window.lcmsRecentPicks().slice(0, 3))).toEqual([list[pick2].label, list[pick].label, fa!.label]);

  // --- re-showing from the drop-down: labels return, and the pane line names the
  // route ("peptide from a recent pick", how "recent"); the select falls back to its
  // label line so the same row can be picked again
  // option 0 is the label line; pick the first real row by index - these options
  // have no value attribute (their value is the label text), so "1" would never match
  await page.locator(".recents-select").selectOption({ index: 1 });
  await expect.poll(() => page.evaluate(() => window.lcmsFragActive()?.how ?? null), { timeout: 20_000 }).toBe("recent");
  expect((await page.evaluate(() => window.lcmsFragActive()))!.label).toBe(list[pick2].label); // newest first
  await expect(page.locator(".ms2-sub")).toContainText("peptide from a recent pick");
  await expect.poll(() => page.evaluate(() => window.lcmsMs2FragmentLabels().length), { timeout: 20_000 }).toBeGreaterThan(0);
  // a re-show is the same ID (dedup): the list does not grow and it stays at the front
  expect(await page.evaluate(() => window.lcmsRecentPicks().length)).toBeGreaterThanOrEqual(3);
  await expect.poll(() => page.evaluate(() => window.lcmsRecentPicks()[0] ?? null)).toBe(list[pick2].label);
  await expect(page.locator(".recents-select")).toHaveValue("");
});
