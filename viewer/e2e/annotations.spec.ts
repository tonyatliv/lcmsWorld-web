import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

declare global {
  interface Window {
    __visAnnLabels(): number;
  }
}

const annFile = fileURLToPath(new URL("../public/demo/small-annotations.csv", import.meta.url));

test.skip(!existsSync(annFile), "public/demo/small-annotations.csv missing");

// copied from e2e/lighting.spec.ts
async function waitStreamed(page: import("@playwright/test").Page): Promise<void> {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 3000; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 4) return;
    } else {
      stable = 0;
    }
    prev = st.draw;
    await page.waitForTimeout(200);
  }
  throw new Error("tile stream never settled");
}

async function settled(page: import("@playwright/test").Page): Promise<void> {
  for (let round = 0; round < 10; round++) {
    await waitStreamed(page);
    const f0 = await page.evaluate(() => window.lcmsState.frame);
    // eslint-disable-next-line no-self-assign
    await page.evaluate(() => { window.lcmsUi.flatLighting = window.lcmsUi.flatLighting; });
    await page.waitForFunction((f) => window.lcmsState.frame > f, f0, { timeout: 120_000 });
    const statStr = () =>
      page.evaluate(() => {
        const s = window.lcmsStats();
        return `${s.grid}|${s.exact}|${s.draw}|${s.inFlight}|${s.queued}`;
      });
    const now = await statStr();
    await page.waitForTimeout(400);
    const again = await statStr();
    if (now === again) return;
  }
  throw new Error("scene never settled");
}

// visible annotation labels (N3 element pool keeps hidden ones in the DOM)
async function visibleLabelsCount(): Promise<boolean> {
  return window.__visAnnLabels() <= 2;
}

test("annotation labels are drawn over the demo view", async ({ page }) => {
  await page.goto("/?url=/demo/small.lcms");
  await settled(page);
  await page.setInputFiles("#annotation-input", annFile);
  await page.waitForFunction(() => window.lcmsState.annotations !== null, undefined, { timeout: 30_000 });
  await page.evaluate(() => {
    window.__visAnnLabels = () =>
      [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].filter((e) => e.style.display !== "none").length;
  });
  await settled(page);

  // N3 keeps a DOM pool: hidden labels stay in #annotations with display:none, so
  // "labels drawn" counts only visible ones (same meaning as the old rebuild-every-frame DOM)
  const visibleLabels = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].filter((e) => e.style.display !== "none").length,
    );
  const labels = page.locator("#annotations .ann-label:not([style*='display: none'])");
  const count = await visibleLabels();
  expect(count).toBeGreaterThanOrEqual(1);
  expect(count).toBeLessThanOrEqual(50);

  const box = await page.locator("#gl").boundingBox();
  expect(box).not.toBeNull();
  for (let i = 0; i < count; i++) {
    const b = await labels.nth(i).boundingBox();
    expect(b).not.toBeNull();
    expect(b.x).toBeGreaterThanOrEqual(box.x - 0.5);
    expect(b.y).toBeGreaterThanOrEqual(box.y - 0.5);
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
  }

  // cap the number of labels (the View menu slider lands in M4; set the setting directly)
  await page.evaluate(() => window.lcmsSaveSettings({ annotationLabels: 2 }));
  await page.waitForFunction(visibleLabelsCount, undefined, { timeout: 30_000 });
  expect(await visibleLabels()).toBeLessThanOrEqual(2);

  // "Show annotations" off: the overlay is empty (View > Annotations > Show in M4; setting directly)
  await page.evaluate(() => window.lcmsSaveSettings({ showAnnotations: false }));
  await page.waitForFunction(() => window.__visAnnLabels() === 0, undefined, { timeout: 30_000 });
  await page.evaluate(() => window.lcmsSaveSettings({ showAnnotations: true, annotationLabels: 50 }));
  await page.waitForFunction(() => window.__visAnnLabels() >= 1, undefined, { timeout: 30_000 });
});

