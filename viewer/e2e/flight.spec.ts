import { expect, test, type Page } from "@playwright/test";

/** Secret flight mode: loaded only on the secret word; flies, lands, crashes; Esc restores the view. */

type FlightState = {
  craft: string;
  mode: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  grounded: boolean;
  crashes: number;
  landings: number;
  span: number;
};

const flightState = (page: Page): Promise<FlightState | null> =>
  page.evaluate(() => {
    const f = (window as unknown as { lcmsFlight?: () => FlightState }).lcmsFlight;
    return f ? f() : null;
  });

async function hold(page: Page, key: string, ms: number): Promise<void> {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
}

async function openDemo(page: Page, errors: string[], requests: string[]): Promise<void> {
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => requests.push(r.url()));
  await page.goto("/?url=demo/small.lcms");
  await page.waitForFunction(() => window.lcmsCamPose() !== null);
  await page.waitForTimeout(500);
}

test("flight: not loaded until the secret word; flies; Esc restores the view", async ({ page }) => {
  test.setTimeout(1_200_000); // software GL on the test VM draws the low, close view at well under 1 fps
  const errors: string[] = [];
  const requests: string[] = [];
  await openDemo(page, errors, requests);
  expect(requests.some((u) => /flight/.test(u))).toBe(false);
  expect(await flightState(page)).toBeNull();

  const pose0 = await page.evaluate(() => window.lcmsCamPose());
  await page.keyboard.type("flyby");
  await page.waitForFunction(() => "lcmsFlight" in window);
  expect(requests.some((u) => /flight/.test(u))).toBe(true);
  await expect(page.locator("#flight-hud")).toBeVisible();

  const s0 = (await flightState(page))!;
  expect(s0.craft).toBe("plane");
  await page.waitForTimeout(800);
  const s1 = (await flightState(page))!;
  expect(Math.hypot(s1.x - s0.x, s1.z - s0.z)).toBeGreaterThan(0); // flying forward
  // the camera follows: the orbit target is no longer where it was
  const poseFly = await page.evaluate(() => window.lcmsCamPose());
  expect(poseFly!.mz !== pose0!.mz || poseFly!.rt !== pose0!.rt).toBe(true);

  // ArrowUp climbs; the orbit camera's own arrow-key pan does not take the key
  const yBefore = (await flightState(page))!.y;
  await hold(page, "ArrowUp", 500);
  expect((await flightState(page))!.y).toBeGreaterThan(yBefore);
  await page.keyboard.down("ArrowRight");
  await page.waitForFunction(() => (window as unknown as { lcmsFlight: () => { roll: number } }).lcmsFlight().roll > 0.1);
  await page.keyboard.up("ArrowRight"); // banked right

  // the mouse steers only while a button is held on the view: moving it left banks left.
  // (each move waits for a frame, seconds in software GL: a few long strokes)
  const view = (await page.locator("#gl").boundingBox())!;
  type W = { lcmsFlight: () => { roll: number } };
  const rollOf = (): Promise<number> => page.evaluate(() => (window as unknown as W).lcmsFlight().roll);
  const level = (): Promise<unknown> => page.waitForFunction(() => Math.abs((window as unknown as W).lcmsFlight().roll) < 0.05);
  const midY = view.y + view.height / 2;
  await level();
  await page.mouse.move(view.x + view.width - 20, midY);
  await page.mouse.move(view.x + 20, midY, { steps: 4 }); // not held: no effect
  expect(await rollOf()).toBeGreaterThan(-0.05);
  await page.mouse.move(view.x + view.width - 20, midY);
  await page.mouse.down();
  let banked = false;
  for (let i = 0; i < 6 && !banked; i++) {
    await page.mouse.move(view.x + view.width - 20 - (i + 1) * 120, midY, { steps: 3 });
    banked = (await rollOf()) < -0.1;
  }
  await page.mouse.up();
  expect(banked).toBe(true);
  await level();

  // N: time of day (blends over a couple of seconds); M: sound; T: smoke; K: clouds
  const st = (): Promise<Record<string, unknown>> =>
    page.evaluate(() => (window as unknown as { lcmsFlight: () => Record<string, unknown> }).lcmsFlight());
  expect((await st()).env).toBe("Sunset"); // flight starts at the setting sun
  await page.keyboard.press("n");
  expect((await st()).envTarget).toBe("Night");
  await page.waitForFunction(() => (window as unknown as { lcmsFlight: () => { env: string } }).lcmsFlight().env === "Night");
  const sound0 = (await st()).sound;
  expect(sound0).not.toBeNull(); // Web Audio is available in Chromium
  await page.keyboard.press("m");
  expect((await st()).sound).toBe(!sound0);
  await page.keyboard.press("m");
  const smoke0 = (await st()).smoke;
  await page.keyboard.press("t");
  expect((await st()).smoke).toBe(!smoke0);
  await page.keyboard.press("k");
  expect((await st()).clouds).toBe(false);
  await page.keyboard.press("k");
  expect((await st()).particles as number).toBeGreaterThan(0); // engine exhaust

  // V switches to the helicopter; - makes it smaller
  await page.keyboard.press("v");
  expect((await flightState(page))!.craft).toBe("heli");
  const span = (await flightState(page))!.span;
  await page.keyboard.press("-");
  expect((await flightState(page))!.span).toBeCloseTo(span * 0.8, 9);

  // Esc: everything removed, camera back where it was
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !("lcmsFlight" in window));
  await expect(page.locator("#flight-hud")).toHaveCount(0);
  await expect(page.locator("#flight-msg")).toHaveCount(0);
  await expect(page.locator("#flight-fog")).toHaveCount(0);
  const pose1 = await page.evaluate(() => window.lcmsCamPose());
  expect(pose1!.mz).toBeCloseTo(pose0!.mz, 6);
  expect(pose1!.rt).toBeCloseTo(pose0!.rt, 6);
  expect(pose1!.az).toBeCloseTo(pose0!.az, 6);
  expect(pose1!.el).toBeCloseTo(pose0!.el, 6);
  expect(pose1!.dMz).toBeCloseTo(pose0!.dMz, 6);

  // the viewer's own keys work again: an arrow pans the target
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  const pose2 = await page.evaluate(() => window.lcmsCamPose());
  expect(pose2!.mz).toBeGreaterThan(pose1!.mz);
  expect(errors).toEqual([]);
});

