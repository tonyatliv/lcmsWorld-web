// PLAN_EMBED E3: the embedded page (3.2). Every "off" item of 3.2 is checked on a page
// loaded with ?embed=1 (fake webview2 carrier, as in embed-protocol.spec.ts): the menu
// trimming, the landing replacement, the absent drop/picker/flight/camera-link/OPFS/
// per-file-view machinery, the separate settings key, and the `config` switches.
import { expect, test, type Page } from "@playwright/test";

async function embeddedPage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const sent: unknown[] = [];
    const listeners: ((e: { data: unknown }) => void)[] = [];
    w.chrome = {
      webview: {
        postMessage: (m: unknown) => sent.push(JSON.parse(JSON.stringify(m))),
        addEventListener: (t: string, cb: (e: { data: unknown }) => void) => {
          if (t === "message") listeners.push(cb);
        },
      },
    };
    w.__sent = sent;
    w.__hostSend = (m: unknown) => listeners.forEach((cb) => cb({ data: m }));
    const Orig = w.BroadcastChannel as typeof BroadcastChannel | undefined;
    w.__bc = [] as string[];
    if (Orig !== undefined) {
      class Recording extends Orig {
        constructor(name: string) {
          super(name);
          (w.__bc as string[]).push(name);
        }
      }
      w.BroadcastChannel = Recording;
    }
  });
  await page.goto("/?embed=1");
  await page.waitForFunction(() => {
    const s = (window as unknown as { __sent: { type: string }[] }).__sent;
    return s.some((m) => m.type === "ready");
  });
}

async function send(page: Page, msg: Record<string, unknown>): Promise<Record<string, unknown>> {
  await page.evaluate((m) => {
    (window as unknown as { __hostSend: (m: unknown) => void }).__hostSend(m);
  }, msg);
  await page.waitForFunction(
    (id: string) => {
      const s = (window as unknown as { __sent: Record<string, unknown>[] }).__sent;
      return s.some((m) => m.type === "reply" && m.re === id);
    },
    msg.id as string,
    { timeout: 30_000 },
  );
  const all = await page.evaluate(() => (window as unknown as { __sent: Record<string, unknown>[] }).__sent);
  return all.filter((m) => m.type === "reply" && m.re === (msg.id as string))[0];
}

test("embedded page: trimmed menus, waiting landing, and nothing standalone is reachable", async ({ page }) => {
  const flightReqs: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/flight/")) flightReqs.push(r.url());
  });
  await embeddedPage(page);

  // menus: View, Annotations, Help only (no File, no Plugins)
  const tops = page.locator("#menubar .menu-top");
  expect(await tops.allTextContents()).toEqual(["View", "Annotations", "Help"]);
  // the Annotations menu carries no file loaders
  await tops.nth(1).click();
  const annItems = (await page.locator(".menu-popup .menu-row .menu-label").allTextContents()).map((s) => s.trim());
  expect(annItems).not.toContain("Load annotations…");
  expect(annItems).not.toContain("Load matching annotation files");
  await page.keyboard.press("Escape");
  // Help keeps About, which says embedded
  await tops.nth(2).click();
  await page.locator(".menu-row", { hasText: "About" }).first().click();
  await expect(page.locator(".dialog pre")).toContainText("inside another application");
  await page.locator(".dialog button", { hasText: "Close" }).first().click();

  // landing: one waiting line, no Open row
  await expect(page.locator("#landing")).toBeVisible();
  await expect(page.locator("#landing .drop")).toContainText("Waiting for data…");
  await expect(page.locator("#landing .row")).toBeHidden();

  // dropping an .mzML does nothing: nobody preventDefaults, nothing opens or builds
  const prevented = await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["not really mzML"], "fake.mzML", { type: "application/octet-stream" }));
    const ev = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt });
    document.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(prevented).toBe(false); // the standalone drop handler would have preventDefault'ed
  await page.waitForTimeout(800);
  await expect(page.locator("#landing")).toBeVisible();
  await expect(page.locator("#banner")).toBeHidden();

  // flight mode stays unreachable: the word is swallowed, the chunk never loads
  await page.keyboard.type("flyby");
  await page.waitForTimeout(1000);
  expect(flightReqs).toEqual([]);
  expect(await page.evaluate(() => "lcmsFlight" in window)).toBe(false);

  // linked cameras: no BroadcastChannel was ever constructed
  expect(await page.evaluate(() => (window as unknown as { __bc: string[] }).__bc)).toEqual([]);

  // the separate settings key: a config panel switch saves, and the standalone key is
  // not created (a fresh context started with empty localStorage)
  const reply = await send(page, { v: 1, type: "config", id: "k1", ms2Pane: true });
  expect(reply.ok).toBe(true);
  const keys = await page.evaluate(() => ({
    standalone: localStorage.getItem("lcmsworld.settings"),
    embed: localStorage.getItem("lcmsworld.embed.settings"),
    views: Object.keys(localStorage).filter((k) => k.startsWith("lcmsworld.view.")),
  }));
  expect(keys.standalone).toBeNull();
  expect(keys.embed).not.toBeNull();
  expect(keys.views).toEqual([]);

  // OPFS: no directory is created for the embedded copy
  const opfs = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    const names: string[] = [];
    for await (const [name] of dir.entries()) names.push(name);
    return names;
  });
  expect(opfs).toEqual([]);
});

test("embedded page: config hides the menu bar and the info panel, and shows them again", async ({ page }) => {
  await embeddedPage(page);

  expect(await send(page, { v: 1, type: "config", id: "m0", menus: "none" }).then((r) => r.ok)).toBe(true);
  await expect(page.locator("#menubar")).toBeHidden();
  await send(page, { v: 1, type: "config", id: "m1", menus: "view" });
  await expect(page.locator("#menubar")).toBeVisible();

  await expect(page.locator("#infopanel")).toBeVisible();
  await send(page, { v: 1, type: "config", id: "p0", infoPanel: false });
  await expect(page.locator("#infopanel")).toBeHidden();
  await send(page, { v: 1, type: "config", id: "p1", infoPanel: true });
  await expect(page.locator("#infopanel")).toBeVisible();

  // the panel switches answer ok before any data exists (the annotation panel has
  // nothing to show yet; open() is a no-op then, close() is safe; the real start
  // state lands with the host annotations in E5)
  expect((await send(page, { v: 1, type: "config", id: "p2", annotationPanel: true, ms2Pane: false })).ok).toBe(true);
  await expect(page.locator("#banner")).toBeHidden();
});
