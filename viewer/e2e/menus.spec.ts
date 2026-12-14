import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";

const fixture = new URL("../public/fixtures/small.lcms", import.meta.url);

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

async function centerPixel(page: import("@playwright/test").Page): Promise<[number, number, number]> {
  const box = await page.locator("#gl").boundingBox();
  const shot = await page.screenshot({
    clip: { x: box!.x + box!.width / 2 - 1, y: box!.y + box!.height / 2 - 1, width: 2, height: 2 },
  });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(1, 1, 1, 1).data;
    return [d[0], d[1], d[2]];
  }, shot.toString("base64"));
}

function near(hex: string, px: [number, number, number]): boolean {
  const n = parseInt(hex.slice(1), 16);
  const want: [number, number, number] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return px.every((v, i) => Math.abs(v - want[i]) <= 2);
}

test("each top-level menu opens and closes by click and by Esc", async ({ page }) => {
  await page.goto("/");
  for (const label of ["File", "View", "Help"]) {
    await page.click(`.menu-top:has-text("${label}")`);
    await expect(page.locator(".menu-popup")).toBeVisible();
    // ARIA: the popup is a menu, its rows are menuitems
    await expect(page.locator('.menu-popup[role="menu"] .menu-row[role="menuitem"]').first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".menu-popup")).toHaveCount(0);
  }
  // click outside also closes
  await page.click('.menu-top:has-text("File")');
  await expect(page.locator(".menu-popup")).toBeVisible();
  await page.mouse.click(700, 500);
  await expect(page.locator(".menu-popup")).toHaveCount(0);
});

test("View > Both views > Uniform lighting toggles lcmsUi.flatLighting", async ({ page }) => {
  await page.goto("/?url=/fixtures/small.lcms");
  await waitStreamed(page);
  const before = await page.evaluate(() => window.lcmsUi.flatLighting);
  await page.click('.menu-top:has-text("View")');
  await page.locator(".menu-popup").last().locator('.menu-row:has-text("Both views")').hover();
  await page.click('.menu-row[role="menuitemcheckbox"]:has-text("Uniform lighting")');
  const after = await page.evaluate(() => window.lcmsUi.flatLighting);
  expect(after).toBe(!before);
  await page.keyboard.press("Escape");
});

test("background presets paint the empty canvas and persist across reload", async ({ page }) => {
  test.skip(!existsSync(fixture), "fixture missing");
  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto("/");
  for (const hex of ["#ffffff", "#788390", "#14161a"]) {
    const label = { "#ffffff": "White", "#788390": "Slate", "#14161a": "Dark" }[hex]!;
    await page.click('.menu-top:has-text("View")');
    await page.locator(".menu-popup").last().locator('.menu-row:has-text("Both views")').hover();
    await page.click('.menu-row:has-text("Background colour")');
    await page.locator(".menu-popup").last().locator(`.menu-row:has-text("${label}")`).click();
    // close the menu first: the popup overlaps the sampled canvas centre, and its
    // hovered row would colour the pixel (an added View-menu row shifted the submenu
    // geometry; M4). The assertions - the canvas itself painted, then persisted - are unchanged.
    await page.keyboard.press("Escape");
    await page.waitForTimeout(350); // at least one cleared frame
    const px = await centerPixel(page);
    expect(near(hex, px), `${hex} -> ${px}`).toBe(true);
  }
  await page.reload();
  await page.waitForTimeout(350);
  const px = await centerPixel(page);
  expect(near("#14161a", px), `persisted: ${px}`).toBe(true);
});

test("Properties shows the scan count", async ({ page }) => {
  test.skip(!existsSync(fixture), "fixture missing");
  await page.goto("/?url=/fixtures/small.lcms");
  await waitStreamed(page);
  await page.click('.menu-top:has-text("File")');
  await page.click('.menu-row:has-text("Properties")');
  await expect(page.locator(".dialog pre")).toContainText("scans ");
  await page.keyboard.press("Escape");
});

test("the canvas fills the window at 1280x720 and after a resize to 900x600", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await page.waitForTimeout(300);
  // F3: the information panel (default on) takes part of the width; the canvas
  // must fill the rest of the stage, not the whole viewport.
  const stage = page.locator("#stage");
  let sb = await stage.boundingBox();
  let box = await page.locator("#gl").boundingBox();
  expect(Math.abs(box!.width - sb!.width)).toBeLessThanOrEqual(2); // canvas fills the stage (panel is a sibling)
  expect(box!.height).toBeGreaterThan(620);
  expect(box!.height).toBeLessThan(720);
  await page.setViewportSize({ width: 900, height: 600 });
  await page.waitForTimeout(300);
  sb = await stage.boundingBox();
  box = await page.locator("#gl").boundingBox();
  expect(Math.abs(box!.width - sb!.width)).toBeLessThanOrEqual(2);
  expect(box!.height).toBeGreaterThan(500);
  expect(box!.height).toBeLessThan(600);
});
