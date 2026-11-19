// L4 (PLAN_CAMERA): linked cameras across two (then three) windows.
// small.lcms in A, small_ms2.lcms in B: same m/z range, different RT range,
// so every move used here stays inside both files' clamp ranges.
import { expect, test, type Page } from "@playwright/test";

interface Pose {
  mz: number;
  rt: number;
  az: number;
  el: number;
  dMz: number;
}

const rel = (x: number, y: number): boolean =>
  Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));

const ang = (x: number, y: number): boolean => {
  let d = (x - y) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d) <= 1e-9;
};

const posesClose = (a: Pose | null, b: Pose | null): boolean =>
  !!a && !!b && rel(a.mz, b.mz) && rel(a.rt, b.rt) && ang(a.az, b.az) && ang(a.el, b.el) && rel(a.dMz, b.dMz);

const pose = async (p: Page): Promise<Pose | null> => p.evaluate(() => window.lcmsCamPose());

async function openFile(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForFunction(() => window.lcmsState.file !== null, undefined, { timeout: 60_000 });
}

async function tickLink(page: Page): Promise<void> {
  await page.click('.menu-top:has-text("View")');
  await page.click('.menu-row:has-text("Link cameras across windows")');
  await page.keyboard.press("Escape");
}

async function drag(
  page: Page,
  dx: number,
  dy: number,
  opts: { button?: "left" | "right"; alt?: boolean } = {},
): Promise<void> {
  // only the foreground page gets requestAnimationFrame frames; the camera
  // smoothing and zoom animation (and therefore frame() posting) run there,
  // while receivers apply messages synchronously
  await page.bringToFront();
  const b = await page.locator("#gl").boundingBox();
  if (!b) throw new Error("no #gl box");
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const button = opts.button ?? "left";
  if (opts.alt) await page.keyboard.down("Alt");
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button });
  await page.mouse.move(cx + dx, cy + dy, { steps: 6 });
  await page.mouse.up({ button });
  if (opts.alt) await page.keyboard.up("Alt");
  await page.waitForTimeout(300); // let the frames post and the receiver apply
}

async function posePosts(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { camPosePosts: number }).camPosePosts);
}

/** wait for the wheel-zoom animation to finish (OrbitCamera.stepZoom snaps when done);
 * swiftshader renders frames slowly on this VM, so allow for a long animation */
async function settleZoom(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const c = window.lcmsState.camera;
      return Math.abs(c.distance - c.distanceTarget) < c.distanceTarget * 1e-6;
    },
    undefined,
    { timeout: 40_000 },
  );
}

