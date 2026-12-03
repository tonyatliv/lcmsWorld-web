// PLAN_EMBED E6: spectra to and from the host (`pointPicked`, `spectrumSelected`,
// `selectSpectrum`, `settings`). small_ms2.lcms: M2IX row 199 has native ID
// "controllerType=0 controllerNumber=1 scan=240" and row 399 "…scan=480" (the same
// ground truth as embed-annotations.spec.ts).
import { expect, test, type Page } from "@playwright/test";

interface SentMsg {
  type: string;
  re?: string;
  ok?: boolean;
  error?: string;
  rows?: number[];
  nativeIds?: string[];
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

/** the last message of a type sent from index `from` onwards, or null */
async function lastFrom(page: Page, from: number, type: string): Promise<SentMsg | null> {
  // (the __sent access is inlined: module-scope helpers do not cross into page.evaluate)
  const all = await page.evaluate(
    ([i, t]: [number, string]) =>
      (window as unknown as { __sent: SentMsg[] }).__sent.slice(i).filter((m) => m.type === t),
    [from, type],
  );
  return all.length ? all[all.length - 1] : null;
}

const sentLen = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent.length);

/** poll from the node side (expect.poll reads a stale window.lcmsState on these
 * fake-webview pages - see DECISIONS, PLAN_EMBED E5): resolve when fn(value) */
async function pollState<T>(page: Page, read: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await page.waitForTimeout(100);
  }
}

const ms2SelHas = (page: Page, row: number) =>
  pollState(page, () => page.evaluate(() => (window as unknown as { lcmsState: { ms2Sel: number[] } }).lcmsState.ms2Sel), (s) => s.includes(row));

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

test("a click on the surface reports pointPicked with the info panel's m/z and RT", async ({ page }) => {
  await embedded(page);
  await openFixture(page);
  await waitSettled(page);
  // find a point that picks data: the Cursor section of the info panel shows the
  // hover pick (fmtMz 5 dp; time as minutes, 3 dp), so scan around the centre
  const box = (await page.locator("#gl").boundingBox()) as { x: number; y: number; width: number; height: number };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const offsets = [
    [0, 0], [0, -40], [0, 40], [-60, 0], [60, 0], [-90, -60], [90, 60], [90, -60], [-90, 60],
  ];
  let shown: { dx: number; dy: number; mz: number; rtMin: number } | null = null;
  for (const [dx, dy] of offsets) {
    await page.mouse.move(cx + dx, cy + dy);
    const got = await pollState(
      page,
      () =>
        page.evaluate(() => {
          const rows = [...document.querySelectorAll("#ip-cursor .ip-row")].map((r) => [
            r.querySelector(".ip-key")?.textContent ?? "",
            r.querySelector(".ip-val")?.textContent ?? "",
          ]);
          const mz = rows.find(([k]) => k === "m/z")?.[1] ?? "";
          const tm = (rows.find(([k]) => k === "time")?.[1] ?? "").match(/^([\d.]+) min/);
          return { mz: /^\d/.test(mz) ? Number(mz) : null, rtMin: tm ? Number(tm[1]) : null };
        }),
      (v) => v.mz !== null && v.rtMin !== null,
      3000,
    );
    if (got.mz !== null && got.rtMin !== null) {
      shown = { dx, dy, mz: got.mz, rtMin: got.rtMin };
      break;
    }
  }
  expect(shown, "no candidate point picked data").not.toBeNull();
  const base = await sentLen(page);
  await page.mouse.click(cx + shown!.dx, cy + shown!.dy);
  const msg = await pollState(page, () => lastFrom(page, base, "pointPicked"), (m) => m !== null, 10_000);
  expect(msg, "no pointPicked after the click").not.toBeNull();
  // the same pick the panel shows: fmtMz keeps 5 decimals, the minutes line 3
  // (±0.0005 min = ±0.03 s); the point itself is identical (same doPick, same view)
  expect((msg as unknown as SentMsg).mz as number).toBeCloseTo(shown!.mz, 4);
  expect((msg as unknown as SentMsg).rt as number).toBeCloseTo(shown!.rtMin * 60, 1);
});

test("selectSpectrum selects by row and by native ID; unknown names give a named error", async ({ page }) => {
  await embedded(page);
  await send(page, { v: 1, type: "config", id: "cfg", ms2Pane: true });
  await openFixture(page);

  const base0 = await sentLen(page);
  const byRow = await send(page, { v: 1, type: "selectSpectrum", id: "s1", row: 199 });
  expect(byRow.ok).toBe(true);
  expect(byRow.row).toBe(199);
  const sel1 = await ms2SelHas(page, 199);
  expect(sel1).toContain(199);
  const ev1 = await pollState(page, () => lastFrom(page, base0, "spectrumSelected"), (m) => m !== null);
  expect((ev1 as unknown as SentMsg).rows).toEqual([199]);
  expect((ev1 as unknown as SentMsg).nativeIds).toEqual(["controllerType=0 controllerNumber=1 scan=240"]);

  const byId = await send(page, { v: 1, type: "selectSpectrum", id: "s2", nativeId: "controllerType=0 controllerNumber=1 scan=480" });
  expect(byId.ok).toBe(true);
  expect(byId.row).toBe(399);
  const sel2 = await pollState(page, () => page.evaluate(() => (window as unknown as { lcmsState: { ms2Sel: number[] } }).lcmsState.ms2Sel), (s) => s.includes(399));
  expect(sel2).toContain(399);

  const badRow = await send(page, { v: 1, type: "selectSpectrum", id: "s3", row: 999999 });
  expect(badRow.ok).toBe(false);
  expect(badRow.error).toContain("999999");
  const badId = await send(page, { v: 1, type: "selectSpectrum", id: "s4", nativeId: "no such id" });
  expect(badId.ok).toBe(false);
  expect(badId.error).toContain("no such id");

  // field rules: exactly one selector, and a whole row >= 0
  const none = await send(page, { v: 1, type: "selectSpectrum", id: "s5" });
  expect(none.ok).toBe(false);
  expect(none.error).toContain("exactly one");
  const neg = await send(page, { v: 1, type: "selectSpectrum", id: "s6", row: -2 });
  expect(neg.ok).toBe(false);
  expect(neg.error).toContain("whole number");
});

