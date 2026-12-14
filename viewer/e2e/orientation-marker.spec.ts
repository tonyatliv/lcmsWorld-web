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
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
}

test.describe("F5 orientation marker", () => {
  test("View > Show > Orientation marker hides and shows it", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    await expect(page.locator("#orient")).toBeVisible(); // on by default
    await toggleMenuItem(page, "Orientation marker");
    await expect(page.locator("#orient")).toBeHidden();
    await toggleMenuItem(page, "Orientation marker");
    await expect(page.locator("#orient")).toBeVisible();
  });

  test("the marker stays in place while the camera pans and zooms", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    const before = (await page.locator("#orient").boundingBox())!;
    const canvas = page.locator("#gl");
    const box = await canvas.boundingBox();
    // right-drag pan
    await page.mouse.move(box!.x + 500, box!.y + 350);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(box!.x + 560, box!.y + 380, { steps: 6 });
    await page.mouse.up({ button: "right" });
    // wheel zoom
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(400);
    const after = (await page.locator("#orient").boundingBox())!;
    expect(after.x).toBe(before.x);
    expect(after.y).toBe(before.y);
    expect(after.width).toBe(before.width);
    expect(after.height).toBe(before.height);
    // and it did react to the rotation-independent moves (target/zoom)
    expect(await page.evaluate(() => window.lcmsState.camera.distance)).toBeLessThan(3);
  });
});