// N7: the Annotations panel replaces the M4 Find dialog
test("Annotations panel: filter, show only these, checkboxes, fly to, slider", async ({ page }) => {
  // deep-zoom frames under swiftshader run ~1 per 2 s (and slower still on the
  // CI VM), so the 20 %-per-frame zoom animation needs well over the default
  // 180 s budget end to end
  test.setTimeout(900_000);
  await page.goto("/?url=demo/small.lcms&ann=demo/small-annotations.csv");
  await settled(page);
  await page.evaluate(() => {
    window.__visAnnLabels = () =>
      [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].filter((e) => e.style.display !== "none").length;
  });
  const visTexts = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")]
        .filter((e) => e.style.display !== "none")
        .map((e) => e.textContent ?? ""),
    );

  // the menu bar has an Annotations menu; it opens the panel
  await page.click('.menu-top:has-text("Annotations")');
  await page.locator('.menu-row:has-text("Annotation panel")').click();
  await page.keyboard.press("Escape"); // a check click keeps the menu open
  const panel = page.locator("#ann-panel");
  await expect(panel).toBeVisible();

  // filter "peak 1": 4 matching, 4 rows, Peak 1 first
  await panel.locator(".ann-filter").fill("peak 1");
  await expect(panel.locator(".ann-status").first()).toContainText("4 matching");
  const rows = panel.locator(".ann-row");
  await expect(rows).toHaveCount(4);
  await expect(rows.first().locator(".ann-text")).toHaveText("Peak 1");

  // "Show only these": every visible label contains Peak 1 (the view is still at
  // distance 3 with the whole file on screen, as in the label test above). The
  // count before Show only is the count that Show all has to restore.
  const before = await page.evaluate(() => window.__visAnnLabels());
  await panel.locator('button[data-act="only"]').click();
  await page.waitForFunction(
    () => {
      const ls = [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].filter((e) => e.style.display !== "none");
      return ls.length >= 1 && ls.every((e) => (e.textContent ?? "").includes("Peak 1"));
    },
    undefined,
    { timeout: 30_000 },
  );
  expect(await visTexts()).toContain("Peak 1");

  // clear the filter, "Show all": the label count is back to the earlier value
  await panel.locator(".ann-filter").fill("");
  await page.waitForTimeout(300); // the 150 ms filter debounce
  await expect(panel.locator(".ann-row")).toHaveCount(12);
  await panel.locator('button[data-act="show"]').click();
  await page.waitForFunction((n: number) => window.__visAnnLabels() === n, before, { timeout: 30_000 });
  expect(await page.evaluate(() => window.__visAnnLabels())).toBe(before);

  // uncheck the first row (Peak 1): its label is no longer among the visible ones
  await rows.first().locator('input[type="checkbox"]').uncheck();
  await page.waitForFunction(
    () => ![...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].some((e) => e.style.display !== "none" && e.textContent === "Peak 1"),
    undefined,
    { timeout: 30_000 },
  );
  expect(await visTexts()).not.toContain("Peak 1");

  // clicking a row's text makes it shown again and flies there
  const peak1 = await page.evaluate(() => window.lcmsState.annotations!.set.list.find((a) => a.label === "Peak 1"));
  expect(peak1).not.toBeNull();
  await rows.first().locator(".ann-text").click();
  const tgt = await page.evaluate(() => ({ mz: window.lcmsState.target.mz, rt: window.lcmsState.target.rt }));
  expect(Math.abs(tgt.mz - peak1!.mz)).toBeLessThanOrEqual(0.01);
  expect(Math.abs(tgt.rt - peak1!.rt)).toBeLessThanOrEqual(1);
  // the zoomToward animation runs one 20 % step per rendered frame; under swiftshader
  // frames during a deep zoom take hundreds of ms to 2 s, so wait for convergence,
  // not a fixed 1 s (the assertion itself - distance at most 0.15 - is the plan's)
  await page.waitForFunction(() => window.lcmsState.camera.distance <= 0.15, undefined, {
    timeout: 800_000,
    polling: 1000,
  }).catch(async (e) => {
    console.log("M3CAM:", JSON.stringify(await page.evaluate(() => ({
      d: window.lcmsState.camera.distance,
      dt: window.lcmsState.camera.distanceTarget,
      frame: window.lcmsState.frame,
      err: (window as unknown as { __lcmsLastRenderError?: unknown }).__lcmsLastRenderError ?? null,
    }))));
    throw e;
  });
  expect(await page.evaluate(() => window.lcmsState.camera.distance)).toBeLessThanOrEqual(0.15);

  // zoom back out, then the Show best slider (via the settings hook)
  await page.evaluate(() => {
    window.lcmsState.camera.setDistance(3);
    window.lcmsSaveSettings({}); // the settings subscriber requestRenders
  });
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => window.__visAnnLabels() >= 1, undefined, { timeout: 30_000 });

  await page.evaluate(() => window.lcmsSaveSettings({ annotationLabels: 10 }));
  await page.waitForFunction(() => window.__visAnnLabels() <= 10, undefined, { timeout: 30_000 });
  expect(await page.evaluate(() => window.__visAnnLabels())).toBeLessThanOrEqual(10);

  await page.evaluate(() => window.lcmsSaveSettings({ annotationLabels: 5000 }));
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("lcmsworld.settings") ?? "{}").annotationLabels);
  expect(stored).toBe(1000);
});

// N7: "Merge same idents" collapses annotations sharing a label
test("Annotations panel: merge same idents groups SAMEPEP into one entry", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/?url=demo/small.lcms&ann=demo/merge-test.csv");
  await settled(page);

  const samepepLabels = () =>
    page.evaluate(
      () =>
        [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].filter(
          (e) => e.style.display !== "none" && (e.textContent ?? "").includes("SAMEPEP"),
        ).length,
    );

  // merge off: up to 3 SAMEPEP labels drawn, and 3 panel rows
  expect(await samepepLabels()).toBeLessThanOrEqual(3);
  expect(await samepepLabels()).toBeGreaterThanOrEqual(1);
  await page.click('.menu-top:has-text("Annotations")');
  await page.locator('.menu-row:has-text("Annotation panel")').click();
  await page.keyboard.press("Escape"); // a check click keeps the menu open
  const panel = page.locator("#ann-panel");
  await panel.locator(".ann-filter").fill("same");
  await expect(panel.locator(".ann-row")).toHaveCount(3);

  // merge on: at most 1 SAMEPEP label, one panel row with x3
  await page.click('.menu-top:has-text("Annotations")');
  await page.locator('.menu-row:has-text("Merge same idents")').click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")]
        .filter((e) => e.style.display !== "none" && (e.textContent ?? "").includes("SAMEPEP")).length <= 1,
    undefined,
    { timeout: 30_000 },
  );
  expect(await samepepLabels()).toBeLessThanOrEqual(1);
  await expect(panel.locator(".ann-row")).toHaveCount(1);
  await expect(panel.locator(".ann-row").first().locator(".ann-meta")).toContainText("×3");
});
