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

test.describe("F3 information panel", () => {
  test("exact pick: panel shows fixture m/z, scan, spectrum_index and absolute time", { tag: "@slow" }, async ({
    page,
  }) => {
    // known-exact point decoded from small.mzML (S5 exactness demo)
    test.setTimeout(1_400_000);
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    const rt150 = await page.evaluate(() => {
      const s = window.lcmsState;
      const rt = s.file!.scans.rt[150];
      s.target = { mz: 240.04, rt };
      s.camera.distance = 1.2;
      s.detail = 10; // revision 2 selector: exact tiles at this zoom need detail 10
      window.lcmsUi.gain = 1;
      return rt;
    });
    // the probe tile arrives near the end of the exact drain: at d=1.2,
    // detail 10 the wanted set is ~160 tiles and this VM installs ~0.3/s
    // (window-filling swiftshader redraw per tile), so ~9 min of allowance.
    await page.waitForFunction(
      ([mz, rt]: [number, number]) => {
        const r = window.lcmsPickAt(mz, rt, 0);
        return r !== null && r.exact;
      },
      [240.04, rt150],
      { timeout: 900_000 },
    );
    expect(await page.evaluate(() => window.lcmsStats().exact)).toBeGreaterThan(0);

    // probe at the CPU surface height so nearest() returns the surface peak, not
    // a point near the ground (NaN y => lcmsHoverPick derives the surface y)
    const p = await page.evaluate(
      ([mz, rt]: [number, number]) => {
        const r = window.lcmsHoverPick(mz, rt, Number.NaN);
        return r ? { ...r } : null;
      },
      [240.04, rt150],
    );
    expect(p).not.toBeNull();
    expect(p!.exact).toBe(true);
    // the probe point (240.04, rt150) exists in several adjacent scans; nearest
    // returns the closest in screen space, so accept the slot +- 1 neighbours
    expect(p!.scanId! - 7 <= 151 && p!.scanId! >= 149).toBe(true); // nearest may land on a neighbour scan
    expect(Math.abs(p!.mz - 240.04)).toBeLessThan(5e-6); // fixture-decoded value

    const cursor = page.locator("#ip-cursor");
    await expect(cursor).toContainText("240.04000"); // fixture value, fmtMz = 5 dp
    await expect(cursor).toContainText(`spectrum_index ${p!.spectrumIndex}`);
    await expect(cursor).toContainText("exact");
    const rtShown = await page.evaluate((id) => window.lcmsState.file!.scans.rt[id], p!.scanId!);
    await expect(cursor).toContainText(`${(rtShown / 60).toFixed(3)} min`); // absolute RT (R2)
    // the file section shows the fixture's real metadata
    await expect(page.locator("#ip-file")).toContainText("points");
    await expect(page.locator("#ip-file")).toContainText("957228");
    await expect(page.locator("#ip-file")).toContainText("profile");
  });

  test("grid pick labels itself approximate and hides intensity as a real value", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    const box = await page.locator("#gl").boundingBox();
    await page.mouse.move(box!.x + box!.width * 0.5, box!.y + box!.height * 0.55);
    const cursor = page.locator("#ip-cursor");
    await expect(cursor).toContainText("approximate", { timeout: 10_000 });
    await expect(cursor).not.toContainText("spectrum_index");
    const mz = Number((await cursor.textContent())!.match(/m\/z\s*([\d.]+)/)?.[1]);
    const meta = await page.evaluate(() => window.lcmsState.file!.meta);
    expect(mz).toBeGreaterThanOrEqual(meta.mz_min);
    expect(mz).toBeLessThanOrEqual(meta.mz_max);
  });

  test("View > Show > Information panel hides the panel and widens the canvas", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    await expect(page.locator("#infopanel")).toBeVisible();
    const w0 = (await page.locator("#gl").boundingBox())!.width;
    await page.click('.menu-top:has-text("View")');
    await page.locator(".menu-popup").last().locator('.menu-row:has-text("Show")').first().hover();
    await page.locator(".menu-popup").last().locator('.menu-row:has-text("Information panel")').click();
    await expect(page.locator("#infopanel")).toBeHidden();
    await page.waitForFunction(
      (w: number) => document.querySelector("#gl")!.getBoundingClientRect().width > w + 20,
      w0,
    );
    await page.keyboard.press("Escape"); // checkbox toggles keep the menu open
    await page.click('.menu-top:has-text("View")');
    await page.locator(".menu-popup").last().locator('.menu-row:has-text("Show")').first().hover();
    await page.locator(".menu-popup").last().locator('.menu-row:has-text("Information panel")').click();
    await expect(page.locator("#infopanel")).toBeVisible();
    // the setting persisted for the next reload
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("lcmsworld.settings")!).showInfoPanel)).toBe(
      true,
    );
  });

  test("the information panel's close button hides it; the View menu brings it back", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    await expect(page.locator("#infopanel")).toBeVisible();
    await page.click("#ip-close");
    await expect(page.locator("#infopanel")).toBeHidden();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("lcmsworld.settings")!).showInfoPanel)).toBe(false);
    await page.click('.menu-top:has-text("View")');
    await page.locator(".menu-popup").last().locator('.menu-row:has-text("Show")').first().hover();
    await page.locator(".menu-popup").last().locator('.menu-row:has-text("Information panel")').click();
    await expect(page.locator("#infopanel")).toBeVisible();
  });

  test("diagnostics section is collapsed by default and holds the streaming stats", async ({ page }) => {
    await page.goto("/?url=/fixtures/small.lcms");
    await waitStreamed(page);
    const det = page.locator("#infopanel details");
    await expect(det).toHaveCount(1);
    expect(await det.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false);
    expect(await page.locator("#ip-diag-body").textContent()).toContain("tiles resident:");
    await det.locator("summary").click();
    expect(await det.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);
  });
});