test("linked cameras across windows", async ({ browser }) => {
  test.setTimeout(300_000);
  // a modest viewport keeps two live WebGL pages renderable under swiftshader:
  // at full size the background page's BeginFrames are starved and its RAF
  // (hence stepZoom and frame() posting) stalls
  const context = await browser.newContext({
    baseURL: "http://localhost:5173",
    viewport: { width: 640, height: 480 },
  });
  // L4 step 6 hook: count "pose" messages posted per page
  await context.addInitScript(() => {
    const w = window as unknown as { camPosePosts: number };
    w.camPosePosts = 0;
    const proto = BroadcastChannel.prototype;
    const orig = proto.postMessage;
    proto.postMessage = function (this: BroadcastChannel, msg: unknown): void {
      const m = msg as { v?: unknown; t?: unknown } | null;
      if (this.name === "lcmsworld-camera-v1" && m && m.v === 1 && m.t === "pose") w.camPosePosts += 1;
      orig.call(this, msg);
    };
  });
  const a = await context.newPage();
  const b = await context.newPage();
  await openFile(a, "/?url=/fixtures/small.lcms");
  await openFile(b, "/?url=/fixtures/small_ms2.lcms");

  // --- 1. tick in A links B: menu ticked, #cam-link visible, B == A's pose.
  // Move A's target into the overlap of both files' RT ranges first (A's
  // default centre is past small_ms2's rt_max, where B's clamp would
  // legitimately change the pose): six arrow-key pans (2 % of the span each)
  // are real camera input.
  for (let i = 0; i < 6; i++) await a.keyboard.press("ArrowUp");
  await a.bringToFront(); // let A's frames settle before ticking
  await a.waitForTimeout(300);
  await tickLink(a);
  await a.click('.menu-top:has-text("View")');
  await expect(a.locator('.menu-row:has-text("Link cameras across windows")')).toHaveAttribute("aria-checked", "true");
  await a.keyboard.press("Escape");
  await b.click('.menu-top:has-text("View")');
  await expect(b.locator('.menu-row:has-text("Link cameras across windows")')).toHaveAttribute("aria-checked", "true");
  await b.keyboard.press("Escape");
  await expect(a.locator("#cam-link")).toBeVisible();
  await expect(b.locator("#cam-link")).toBeVisible();
  await expect(a.locator("#cam-link")).toHaveText("linked");
  const pa0 = await pose(a);
  expect(pa0).not.toBeNull();
  await expect.poll(async () => posesClose(pa0, await pose(b)), { timeout: 5_000 }).toBe(true);

  // --- 2. pan, rotate and wheel in A; B follows.
  // (Drag sizes are chosen so every pose stays inside both files' clamp ranges:
  // small_ms2's RT range is 2.4x shorter than small's, so RT pans are ~2.4x
  // larger in data units for B.)
  await drag(a, 20, 0, { button: "right" }); // pan along m/z
  await expect.poll(async () => posesClose(await pose(a), await pose(b)), { timeout: 10_000 }).toBe(true);
  await drag(a, 20, 25, { button: "left" }); // rotate
  await expect.poll(async () => posesClose(await pose(a), await pose(b)), { timeout: 10_000 }).toBe(true);
  await a.bringToFront();
  await a.mouse.wheel(0, -120); // animated zoom: B's dMz catches up
  await settleZoom(a);
  await expect.poll(async () => posesClose(await pose(a), await pose(b)), { timeout: 20_000 }).toBe(true);

  // --- 3. Alt+right-drag in B moves only B; later shared moves keep the offset.
  const pa1 = await pose(a);
  const bPostsBefore = await posePosts(b);
  await drag(b, -20, 0, { button: "right", alt: true }); // along m/z, away from B's rt edge
  expect(posesClose(pa1, await pose(a))).toBe(true); // A unchanged
  const offB = await b.evaluate(() => window.lcmsCamLink()?.offset ?? null);
  expect(offB).not.toBeNull();
  expect(Math.abs(offB!.mz) + Math.abs(offB!.rt)).toBeGreaterThan(1);
  await expect(b.locator("#cam-link")).toHaveText("linked (offset)");
  expect(await posePosts(b)).toBe(bPostsBefore); // an Alt move posts nothing
  await drag(a, -20, 0, { button: "right" }); // further shared pan in A
  await expect
    .poll(
      async () => {
        const pa3 = await pose(a);
        const pb3 = await pose(b);
        return pa3 !== null && pb3 !== null && rel(pb3.mz, pa3.mz + offB!.mz) && rel(pb3.rt, pa3.rt + offB!.rt);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  expect(await posePosts(b)).toBe(bPostsBefore); // B still posts nothing

  // --- 4. a third page opened later joins with the shared pose.
  const c = await context.newPage();
  await openFile(c, "/?url=/fixtures/small.lcms");
  await expect(c.locator("#cam-link")).toBeVisible();
  await expect.poll(async () => posesClose(await pose(a), await pose(c)), { timeout: 10_000 }).toBe(true);

  // --- 5. untick in B: all unlink; a pan in A leaves B unchanged.
  await tickLink(b); // untick (the item is currently on)
  for (const p of [a, b, c]) {
    await expect
      .poll(async () => (await p.evaluate(() => window.lcmsCamLink()?.locked ?? false)) === false, { timeout: 5_000 })
      .toBe(true);
    const off = await p.evaluate(() => window.lcmsCamLink()?.offset ?? null);
    expect(off !== null && Object.values(off).some((v) => v !== 0)).toBe(false);
    await expect(p.locator("#cam-link")).toBeHidden();
  }
  const pb4 = await pose(b);
  await drag(a, -30, 0, { button: "right" }); // toward lower RT: keeps both files' ranges
  await b.waitForTimeout(500);
  expect(posesClose(pb4, await pose(b))).toBe(true);

  // --- 6. all linked, ten idle seconds: no "pose" message posted anywhere.
  await tickLink(a); // re-link from A
  try {
    await expect.poll(async () => posesClose(await pose(a), await pose(b)), { timeout: 10_000 }).toBe(true);
  } catch (e) {
    console.log(
      "STEP6 FAIL:",
      JSON.stringify({
        pa: await pose(a),
        pb: await pose(b),
        la: await a.evaluate(() => window.lcmsCamLink()),
        lb: await b.evaluate(() => window.lcmsCamLink()),
        lc: await c.evaluate(() => window.lcmsCamLink()),
      }),
    );
    throw e;
  }
  await expect.poll(async () => posesClose(await pose(a), await pose(c)), { timeout: 10_000 }).toBe(true);
  const before = [await posePosts(a), await posePosts(b), await posePosts(c)];
  await a.waitForTimeout(10_000);
  const after = [await posePosts(a), await posePosts(b), await posePosts(c)];
  expect(after).toEqual(before);

  await context.close();
});
