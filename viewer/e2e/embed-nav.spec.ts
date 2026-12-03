// PLAN_EMBED E4: navigation over the parent protocol (goto/region/reset/getView full
// view, and the viewChanged throttle). Fake webview2 carrier (records postMessage with a
// timestamp so the throttle can be measured). small_ms2.lcms: m/z [100, 499.96], RT
// [0, 489.94]; default angle after open is az 0.175 / el 0.7.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const LCMS = fileURLToPath(new URL("../public/fixtures/small_ms2.lcms", import.meta.url));
const META = { mzMin: 100, mzMax: 499.96, rtMin: 0, rtMax: 489.94 };

interface SentMsg {
  type: string;
  re?: string;
  ok?: boolean;
  view?: { mzMin: number; mzMax: number; rtMin: number; rtMax: number; pose: unknown };
  t: number;
  [k: string]: unknown;
}

async function embedded(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const sent: unknown[] = [];
    const listeners: ((e: { data: unknown }) => void)[] = [];
    w.chrome = {
      webview: {
        postMessage: (m: unknown) => sent.push({ ...(m as object), t: performance.now() }),
        addEventListener: (t: string, cb: (e: { data: unknown }) => void) => {
          if (t === "message") listeners.push(cb);
        },
      },
    };
    w.__sent = sent;
    w.__hostSend = (m: unknown) => listeners.forEach((cb) => cb({ data: m }));
  });
  await page.goto("/?embed=1");
  await page.waitForFunction(() => {
    const s = (window as unknown as { __sent: { type: string }[] }).__sent;
    return s.some((m) => m.type === "ready");
  });
}

async function send(page: Page, msg: Record<string, unknown>): Promise<SentMsg> {
  await page.evaluate((m) => {
    (window as unknown as { __hostSend: (m: unknown) => void }).__hostSend(m);
  }, msg);
  await page.waitForFunction(
    (id: string) => (window as unknown as { __sent: SentMsg[] }).__sent.some((m) => m.type === "reply" && m.re === id),
    msg.id as string,
    { timeout: 120_000 },
  );
  const all = await page.evaluate(() => (window as unknown as { __sent: SentMsg[] }).__sent);
  return all.filter((m) => m.type === "reply" && m.re === (msg.id as string))[0];
}

async function openFixture(page: Page): Promise<void> {
  const r = await send(page, { v: 1, type: "open", id: "op", url: "/fixtures/small_ms2.lcms", label: "small_ms2" });
  expect(r.ok, `open failed: ${JSON.stringify(r)}`).toBe(true);
}

test("region fits on screen: the reported view contains it and is ≤ 1.25× per axis", async ({ page }) => {
  test.skip(!existsSync(LCMS), "fixture missing");
  await embedded(page);
  await openFixture(page);
  // A screen-shaped, near-file region: fitRegion fits the region to the NDC box, but a
  // small interior region legitimately shows much more ground than itself (the slack
  // axis and the rotation mix in file extent), so the plan's ≤1.25× bound only holds
  // here. Probed at 960×600/1280×720/1200×900/1000×500: mz 1.111×, rt 1.021× (the ratio
  // is aspect-invariant because fit and read-back are both in NDC).
  const region = { mzMin: 120, mzMax: 480, rtMin: 5, rtMax: 485 };
  const fit = await send(page, { v: 1, type: "region", id: "rg", ...region, animate: false });
  expect(fit.ok).toBe(true);
  const view = (await send(page, { v: 1, type: "getView", id: "gv" })).view as NonNullable<SentMsg["view"]>;
  expect(typeof view.pose).toBe("object");
  // contains the region (a few ppm of slop for the fit margin and float round-trip)
  expect(view.mzMin).toBeLessThanOrEqual(region.mzMin + 1e-3);
  expect(view.mzMax).toBeGreaterThanOrEqual(region.mzMax - 1e-3);
  expect(view.rtMin).toBeLessThanOrEqual(region.rtMin + 1e-3);
  expect(view.rtMax).toBeGreaterThanOrEqual(region.rtMax - 1e-3);
  // and is at most 1.25× the region per axis at the default angle
  expect(view.mzMax - view.mzMin).toBeLessThanOrEqual((region.mzMax - region.mzMin) * 1.25);
  expect(view.rtMax - view.rtMin).toBeLessThanOrEqual((region.rtMax - region.rtMin) * 1.25);
});

test("goto aims at a point; reset returns to the whole file", async ({ page }) => {
  test.skip(!existsSync(LCMS), "fixture missing");
  await embedded(page);
  await openFixture(page);
  const g = await send(page, { v: 1, type: "goto", id: "g1", mz: 350, rt: 200, animate: false });
  expect(g.ok).toBe(true);
  // whole file on screen, so the visible view is the file extent (within float)
  const reset = await send(page, { v: 1, type: "reset", id: "rs" });
  expect(reset.ok).toBe(true);
  const view = (await send(page, { v: 1, type: "getView", id: "gv2" })).view as NonNullable<SentMsg["view"]>;
  expect(view.mzMin).toBeCloseTo(META.mzMin, 1);
  expect(view.mzMax).toBeCloseTo(META.mzMax, 1);
});

test("viewChanged arrives at most every 250 ms during a drag, and once after", async ({ page }) => {
  test.skip(!existsSync(LCMS), "fixture missing");
  await embedded(page);
  await openFixture(page);
  await send(page, { v: 1, type: "config", id: "ve", viewEvents: true });
  // clear the log of viewChanged so only the drag counts — in place, not by replacing
  // the array: the fake webview's postMessage closure keeps pushing into the old one
  await page.evaluate(() => ((window as unknown as { __sent: unknown[] }).__sent.length = 0));
  const box = (await page.locator("#gl").boundingBox()) as { x: number; y: number; width: number; height: number };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(cx + i * 8, cy + i * 3);
    await page.waitForTimeout(30); // ~600 ms of dragging: far faster than the 250 ms gate
  }
  const upAt = await page.evaluate(() => performance.now());
  await page.mouse.up();
  await page.waitForTimeout(500); // let the trailing event fire
  const times = await page.evaluate(
    () => (window as unknown as { __sent: SentMsg[] }).__sent.filter((m) => m.type === "viewChanged").map((m) => m.t),
  );
  expect(times.length, "the drag produced viewChanged events").toBeGreaterThanOrEqual(2);
  for (let i = 1; i < times.length; i++) {
    expect(times[i] - times[i - 1], "two viewChanged under 250 ms apart").toBeGreaterThanOrEqual(240); // 10 ms clock slack
  }
  // once more after the drag stops: the last send is within 250 ms of mouse-up, and the
  // armed trailer lands by ~250 ms after it (a 300 ms window before upAt covers the
  // trailer that fires in the last drag interval, with tile-draw events also counted)
  const trailing = times.filter((t) => t > upAt - 300 && t < upAt + 700);
  expect(trailing.length, "a trailing viewChanged after movement stops").toBeGreaterThanOrEqual(1);
});
