// PLAN_MOBILITY I5 & I6: mobility split view layout, settings, divider drag, shortcut `i`,
// disabled state without mobility data, 3D rendering, RT following, frame/slab summation,
// independent camera orbit, hover read-out, prefetch toggle, screenshots, and `@slow` real-data timing.
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const OUT_DIR = fileURLToPath(new URL("../../testdata/out", import.meta.url));
const REAL_DIA_FIXTURE = fileURLToPath(new URL("../public/fixtures/timstof_dia.lcms", import.meta.url));

async function waitMainStreamed(page: Page): Promise<void> {
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
  for (let i = 0; i < 300; i++) {
    const st = await page.evaluate(() => window.lcmsStats());
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0) return;
    await page.waitForTimeout(100);
  }
  throw new Error("main view tile streaming never settled");
}

async function waitMobilityReady(page: Page, timeoutMs = 5_000): Promise<void> {
  await page.waitForFunction(
    () => {
      const m = window.lcmsMobility();
      return m.shown && !m.pending && m.scanIds.length > 0 && m.nPoints > 0;
    },
    undefined,
    { timeout: timeoutMs },
  );
}

async function probeMainViewFrac(page: Page): Promise<number> {
  return page.evaluate(async () => {
    window.lcmsState.probeCapture = null;
    window.lcmsState.probeOn = true;
    // trigger a repaint through lcmsSaveSettings
    window.lcmsSaveSettings({});
    for (let i = 0; i < 120 && window.lcmsState.probeCapture === null; i++) {
      await new Promise<void>((res) => requestAnimationFrame(() => res()));
    }
    window.lcmsState.probeOn = false;
    if (!window.lcmsState.probeCapture) throw new Error("main view probe timed out");
    return window.lcmsState.probeCapture.frac;
  });
}

async function chooseSubRadio(
  page: Page,
  subLabel: "Position" | "Size" | "Frames summed" | "Scans per slab",
  choiceLabel: string,
): Promise<void> {
  await page.click('.menu-top:has-text("View")');
  await page.locator(".menu-popup").nth(0).locator('.menu-row:has-text("Ion mobility")').hover();
  await page.locator(".menu-popup").nth(1).locator(`.menu-row:has-text("${subLabel}")`).hover();
  await page
    .locator(".menu-popup")
    .nth(2)
    .locator(".menu-row")
    .filter({ has: page.locator(".menu-label", { hasText: new RegExp(`^${choiceLabel}$`) }) })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".menu-popup")).toHaveCount(0);
}

async function toggleIonMobilityCheck(page: Page, itemLabel: string): Promise<void> {
  await page.click('.menu-top:has-text("View")');
  await page.locator(".menu-popup").nth(0).locator('.menu-row:has-text("Ion mobility")').hover();
  await page.locator(".menu-popup").nth(1).locator(`.menu-row:has-text("${itemLabel}")`).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".menu-popup")).toHaveCount(0);
}