test("flight: the helicopter lands; a dive in the plane crashes and respawns", async ({ page }) => {
  test.setTimeout(1_200_000); // software GL on the test VM draws a low, close view at well under 1 fps
  const errors: string[] = [];
  await openDemo(page, errors, []);
  await page.keyboard.type("flyby");
  await page.waitForFunction(() => "lcmsFlight" in window);
  await page.keyboard.press("v"); // helicopter
  await page.keyboard.down("ArrowDown");
  await page.waitForFunction(
    () => (window as unknown as { lcmsFlight: () => FlightState }).lcmsFlight().grounded,
    null,
    { timeout: 400_000 },
  );
  await page.keyboard.up("ArrowDown");
  const landed = (await flightState(page))!;
  expect(landed.mode).toBe("fly");
  expect(landed.landings).toBe(1);
  expect(landed.crashes).toBe(0);

  // take off again, switch to the plane and dive into the ground
  await hold(page, "ArrowUp", 1500);
  await page.keyboard.press("v");
  await page.keyboard.down("ArrowDown");
  await page.waitForFunction(
    () =>
      (window as unknown as { lcmsFlight: () => FlightState }).lcmsFlight().mode === "crashed" &&
      (document.querySelector("#flight-msg")?.textContent ?? "").startsWith("Crashed into"),
    null,
    { timeout: 400_000 },
  );
  await page.keyboard.up("ArrowDown");
  expect((await flightState(page))!.crashes).toBe(1);
  // respawn after the wreck has burned
  await page.waitForFunction(
    () => (window as unknown as { lcmsFlight: () => FlightState }).lcmsFlight().mode === "fly",
    null,
    { timeout: 400_000 },
  );
  const s = (await flightState(page))!;
  expect(s.y).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("flight: the ring game - countdown, a ring, time up and retry, quit", async ({ page }) => {
  test.setTimeout(900_000); // software GL on the test VM: a frame every second or three
  const errors: string[] = [];
  await openDemo(page, errors, []);
  await page.keyboard.type("flyby");
  await page.waitForFunction(() => "lcmsFlight" in window);
  type G = { level: number; phase: string; next: number; rings: number; timeLeft: number; score: number } | null;
  const game = (): Promise<G> =>
    page.evaluate(() => (window as unknown as { lcmsFlight: () => { game: G } }).lcmsFlight().game);
  const waitPhase = (phase: string): Promise<unknown> =>
    page.waitForFunction(
      (p) => (window as unknown as { lcmsFlight: () => { game: { phase: string } | null } }).lcmsFlight().game?.phase === p,
      phase,
      { timeout: 400_000 },
    );
  expect(await game()).toBeNull();
  await page.keyboard.press("g");
  const g0 = (await game())!;
  expect(g0).toMatchObject({ level: 1, phase: "countdown", next: 0, timeLeft: 100, score: 0 });
  expect(g0.rings).toBe(7);
  await expect(page.locator("#flight-hud")).toContainText("LEVEL 1");
  // level 1 is bright daylight and dry: the sky fades to Day as the level starts
  await page.waitForFunction(() => (window as unknown as { lcmsFlight: () => { env: string } }).lcmsFlight().env === "Day", undefined, {
    timeout: 60_000,
  });
  const sky = await page.evaluate(() => (window as unknown as { lcmsFlight: () => { weather: string } }).lcmsFlight());
  expect(sky.weather).toBe("clear");
  await waitPhase("play");
  // through the first ring
  await page.evaluate(() =>
    (window as unknown as { lcmsFlightDebug: { placeBefore: (i: number, s: number) => void } }).lcmsFlightDebug.placeBefore(0, 1.5),
  );
  await page.waitForFunction(
    () => ((window as unknown as { lcmsFlight: () => { game: { next: number } } }).lcmsFlight().game.next ?? 0) >= 1,
    null,
    { timeout: 400_000 },
  );
  const g1 = (await game())!;
  expect(g1.score).toBe(100);
  expect(g1.timeLeft).toBeLessThan(100);
  // out of time: the level restarts with its score taken back
  await page.evaluate(() => (window as unknown as { lcmsFlightDebug: { setTime: (t: number) => void } }).lcmsFlightDebug.setTime(0.05));
  await waitPhase("timeup");
  await expect(page.locator("#flight-msg")).toContainText("Time up");
  await waitPhase("countdown");
  const g2 = (await game())!;
  expect(g2).toMatchObject({ level: 1, next: 0, timeLeft: 100, score: 0 });
  // G ends the game, flight goes on
  await page.keyboard.press("g");
  expect(await game()).toBeNull();
  expect(await page.evaluate(() => "lcmsFlight" in window)).toBe(true);
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});