test("[ and ] step the MS2 selection and report spectrumSelected with rows and native IDs", async ({ page }) => {
  await embedded(page);
  await send(page, { v: 1, type: "config", id: "cfg", ms2Pane: true });
  await openFixture(page);
  const r = await send(page, { v: 1, type: "selectSpectrum", id: "s1", row: 199 });
  expect(r.ok).toBe(true);
  await pollState(page, () => page.evaluate(() => (window as unknown as { lcmsState: { ms2Sel: number[] } }).lcmsState.ms2Sel), (s) => s.includes(199));
  // count only events after this point (in place - the postMessage closure keeps
  // pushing into this array, see embed-nav.spec.ts)
  const base = await sentLen(page);
  await page.keyboard.press("[");
  const back = await pollState(page, () => lastFrom(page, base, "spectrumSelected"), (m) => m !== null && m.rows?.[0] !== 199, 10_000);
  expect(back, "[ produced no spectrumSelected").not.toBeNull();
  const rowsB = (back as unknown as SentMsg).rows ?? [];
  const idsB = (back as unknown as SentMsg).nativeIds ?? [];
  expect(rowsB.length).toBe(1);
  const rowB = rowsB[0];
  expect(rowB).not.toBe(199);
  expect(idsB.length).toBe(1);
  expect(idsB[0]).not.toBe("");
  // the native ID the message reported is the one selectSpectrum resolves back
  const rt = await send(page, { v: 1, type: "selectSpectrum", id: "s2", nativeId: idsB[0] });
  expect(rt.ok).toBe(true);
  expect(rt.row).toBe(rowB);
  await page.keyboard.press("]");
  const fwd = await pollState(
    page,
    () => lastFrom(page, base, "spectrumSelected"),
    (m) => m !== null && (m.rows?.length ?? 0) > 0 && m.rows?.[0] === 199,
    10_000,
  );
  expect(fwd, "] did not step back to row 199").not.toBeNull();
});

test("settings are applied and saved under the embed key; bad keys are refused", async ({ page }) => {
  await embedded(page);
  await openFixture(page);
  const st = await send(page, {
    v: 1,
    type: "settings",
    id: "set1",
    showGridLines: false,
    background: "#101418",
    resolution: "low",
  });
  expect(st.ok).toBe(true);
  expect([...(st.applied as string[])].sort()).toEqual(["background", "resolution", "showGridLines"]);
  // applied: "low" is 0.6 canvas pixels per CSS pixel (resolutionOf), the default
  // "auto" on this desktop-like page is 1; the subscriber resizes the canvas
  const ratio = await pollState(
    page,
    () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>("#gl")!;
        return c.clientWidth ? c.width / c.clientWidth : 0;
      }),
    (v) => v > 0 && Math.abs(v - 0.6) < 0.06,
    5000,
  );
  expect(ratio).toBeGreaterThan(0.54);
  expect(ratio).toBeLessThan(0.66);
  // saved under the embed key, and standalone's key untouched
  const keys = await page.evaluate(() => ({
    embed: JSON.parse(localStorage.getItem("lcmsworld.embed.settings") ?? "null") as Record<string, unknown> | null,
    standalone: localStorage.getItem("lcmsworld.settings"),
  }));
  expect(keys.embed).not.toBeNull();
  expect(keys.embed!.showGridLines).toBe(false);
  expect(keys.embed!.background).toBe("#101418");
  expect(keys.embed!.resolution).toBe("low");
  expect(keys.standalone, "embedded settings leaked into the standalone key").toBeNull();
  // refused: a key off the allow-list, a wrong value, and no key at all
  const bogus = await send(page, { v: 1, type: "settings", id: "set2", bogus: true });
  expect(bogus.ok).toBe(false);
  expect(bogus.error).toContain("bogus");
  const wrong = await send(page, { v: 1, type: "settings", id: "set3", resolution: "huge" });
  expect(wrong.ok).toBe(false);
  expect(wrong.error).toContain("resolution");
  const empty = await send(page, { v: 1, type: "settings", id: "set4" });
  expect(empty.ok).toBe(false);
  expect(empty.error).toContain("no allowed key");
});