test("split layout: default right 50 %, positions, divider drag persistence, i toggle, and main view probe", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/?url=/fixtures/small_mobility.lcms");
  await waitMainStreamed(page);

  // 1. available & shown true; #mobview right of #stage and ~50 % of #views' width (+-2 %)
  const m0 = await page.evaluate(() => window.lcmsMobility());
  expect(m0.available).toBe(true);
  expect(m0.shown).toBe(true);
  expect(m0.side).toBe("right");

  const viewsBox0 = (await page.locator("#views").boundingBox())!;
  const stageBox0 = (await page.locator("#stage").boundingBox())!;
  const mobBox0 = (await page.locator("#mobview").boundingBox())!;
  expect(mobBox0.x).toBeGreaterThanOrEqual(stageBox0.x + stageBox0.width - 1);
  expect(Math.abs(mobBox0.width / viewsBox0.width - 0.5)).toBeLessThanOrEqual(0.02);
  expect(await probeMainViewFrac(page)).toBeGreaterThan(0);

  // 2 & 6. Position > Bottom, Left, Top via menu; main view probe > 0 in every position
  await chooseSubRadio(page, "Position", "Bottom");
  const stageBottom = (await page.locator("#stage").boundingBox())!;
  const mobBottom = (await page.locator("#mobview").boundingBox())!;
  expect(mobBottom.y).toBeGreaterThanOrEqual(stageBottom.y + stageBottom.height - 1);
  expect(await probeMainViewFrac(page)).toBeGreaterThan(0);

  await chooseSubRadio(page, "Position", "Left");
  const stageLeft = (await page.locator("#stage").boundingBox())!;
  const mobLeft = (await page.locator("#mobview").boundingBox())!;
  expect(stageLeft.x).toBeGreaterThanOrEqual(mobLeft.x + mobLeft.width - 1);
  expect(await probeMainViewFrac(page)).toBeGreaterThan(0);

  await chooseSubRadio(page, "Position", "Top");
  const stageTop = (await page.locator("#stage").boundingBox())!;
  const mobTop = (await page.locator("#mobview").boundingBox())!;
  expect(stageTop.y).toBeGreaterThanOrEqual(mobTop.y + mobTop.height - 1);
  expect(await probeMainViewFrac(page)).toBeGreaterThan(0);

  // Return to Right before testing horizontal divider drag
  await chooseSubRadio(page, "Position", "Right");
  expect(await probeMainViewFrac(page)).toBeGreaterThan(0);

  // 3. Drag #mobdivider by 20 % of #views' width: frac changes by ~0.2 and persists across reload
  const viewsBeforeDrag = (await page.locator("#views").boundingBox())!;
  const divBox = (await page.locator("#mobdivider").boundingBox())!;
  const startX = divBox.x + divBox.width / 2;
  const startY = divBox.y + divBox.height / 2;
  const dx = viewsBeforeDrag.width * 0.2; // dragging right on side-right shrinks #mobview from 0.5 to ~0.3
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY, { steps: 10 });
  await page.mouse.up();

  const mAfterDrag = await page.evaluate(() => window.lcmsMobility());
  expect(Math.abs(mAfterDrag.frac - 0.3)).toBeLessThanOrEqual(0.02);

  await page.reload();
  await waitMainStreamed(page);
  const mReloaded = await page.evaluate(() => window.lcmsMobility());
  expect(mReloaded.shown).toBe(true);
  expect(Math.abs(mReloaded.frac - mAfterDrag.frac)).toBeLessThanOrEqual(0.01);
  const viewsReloaded = (await page.locator("#views").boundingBox())!;
  const mobReloaded = (await page.locator("#mobview").boundingBox())!;
  expect(Math.abs(mobReloaded.width / viewsReloaded.width - mAfterDrag.frac)).toBeLessThanOrEqual(0.02);

  // 4. Press `i`: view hidden, #stage fills #views; press `i` again: shown
  await page.keyboard.press("i");
  await expect(page.locator("#mobview.on")).toHaveCount(0);
  expect((await page.evaluate(() => window.lcmsMobility())).shown).toBe(false);
  const viewsHidden = (await page.locator("#views").boundingBox())!;
  const stageHidden = (await page.locator("#stage").boundingBox())!;
  expect(Math.abs(stageHidden.width - viewsHidden.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(stageHidden.height - viewsHidden.height)).toBeLessThanOrEqual(2);

  await page.keyboard.press("i");
  await expect(page.locator("#mobview.on")).toHaveCount(1);
  expect((await page.evaluate(() => window.lcmsMobility())).shown).toBe(true);
});

test("file without mobility data (small.lcms): view hidden and Ion mobility menu items disabled", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/?url=/fixtures/small.lcms");
  await waitMainStreamed(page);

  const m = await page.evaluate(() => window.lcmsMobility());
  expect(m.available).toBe(false);
  expect(m.shown).toBe(false);
  await expect(page.locator("#mobview.on")).toHaveCount(0);
  await expect(page.locator("#mobdivider.on")).toHaveCount(0);

  // Pressing `i` does nothing when mobility data is absent
  await page.keyboard.press("i");
  await expect(page.locator("#mobview.on")).toHaveCount(0);

  // Open View > Ion mobility view: every item in the submenu is disabled
  await page.click('.menu-top:has-text("View")');
  await page.locator(".menu-popup").nth(0).locator('.menu-row:has-text("Ion mobility")').hover();
  const sub = page.locator(".menu-popup").nth(1);
  await expect(sub).toBeVisible();
  const rows = sub.locator(".menu-row");
  const count = await rows.count();
  // window 3 + data 4 + surface 2 + scale 3 + magnify 4
  expect(count).toBe(16);
  for (let i = 0; i < count; i++) {
    await expect(rows.nth(i)).toHaveAttribute("aria-disabled", "true");
    await expect(rows.nth(i)).toHaveClass(/disabled/);
  }
  await page.keyboard.press("Escape");
});

