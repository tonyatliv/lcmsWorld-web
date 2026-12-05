// User request 2026-12-05 (no plan stage): the embedded viewer reports the mouse
// hover (`pointerMoved`) and accepts a small chunk of host 3D data (`overlay3d`).
// small_ms2.lcms: m/z [100, 499.96], RT [0, 489.94].
import { expect, test, type Page } from "@playwright/test";

interface SentMsg {
  type: string;
  re?: string;
  ok?: boolean;
  error?: string;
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

async function send(page: Page, msg: Record<string, unknown>, timeoutMs = 120_000): Promise<SentMsg> {
  await page.evaluate((m) => {
    (window as unknown as { __hostSend: (m: unknown) => void }).__hostSend(m);
  }, msg);
  await page.waitForFunction(
    (id: string) => (window as unknown as { __sent: SentMsg[] }).__sent.some((m) => m.type === "reply" && m.re === id),
    msg.id as string,
    { timeout: timeoutMs },
  );
  const all = await page.evaluate(() => (window as unknown as { __sent: SentMsg[] }).__sent);
  return all.filter((m) => m.type === "reply" && m.re === (msg.id as string))[0];
}

async function openFixture(page: Page): Promise<void> {
  const r = await send(page, { v: 1, type: "open", id: "op", url: "/fixtures/small_ms2.lcms", label: "small_ms2" });
  expect(r.ok, `open failed: ${JSON.stringify(r)}`).toBe(true);
}

const sentLen = (page: Page) => page.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent.length);

/** the last message of a type sent from index `from` onwards, or null */
async function lastFrom(page: Page, from: number, type: string): Promise<SentMsg | null> {
  const all = await page.evaluate(
    ([i, t]: [number, string]) => (window as unknown as { __sent: SentMsg[] }).__sent.slice(i).filter((m) => m.type === t),
    [from, type],
  );
  return all.length ? all[all.length - 1] : null;
}

/** poll from the node side (expect.poll reads a stale window.lcmsState on these
 * fake-webview pages - see DECISIONS, PLAN_EMBED E5) */
async function pollState<T>(page: Page, read: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await page.waitForTimeout(100);
  }
}

async function waitSettled(page: Page): Promise<void> {
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 120; i++) {
    const st = await page.evaluate(
      () => (window as unknown as { lcmsStats: () => { inFlight: number; queued: number; draw: number } }).lcmsStats(),
    );
    if (st.inFlight === 0 && st.queued === 0 && st.draw > 0 && st.draw === prev) {
      if (++stable >= 3) return;
    } else {
      stable = 0;
    }
    prev = st.draw;
    await page.waitForTimeout(250);
  }
  throw new Error("tile streaming never settled");
}

/** the Cursor section of the info panel, as {mz, rtMin} or nulls */
const panelPick = (page: Page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll("#ip-cursor .ip-row")].map((r) => [
      r.querySelector(".ip-key")?.textContent ?? "",
      r.querySelector(".ip-val")?.textContent ?? "",
    ]);
    const mz = rows.find(([k]) => k === "m/z")?.[1] ?? "";
    const tm = (rows.find(([k]) => k === "time")?.[1] ?? "").match(/^([\d.]+) min/);
    return { mz: /^\d/.test(mz) ? Number(mz) : null, rtMin: tm ? Number(tm[1]) : null };
  });

