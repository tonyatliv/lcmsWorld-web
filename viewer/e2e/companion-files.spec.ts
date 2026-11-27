/* N6: matching annotation files load automatically next to a .lcms file.
 * Companion files are served with page.route (not public/) so other tests that open
 * the demo get no annotations. Every test records pageerror events and asserts none. */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const demoCsv = fileURLToPath(new URL("../public/demo/small-annotations.csv", import.meta.url));
test.skip(!existsSync(demoCsv), "public/demo/small-annotations.csv missing");
const demoCsvBody = readFileSync(demoCsv);

const COMPANION_RE = /\/demo\/small\.(mzid|mzTab|mztab|csv|tsv)(\.gz)?$/i;

function watchErrors(page: import("@playwright/test").Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

async function waitForLabels(page: import("@playwright/test").Page): Promise<void> {
  await page.waitForFunction(
    () =>
      window.lcmsState.annotations !== null &&
      [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].some((e) => e.style.display !== "none"),
    undefined,
    { timeout: 60_000 },
  );
}

test("companion small.csv next to demo/small.lcms loads automatically", async ({ page }) => {
  const errors = watchErrors(page);
  await page.route("**/demo/small.csv", (route) => route.fulfill({ body: demoCsvBody }));
  await page.goto("/?url=demo/small.lcms");
  await waitForLabels(page);
  await expect(page.locator("#ip-file")).toContainText("12 (csv)");
  expect(errors).toEqual([]);
});

test("a found but unreadable companion is rejected and the next candidate is used", async ({ page }) => {
  const errors = watchErrors(page);
  await page.route("**/demo/small.mzid", (route) => route.fulfill({ body: "hello" }));
  await page.route("**/demo/small.csv", (route) => route.fulfill({ body: demoCsvBody }));
  await page.goto("/?url=demo/small.lcms");
  await waitForLabels(page);
  expect(errors).toEqual([]);
});

test("a companion without the needed columns: banner, no labels, file still open", async ({ page }) => {
  const errors = watchErrors(page);
  await page.route("**/demo/small.csv", (route) => route.fulfill({ body: "foo,bar\n1,2\n" }));
  await page.goto("/?url=demo/small.lcms");
  await page.waitForFunction(
    () => {
      const b = document.getElementById("banner-text");
      return b !== null && b.textContent !== "" && b.textContent.includes("did not load");
    },
    undefined,
    { timeout: 30_000 },
  );
  await page.waitForTimeout(2000); // give any later candidate a chance to mislabel
  expect(await page.evaluate(() => window.lcmsState.annotations === null)).toBe(true);
  expect(await page.evaluate(() => window.lcmsProject(300, 600, 0))).not.toBeNull();
  expect(errors).toEqual([]);
});

test("autoAnnotations off: no companion requests", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => localStorage.setItem("lcmsworld.settings", JSON.stringify({ autoAnnotations: false })));
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  await page.goto("/?url=demo/small.lcms");
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 60_000 });
  await page.waitForTimeout(2000);
  const companions = requested.filter((u) => COMPANION_RE.test(new URL(u).pathname));
  expect(companions).toEqual([]);
  expect(errors).toEqual([]);
});

test("?url=...&ann=... keeps the explicit annotation and fetches no companions", async ({ page }) => {
  const errors = watchErrors(page);
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  await page.goto("/?url=demo/small.lcms&ann=demo/small-annotations.csv");
  await waitForLabels(page);
  const companions = requested.filter((u) => COMPANION_RE.test(new URL(u).pathname));
  expect(companions).toEqual([]);
  expect(errors).toEqual([]);
});

test("stored file: a stored companion loads when opened from Stored files", async ({ page }) => {
  test.setTimeout(300_000);
  const errors = watchErrors(page);

  // seed the browser storage: small.lcms + small.csv, then reload so the stored list refreshes
  await page.goto("/");
  const seeded = await page.evaluate(async () => {
    try {
      const lcms = await (await fetch("/demo/small.lcms")).blob();
      const csv = await (await fetch("/demo/small-annotations.csv")).text();
      const dir = await navigator.storage.getDirectory();
      const w1 = await (await dir.getFileHandle("small.lcms", { create: true })).createWritable();
      await w1.write(lcms);
      await w1.close();
      const w2 = await (await dir.getFileHandle("small.csv", { create: true })).createWritable();
      await w2.write(csv);
      await w2.close();
      return "ok";
    } catch (e) {
      return `failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  });
  test.info().annotations.push({ type: "seed", description: seeded });
  expect(seeded, "headless Chromium refused the OPFS write").toBe("ok");

  await page.goto("/");
  await page.click('.menu-top:has-text("File")');
  await page.click('.menu-row:has-text("Stored files")');
  await page.locator(".menu-popup").last().locator('.menu-row:has-text("small.lcms")').click();
  await page.locator(".menu-popup").last().locator('.menu-row:has-text("Open")').click();
  await waitForLabels(page);
  expect(errors).toEqual([]);
});