test("mobility 3D view: draws slabs, follows main RT, sums frames/slabs, orbits independently, shows hover readout, and handles prefetch off", async ({
  page,
}) => {
  test.setTimeout(180_000);
  mkdirSync(OUT_DIR, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/?url=/fixtures/small_mobility.lcms");

  // I6.1: After open, within 5 s: scanIds.length == 1, nPoints > 0, nonBackgroundFrac > 0.01
  await waitMobilityReady(page, 5_000);
  await waitMainStreamed(page);
  const mInit = await page.evaluate(() => window.lcmsMobility());
  expect(mInit.scanIds.length).toBe(1);
  expect(mInit.nPoints).toBeGreaterThan(0);
  expect(mInit.nonBackgroundFrac).toBeGreaterThan(0.01);
  await expect(page.locator("#mobtitle")).toContainText("1 frame");
  await page.screenshot({ path: `${OUT_DIR}/mobility-right-50.png` });

  // I6.2: Move the main view's target RT to another frame first, then to the 30th frame's RT (SCAN row 29)
  await page.evaluate(() => {
    const rt10 = window.lcmsState.file!.scans.rt[10];
    window.lcmsState.target = { ...window.lcmsState.target, rt: rt10 };
    window.lcmsSaveSettings({});
  });
  await page.waitForFunction(
    () => {
      const m = window.lcmsMobility();
      return !m.pending && m.scanIds.length === 1 && m.scanIds[0] === 10;
    },
    undefined,
    { timeout: 5_000 },
  );

  await page.evaluate(() => {
    const rt29 = window.lcmsState.file!.scans.rt[29];
    window.lcmsState.target = { ...window.lcmsState.target, rt: rt29 };
    window.lcmsSaveSettings({});
  });
  await page.waitForFunction(
    () => {
      const m = window.lcmsMobility();
      return !m.pending && m.scanIds.length === 1 && m.scanIds[0] === 29;
    },
    undefined,
    { timeout: 5_000 },
  );
  expect((await page.evaluate(() => window.lcmsMobility())).scanIds).toEqual([29]);

  // I6.3: Frames summed > 3: scanIds.length == 3, centred on [28, 29, 30]
  await chooseSubRadio(page, "Frames summed", "3");
  await page.waitForFunction(
    () => {
      const m = window.lcmsMobility();
      return !m.pending && m.scanIds.length === 3;
    },
    undefined,
    { timeout: 5_000 },
  );
  const m3 = await page.evaluate(() => window.lcmsMobility());
  expect(m3.scanIds).toEqual([28, 29, 30]);
  expect(m3.nonBackgroundFrac).toBeGreaterThan(0.01);
  await page.screenshot({ path: `${OUT_DIR}/mobility-3-frames.png` });

  // Scans per slab > 16: slabs == ceil(100/16) == 7
  await chooseSubRadio(page, "Scans per slab", "16");
  await page.waitForFunction(
    () => {
      const m = window.lcmsMobility();
      return !m.pending && m.group === 16 && m.slabs === 7;
    },
    undefined,
    { timeout: 5_000 },
  );
  expect((await page.evaluate(() => window.lcmsMobility())).slabs).toBe(7);
  await page.screenshot({ path: `${OUT_DIR}/mobility-16-scans-per-slab.png` });

  // Scans per slab > 1: slabs == 100
  await chooseSubRadio(page, "Scans per slab", "1");
  await page.waitForFunction(
    () => {
      const m = window.lcmsMobility();
      return !m.pending && m.group === 1 && m.slabs === 100;
    },
    undefined,
    { timeout: 5_000 },
  );
  expect((await page.evaluate(() => window.lcmsMobility())).slabs).toBe(100);

  // Restore default 1 frame, 4 scans per slab
  await chooseSubRadio(page, "Frames summed", "1");
  await chooseSubRadio(page, "Scans per slab", "4");
  await page.waitForFunction(
    () => {
      const m = window.lcmsMobility();
      return !m.pending && m.scanIds.length === 1 && m.group === 4;
    },
    undefined,
    { timeout: 5_000 },
  );

  // I6.4: Dragging in #mobgl rotates only the mobility camera (main camera pose unchanged)
  const mainPoseBefore = await page.evaluate(() => window.lcmsCamPose());
  const mobCamBefore = await page.evaluate(() => window.lcmsMobilityCamera());
  const mobGlBox = (await page.locator("#mobgl").boundingBox())!;
  const cx = mobGlBox.x + mobGlBox.width * 0.5;
  const cy = mobGlBox.y + mobGlBox.height * 0.65;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 90, cy - 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const mainPoseAfter = await page.evaluate(() => window.lcmsCamPose());
  const mobCamAfter = await page.evaluate(() => window.lcmsMobilityCamera());
  expect(mainPoseAfter).toEqual(mainPoseBefore);
  expect(mobCamAfter.azimuth).not.toBe(mobCamBefore.azimuth);
  expect(mobCamAfter.elevation).not.toBe(mobCamBefore.elevation);

  // Reset view restores the mobility camera fit so hover readout & bottom-30% screenshot are framed cleanly
  await page.click('.menu-top:has-text("View")');
  await page.locator(".menu-popup").nth(0).locator('.menu-row:has-text("Reset view")').click();
  await expect(page.locator(".menu-popup")).toHaveCount(0);
  await waitMobilityReady(page, 5_000);

  // I6.5: Hovering #mobgl over the data shows text starting `m/z ` in #mobreadout
  const peakPx = await page.evaluate(() => window.lcmsMobilityPeakPixel());
  expect(peakPx).not.toBeNull();
  const mobBoxNow = (await page.locator("#mobgl").boundingBox())!;
  await page.mouse.move(mobBoxNow.x + peakPx![0], mobBoxNow.y + peakPx![1]);
  await expect(page.locator("#mobreadout")).toHaveText(/^m\/z /, { timeout: 5_000 });
  await expect(page.locator("#mobreadout")).toContainText("1/K0");
  await expect(page.locator("#mobreadout")).toContainText("intensity");

  // Leaving #mobgl clears #mobreadout
  await page.mouse.move(10, 10);
  await expect(page.locator("#mobreadout")).toHaveText("");

  // I6.6: Turning prefetch off and moving one frame: request completes (`pending` false afterwards)
  await toggleIonMobilityCheck(page, "Prefetch neighbouring frames");
  const curRow = (await page.evaluate(() => window.lcmsMobility())).scanIds[0];
  const nextRow = curRow + 1;
  await page.evaluate((r) => {
    const rt = window.lcmsState.file!.scans.rt[r];
    window.lcmsState.target = { ...window.lcmsState.target, rt };
    window.lcmsSaveSettings({});
  }, nextRow);
  await page.waitForFunction(
    (r) => {
      const m = window.lcmsMobility();
      return !m.pending && m.scanIds.length === 1 && m.scanIds[0] === r;
    },
    nextRow,
    { timeout: 5_000 },
  );
  const mNoPrefetch = await page.evaluate(() => window.lcmsMobility());
  expect(mNoPrefetch.pending).toBe(false);
  expect(mNoPrefetch.scanIds).toEqual([nextRow]);

  // Save the 4th screenshot: bottom 30 %
  await page.evaluate(() => {
    window.lcmsSaveSettings({ mobilitySide: "bottom", mobilityFrac: 0.3 });
  });
  await page.click('.menu-top:has-text("View")');
  await page.locator(".menu-popup").nth(0).locator('.menu-row:has-text("Reset view")').click();
  await expect(page.locator(".menu-popup")).toHaveCount(0);
  await waitMainStreamed(page);
  await waitMobilityReady(page, 5_000);
  await page.evaluate(() => {
    window.lcmsSaveSettings({});
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${OUT_DIR}/mobility-bottom-30.png` });
  expect(existsSync(dirname(`${OUT_DIR}/mobility-bottom-30.png`))).toBe(true);
});

test("@slow real timsTOF DIA run: fetch and build timing across 5 frames", async ({ page }) => {
  test.skip(
    !existsSync(REAL_DIA_FIXTURE),
    "real fixture viewer/public/fixtures/timstof_dia.lcms not present",
  );
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/?url=/fixtures/timstof_dia.lcms");
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 120_000 });
  await waitMobilityReady(page, 60_000);

  const totalScans = await page.evaluate(() => window.lcmsState.file!.scans.scanCount);
  const targets = [100, 800, 1600, 2400, 3200].map((i) => Math.min(i, totalScans - 1));
  const samples: { scanId: number; nPoints: number; fetchMs: number; buildMs: number }[] = [];

  for (const row of targets) {
    await page.evaluate((r) => {
      const rt = window.lcmsState.file!.scans.rt[r];
      window.lcmsState.target = { ...window.lcmsState.target, rt };
      window.lcmsSaveSettings({});
    }, row);
    await page.waitForFunction(
      (r) => {
        const m = window.lcmsMobility();
        return !m.pending && m.scanIds.length === 1 && m.scanIds[0] === r;
      },
      row,
      { timeout: 30_000 },
    );
    const m = await page.evaluate(() => window.lcmsMobility());
    expect(m.nPoints).toBeGreaterThan(0);
    expect(m.nonBackgroundFrac).toBeGreaterThan(0.005);
    samples.push({
      scanId: row,
      nPoints: m.nPoints,
      fetchMs: Number(m.lastFetchMs.toFixed(2)),
      buildMs: Number(m.lastBuildMs.toFixed(2)),
    });
  }

  const fetchSorted = samples.map((s) => s.fetchMs).sort((a, b) => a - b);
  const buildSorted = samples.map((s) => s.buildMs).sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  console.log(
    `timstof_dia mobility 5-frame timing: ${JSON.stringify(samples)} ` +
      `(median fetchMs=${fetchSorted[mid]} ms, median buildMs=${buildSorted[mid]} ms)`,
  );
});