test("hover reports pointerMoved with the panel's m/z and RT; leaving clears it", async ({ page }) => {
  await embedded(page);
  await openFixture(page);
  await waitSettled(page);
  // capabilities carry the new host types
  const caps = await page.evaluate(() => {
    const ready = (window as unknown as { __sent: SentMsg[] }).__sent.find((m) => m.type === "ready");
    return (ready?.capabilities as string[]) ?? [];
  });
  expect(caps).toContain("overlay3d");
  expect(caps).toContain("selectSpectrum");

  // find a point that picks data, as embed-spectra does for the click
  const box = (await page.locator("#gl").boundingBox()) as { x: number; y: number; width: number; height: number };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const offsets = [
    [0, 0], [0, -40], [0, 40], [-60, 0], [60, 0], [-90, -60], [90, 60], [90, -60], [-90, 60],
  ];
  const base = await sentLen(page);
  let shown: { dx: number; dy: number; mz: number; rtMin: number } | null = null;
  for (const [dx, dy] of offsets) {
    await page.mouse.move(cx + dx, cy + dy);
    const got = await pollState(page, () => panelPick(page), (v) => v.mz !== null && v.rtMin !== null, 3000);
    if (got.mz !== null && got.rtMin !== null) {
      shown = { dx, dy, mz: got.mz, rtMin: got.rtMin };
      break;
    }
  }
  expect(shown, "no candidate point picked data").not.toBeNull();
  // the pointer is still where the panel showed data; repeats of an unchanged hover are
  // not sent, so read the newest pointerMoved (the trailer brings the final position)
  const ex = cx + shown!.dx - box.x;
  const ey = cy + shown!.dy - box.y;
  const msg = await pollState(
    page,
    () => lastFrom(page, base, "pointerMoved"),
    (m) => m !== null && m.mz !== null && Math.abs((m.x as number) - ex) < 1 && Math.abs((m.y as number) - ey) < 1,
  );
  expect(msg, "no pointerMoved after the move").not.toBeNull();
  // the same pick the panel shows, and the pixels the mouse is at (canvas-relative)
  expect(msg!.mz as number).toBeCloseTo(shown!.mz, 4);
  expect(msg!.rt as number).toBeCloseTo(shown!.rtMin * 60, 1);
  expect(msg!.x as number).toBeCloseTo(ex, 0);
  expect(msg!.y as number).toBeCloseTo(ey, 0);
  // leaving the canvas clears the host's highlight
  await page.mouse.move(box.x + box.width / 2, box.y - 60); // over the menu bar, off #gl
  const gone = await pollState(
    page,
    () => lastFrom(page, base, "pointerMoved"),
    (m) => m !== null && m.mz === null && m.x === null,
    5000,
  );
  expect(gone, "pointerMoved(null) after leaving the canvas").not.toBeNull();
});

test("overlay3d draws the host's lines, replaces them, clears on empty, refuses bad shapes", async ({ page }) => {
  await embedded(page);
  await openFixture(page);
  const ink = () =>
    page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>("#overlay3d");
      if (!c) return -1;
      const ctx = c.getContext("2d");
      if (!ctx) return -1;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      return n;
    });
  const lines = [
    { points: [[150, 100, 0.5], [200, 150, 0.6], [250, 200, 0.4]], color: "#00ff88", width: 3 },
    { points: [[300, 300, 0.2]] },
  ];
  const r = await send(page, { v: 1, type: "overlay3d", id: "o1", lines });
  expect(r.ok).toBe(true);
  expect(r.lines).toBe(2);
  expect(r.points).toBe(4);
  // drawn on the overlay canvas (two rAF waits let the render land)
  await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))));
  const painted = await ink();
  expect(painted, "the overlay canvas has no ink").toBeGreaterThan(0);

  // a new message replaces the set
  const r2 = await send(page, { v: 1, type: "overlay3d", id: "o2", lines: [lines[0]] });
  expect(r2.ok).toBe(true);
  expect(r2.lines).toBe(1);
  await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))));
  expect(await ink()).toBeGreaterThan(0);

  // empty lines clear it
  const r3 = await send(page, { v: 1, type: "overlay3d", id: "o3", lines: [] });
  expect(r3.ok).toBe(true);
  await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))));
  expect(await ink(), "the overlay was not cleared").toBe(0);

  // bad shapes are refused with the field named, and change nothing
  const bad = await send(page, { v: 1, type: "overlay3d", id: "o4", lines: "nope" });
  expect(bad.ok).toBe(false);
  expect(bad.error).toContain("overlay3d.lines");
  const badPt = await send(page, { v: 1, type: "overlay3d", id: "o5", lines: [{ points: [[1, 2]] }] });
  expect(badPt.ok).toBe(false);
  expect(badPt.error).toContain("points[0]");
});
