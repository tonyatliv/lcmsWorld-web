// PLAN_EMBED E0/E1: the standalone baseline snapshot.
//
// Records the menu bar (every top menu with its item labels), the landing page and the
// drop handler to e2e/fixtures/embed/standalone-menus.json. The first run writes the
// file (it is committed); every later run compares byte for byte, so any change to the
// standalone page from the embed work shows up here (PLAN_EMBED Part 1: the standalone
// viewer does not change).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const SNAPSHOT = fileURLToPath(new URL("./fixtures/embed/standalone-menus.json", import.meta.url));

interface MenuSnap {
  label: string;
  items: string[];
}

interface Baseline {
  menus: MenuSnap[];
  landingVisible: boolean;
  dropPrevented: boolean;
}

/** every top-level menu, opened in turn: its label and the labels of its direct items */
async function readMenus(page: Page): Promise<MenuSnap[]> {
  const tops = page.locator("#menubar .menu-top");
  const n = await tops.count();
  expect(n).toBeGreaterThan(0);
  const out: MenuSnap[] = [];
  for (let i = 0; i < n; i++) {
    const label = ((await tops.nth(i).textContent()) ?? "").trim();
    await tops.nth(i).click();
    const popup = page.locator(".menu-popup").first();
    await popup.waitFor({ state: "visible" });
    // the Help "Version <commit>, built <time>" row differs on every build: keep its place, not its text
    const items = (await popup.locator(".menu-row .menu-label").allTextContents()).map((s) =>
      s.trim().replace(/^Version .*/, "Version <build>"),
    );
    out.push({ label, items });
    await page.keyboard.press("Escape");
    await expect(page.locator(".menu-popup")).toHaveCount(0);
  }
  return out;
}

async function readFlags(page: Page): Promise<{ landingVisible: boolean; dropPrevented: boolean }> {
  return page.evaluate(() => {
    const landing = document.querySelector<HTMLElement>("#landing");
    const ev = new Event("drop", { bubbles: true, cancelable: true });
    document.dispatchEvent(ev); // the wireUi drop handler preventDefaults before looking at files
    return {
      landingVisible: !!landing && !landing.hidden && getComputedStyle(landing).display !== "none",
      dropPrevented: ev.defaultPrevented,
    };
  });
}

test("standalone baseline: menu bar, landing and drop match the committed snapshot", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#menubar .menu-top")).not.toHaveCount(0);
  const snap: Baseline = {
    menus: await readMenus(page),
    ...(await readFlags(page)),
  };
  const text = JSON.stringify(snap, null, 1) + "\n";
  if (!existsSync(SNAPSHOT)) {
    mkdirSync(dirname(SNAPSHOT), { recursive: true });
    writeFileSync(SNAPSHOT, text);
  }
  expect(readFileSync(SNAPSHOT, "utf8"), "the standalone page changed shape; see the diff").toBe(text);
});

// PLAN_EMBED E1: the embed chunk is fetched with ?embed=1 and never without it (3.1:
// a dynamic import, so standalone mode does not pay for it).
test("the embed chunk is requested only with embed=1", async ({ page }) => {
  const plain: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/embed/")) plain.push(r.url());
  });
  await page.goto("/");
  await expect(page.locator("#menubar .menu-top")).not.toHaveCount(0);
  await page.waitForTimeout(1500); // a late dynamic import would still arrive
  expect(plain).toEqual([]);

  const embedReq = page.waitForResponse((r) => r.url().includes("/embed/"), { timeout: 15_000 });
  const embed: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/embed/")) embed.push(r.url());
  });
  await page.goto("/?embed=1"); // no transport param and no fake webview: start() then
  // logs the refusal — the chunk request itself is what this test checks
  await embedReq;
  expect(embed.length).toBeGreaterThan(0);
});
