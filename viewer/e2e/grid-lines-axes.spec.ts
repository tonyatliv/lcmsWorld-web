import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const fixture = new URL("../public/fixtures/small.lcms", import.meta.url);

test.skip(!existsSync(fixture), "public/fixtures/small.lcms missing (copy from testdata/synth)");

async function waitStreamed(page: import("@playwright/test").Page): Promise<void> {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 400; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 4) return;
    } else {
      stable = 0;
    }
    prev = st.draw;
    await page.waitForTimeout(400);
  }
  throw new Error("tile streaming never settled");
}

async function toggleMenuItem(page: import("@playwright/test").Page, label: string): Promise<void> {
  await page.click('.menu-top:has-text("View")');
  // View > Show holds the overlay toggles
  await page.locator(".menu-popup").last().locator('.menu-row:has-text("Show")').first().hover();
  await page.locator(".menu-popup").last().locator(`.menu-row:has-text("${label}")`).click();
  await page.keyboard.press("Escape"); // checkbox toggles keep the menu open
  await page.waitForTimeout(300);
  await settled(page);
}

// G0 flake fix: a re-render (the toggle itself, or tile arrivals) lets the old
// selector refine one more step and queue further tiles, so a screenshot taken
// right after the toggle can catch the scene mid-cascade. Force no-op renders
// (via the lcmsUi proxy, same value) until a full render+drain cycle changes
// nothing, so every screenshot below compares settled scenes. No assertion
// changed.
async function settled(page: import("@playwright/test").Page): Promise<void> {
  for (let round = 0; round < 10; round++) {
    await waitStreamed(page);
    const f0 = await page.evaluate(() => window.lcmsState.frame);
    // the self-assign is the point: the lcmsUi proxy set handler calls requestRender
    // eslint-disable-next-line no-self-assign
    await page.evaluate(() => { window.lcmsUi.flatLighting = window.lcmsUi.flatLighting; });
    // under load the rAF may lag: wait for that render to actually happen,
    // then compare after it, not before it
    await page.waitForFunction((f) => window.lcmsState.frame > f, f0, { timeout: 120_000 });
    const statStr = () =>
      page.evaluate(() => {
        const s = window.lcmsStats();
        return `${s.grid}|${s.exact}|${s.draw}|${s.inFlight}|${s.queued}`;
      });
    const now = await statStr();
    await page.waitForTimeout(400);
    const again = await statStr();
    if (now === again && (await compositorFresh(page))) return;
  }
  throw new Error("scene never settled after forced re-renders");
}

// G1 flake fix: under load the swiftshader compositor can lag the page by
// seconds, so a screenshot can still show an older frame. Prove the composited
// picture is the current one: toggle flatLighting (a visible shading change),
// wait for the screenshot to change, toggle back, wait for it to match the
// pre-toggle bytes. Returns false if that never happens (settled retries).
async function compositorFresh(page: import("@playwright/test").Page): Promise<boolean> {
  const canvas = page.locator("#gl");
  const base = await canvas.screenshot();
  await page.evaluate(() => {
    document.documentElement.dataset.flat0 = String(window.lcmsState.ui.flatLighting);
    window.lcmsUi.flatLighting = !window.lcmsState.ui.flatLighting;
  });
  let changed = false;
  for (let i = 0; i < 12 && !changed; i++) {
    await page.waitForTimeout(1000);
    if (Buffer.compare(await canvas.screenshot(), base) !== 0) changed = true;
  }
  if (!changed) return false;
  await page.evaluate(() => { window.lcmsUi.flatLighting = document.documentElement.dataset.flat0 !== "false"; });
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(1000);
    if (Buffer.compare(await canvas.screenshot(), base) === 0) return true;
  }
  return false;
}

test.describe("F4 grid lines + axis numbering", () => {
  test("View > Show > Axis numbering hides and shows the numbers", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await settled(page);
    // on by default
    expect(await page.locator("#axes .label-mz").count()).toBeGreaterThanOrEqual(2);
    expect(await page.locator("#axes .axis-title").count()).toBe(2);
    await toggleMenuItem(page, "Axis numbering");
    await expect(page.locator("#axes .label-mz")).toHaveCount(0);
    await expect(page.locator("#axes .axis-title")).toHaveCount(0);
    await toggleMenuItem(page, "Axis numbering");
    await expect.poll(() => page.locator("#axes .label-mz").count()).toBeGreaterThanOrEqual(2);
    expect(await page.locator("#axes .axis-title").count()).toBe(2);
  });

  test("View > Show > Grid lines paints ground lines and hides them again", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await settled(page);
    const canvas = page.locator("#gl");
    // grid lines are on by default (D4); toggle hides them, toggle back restores
    const on = await canvas.screenshot();
    await toggleMenuItem(page, "Grid lines");
    const off = await canvas.screenshot();
    expect(Buffer.compare(on, off)).not.toBe(0);
    await toggleMenuItem(page, "Grid lines");
    const on2 = await canvas.screenshot();
    expect(Buffer.compare(on, on2)).toBe(0);
    // the setting persisted
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("lcmsworld.settings")!).showGridLines)).toBe(
      true,
    );
  });
});
