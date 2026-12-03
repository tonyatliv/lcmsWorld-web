// PLAN_EMBED E5: identifications from the host (3.7, `select`, `show`, annotationClicked).
// Compares a host-loaded set with the same rows loaded as a CSV file through today's
// parser, and checks the click/select/show round-trips plus the 200k-item load.
// small_ms2.lcms: m/z [100, 499.96], RT [0, 489.94]; the CSV's native IDs resolve to
// M2IX rows 0, 99, 199, 299, 399, 499 (read from the file with the viewer's own parser).
import { expect, test, type Page } from "@playwright/test";

// the rows of e2e/fixtures/embed/host_compare.csv, as host items (a9 is bad: a charge
// without seq/modDeltas - skipped and counted, never drawn); rt is seconds (3.7)
const ITEMS = [
  { annId: "a1", label: "KIDRIGLY", mz: 348.04, rt: 0.0, score: 99.9, accession: "SPOTA", spectrumId: "controllerType=0 controllerNumber=1 scan=2", charge: 2, seq: "KIDRIGLY", modDeltas: [] },
  { annId: "a2", label: "CANCERPEPK", mz: 348.6332, rt: 81.03, score: 90.0, accession: "SPOTB", spectrumId: "controllerType=0 controllerNumber=1 scan=120", charge: 2, seq: "CANCERPEPK", modDeltas: [] },
  { annId: "a3", label: "THIRDPEPTID", mz: 161.8827, rt: 159.28, score: 80.0, accession: "SPOTC", spectrumId: "controllerType=0 controllerNumber=1 scan=240", charge: 2, seq: "THIRDPEPTID", modDeltas: [] },
  { annId: "a4", label: "FIFTHPEPTIDE", mz: 161.3755, rt: 246.23, score: 70.0, accession: "SPOTD", spectrumId: "controllerType=0 controllerNumber=1 scan=360", charge: 2, seq: "FIFTHPEPTIDE", modDeltas: [] },
  { annId: "a5", label: "SEVENTHPEP", mz: 349.7628, rt: 327.56, score: 60.0, accession: "SPOTE", spectrumId: "controllerType=0 controllerNumber=1 scan=480", charge: 2, seq: "SEVENTHPEP", modDeltas: [] },
  { annId: "a6", label: "EIGHTPEPTIDE", mz: 348.1163, rt: 406.75, score: 50.0, accession: "SPOTF", spectrumId: "controllerType=0 controllerNumber=1 scan=600", charge: 2, seq: "EIGHTPEPTIDE", modDeltas: [] },
  { annId: "a7", label: "NINHYDRINPEP", mz: 200.0, rt: 100.0, score: 40.0, accession: "SPOTG", charge: 2, seq: "NINHYDRINPEP", modDeltas: [] },
  { annId: "a8", label: "FARAWAYPEPK", mz: 999.0, rt: 100.0, score: 10.0, accession: "SPOTH" },
];

interface SentMsg {
  type: string;
  re?: string;
  ok?: boolean;
  annId?: string;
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

/** the loaded set as plain comparable rows (the test hook window.lcmsState) */
function readRows(page: Page): Promise<{ label: string; mz: number; rt: number; score: number | null; accession: string; mods: string; charge: number | null; seq: string | null; md: string; sid: string | null; sidx: number | null }[]> {
  return page.evaluate(() =>
    (window as unknown as { lcmsState: { annotations: { set: { list: Record<string, unknown>[] } } } }).lcmsState.annotations!.set.list.map((a) => ({
      label: a.label as string,
      mz: a.mz as number,
      rt: a.rt as number,
      score: (a.score ?? null) as number | null,
      accession: a.accession as string,
      mods: a.mods as string,
      charge: (a.charge ?? null) as number | null,
      seq: (a.seq ?? null) as string | null,
      md: JSON.stringify(a.modDeltas ?? null),
      sid: (a.spectrumId ?? null) as string | null,
      sidx: (a.spectrumIndex ?? null) as number | null,
    })),
  );
}

const byLabelThenRt = (a: { label: string; rt: number }, b: { label: string; rt: number }) =>
  a.label < b.label ? -1 : a.label > b.label ? 1 : a.rt - b.rt;

test("host items draw exactly like the same rows loaded as a CSV file", async ({ page, browser }) => {
  // (a) today's path: ?url= + ?ann=, the CSV through the parser and placement
  await page.goto("/?url=/fixtures/small_ms2.lcms&ann=/e2e/fixtures/embed/host_compare.csv");
  await page.waitForFunction(() => {
    const st = (window as unknown as { lcmsState: { annotations: { set: { list: unknown[] } } | null } }).lcmsState;
    return st.annotations !== null && st.annotations.set.list.length === 7;
  }, undefined, { timeout: 120_000 });
  const csvRows = (await readRows(page)).sort(byLabelThenRt);

  // (b) the host path: the same data over the protocol, plus one bad item
  const page2 = await browser.newPage();
  await embedded(page2);
  await openFixture(page2);
  const bad = { annId: "a9", label: "BADCHARGE", mz: 150, rt: 50, charge: 2 };
  const reply = await send(page2, { v: 1, type: "annotations", id: "ann", items: [...ITEMS, bad] });
  expect(reply.ok).toBe(true);
  expect(reply.loaded).toBe(7);
  expect(reply.skipped).toBe(1);
  expect(reply.outside).toBe(1); // FARAWAYPEPK at m/z 999
  expect(reply.reasons).toEqual(["charge, seq and modDeltas must be given together (1)"]);
  const hostRows = (await readRows(page2)).sort(byLabelThenRt);
  expect(hostRows).toEqual(csvRows);
  expect(hostRows.length).toBe(7);
  // sanity on the compared fields: placement resolved the native IDs both times
  expect(hostRows.find((r) => r.label === "THIRDPEPTID")?.sidx).toBe(199);
  expect(hostRows.find((r) => r.label === "KIDRIGLY")?.seq).toBe("KIDRIGLY");
  await page2.close();
});

test("click reports annotationClicked; select flies and selects; show only hides the rest", async ({ page }) => {
  await embedded(page);
  await openFixture(page);
  await send(page, { v: 1, type: "config", id: "cfg", ms2Pane: true });
  const reply = await send(page, { v: 1, type: "annotations", id: "ann", items: ITEMS });
  expect(reply.ok).toBe(true);
  expect(reply.loaded).toBe(7);

  // clicking the drawn label reports the host's annId
  const label = page.locator("#annotations .ann-label", { hasText: "KIDRIGLY" }).first();
  await expect(label).toBeVisible();
  await label.click();
  await page.waitForFunction(() =>
    (window as unknown as { __sent: SentMsg[] }).__sent.some((m) => m.type === "annotationClicked" && m.annId === "a1"),
  );

  // select does what that click did, for another item: fly + select its spectrum
  const sel = await send(page, { v: 1, type: "select", id: "sel", annId: "a3" });
  expect(sel.ok).toBe(true);
  // wait from the node side with plain evaluates: expect.poll and waitForFunction
  // both observed a stale value at this point in this fake-webview page (Playwright
  // 1.65), while the direct reads below are the ones the rest of this suite trusts
  const selDeadline = Date.now() + 10_000;
  let selRows: number[];
  for (;;) {
    selRows = await page.evaluate(() => (window as unknown as { lcmsState: { ms2Sel: number[] } }).lcmsState.ms2Sel);
    if (selRows.includes(199) || Date.now() > selDeadline) break;
    await page.waitForTimeout(100);
  }
  expect(selRows, `ms2Sel was ${JSON.stringify(selRows)}`).toContain(199); // the M2IX row of scan=240
  const view = (await send(page, { v: 1, type: "getView", id: "gv" })).view as { pose: { mz: number; rt: number } };
  expect(view.pose.mz).toBeCloseTo(161.8827, 2);
  expect(view.pose.rt).toBeCloseTo(159.28, 2);

  // show with only leaves just those shown, as "Show only these" does
  const shownMap = () =>
    page.evaluate(() => {
      const ann = (window as unknown as { lcmsState: { annotations: { set: { list: { label: string }[]; shown: number[] } } } }).lcmsState.annotations!;
      const m: Record<string, number> = {};
      ann.set.list.forEach((a, i) => (m[a.label] = ann.set.shown[i]));
      return m;
    });
  const sh = await send(page, { v: 1, type: "show", id: "sh1", annIds: ["a1", "a2"], only: true });
  expect(sh.ok).toBe(true);
  expect(sh.applied).toBe(2);
  const only = await shownMap();
  expect(Object.entries(only).filter(([, v]) => v === 1).map(([k]) => k).sort()).toEqual(["CANCERPEPK", "KIDRIGLY"]);
  // and show without only turns one more on, leaving the rest as they were
  const sh2 = await send(page, { v: 1, type: "show", id: "sh2", annIds: ["a3", "zz"], only: false });
  expect(sh2.applied).toBe(1);
  expect(sh2.notFound).toBe(1);
  const after = await shownMap();
  expect(after["THIRDPEPTID"]).toBe(1);
  expect(after["NINHYDRINPEP"]).toBe(0);
});

test("200,000 host items load with no long task over 200 ms", async ({ page }) => {
  await embedded(page);
  await openFixture(page);
  const out = await page.evaluate(async () => {
    const w = window as unknown as Record<string, unknown>;
    const loaf: number[] = [];
    // per-script durations are the main-thread tasks (LoAF frames also absorb GC and
    // idle between tasks, which the plan's 200 ms task bound does not count)
    const scripts: { d: number; n: string }[] = [];
    // Infinity until set: observer callbacks can fire during the item-building loop
    // (it yields), and t0=0 would let every page-load frame through the filter
    let t0 = Number.POSITIVE_INFINITY;
    const po = new PerformanceObserver((l) => {
      for (const raw of l.getEntries()) {
        const e = raw as PerformanceEntry & {
          renderStart?: number;
          scripts?: { duration: number; sourceURL?: string; invoker?: string; sourceFunctionName?: string }[];
        };
        if (e.renderStart === undefined || e.renderStart < t0) continue;
        loaf.push(e.duration);
        for (const s of e.scripts ?? []) {
          scripts.push({ d: s.duration, n: s.sourceFunctionName || s.invoker || s.sourceURL?.split("/").pop() || "?" });
        }
      }
    });
    // durationThreshold 16 ms: capture every busy frame, not just the >50 ms ones the
    // default reports, so nothing hides under the reporting threshold
    po.observe({ type: "long-animation-frame", buffered: true, durationThreshold: 16 });
    let frames = 0;
    const tick = () => {
      if ((w as { __counting?: boolean }).__counting) frames++;
      requestAnimationFrame(tick);
    };
    (w as { __counting?: boolean }).__counting = true;
    requestAnimationFrame(tick);
    const items = [];
    for (let i = 0; i < 200_000; i++) {
      items.push({
        annId: "h" + i,
        label: "P" + (i % 97) + "EPTIDEK",
        mz: 100 + ((i * 13) % 39000) / 100,
        rt: ((i * 7919) % 48000) / 100,
      });
      if (i % 20_000 === 19_999) await new Promise((r) => setTimeout(r, 0));
    }
    t0 = performance.now();
    const sent = (w as { __sent: SentMsg[] }).__sent;
    const base = sent.length;
    (w as { __hostSend: (m: unknown) => void }).__hostSend({ v: 1, type: "annotations", id: "big", items });
    const deadline = t0 + 120_000;
    let reply: SentMsg | undefined;
    while (performance.now() < deadline) {
      reply = sent.slice(base).find((m) => m.type === "reply" && m.re === "big");
      if (reply) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const t1 = performance.now();
    // let the frame carrying the last chunk of the load finish, so its LoAF entry
    // exists before we stop observing
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    (w as { __counting?: boolean }).__counting = false;
    po.disconnect();
    scripts.sort((a, b) => b.d - a.d);
    return {
      ms: t1 - t0,
      maxLoaf: loaf.length ? Math.max(...loaf) : 0,
      topScripts: scripts.slice(0, 5),
      frames,
      reply,
    };
  });
  console.log(
    `200k host items: ${out.ms.toFixed(0)} ms, max long-animation-frame ${out.maxLoaf.toFixed(0)} ms, ` +
      `max script task ${out.topScripts[0]?.d.toFixed(0) ?? 0} ms (${out.topScripts[0]?.n ?? "-"}), ${out.frames} frames`,
  );
  expect(out.reply?.ok, `big annotations failed: ${JSON.stringify(out.reply)}`).toBe(true);
  expect(out.reply?.loaded).toBe(200_000);
  expect(out.frames, "the page kept drawing during the load").toBeGreaterThan(15);
  const worst = out.topScripts.length ? out.topScripts[0].d : 0;
  expect(worst, `a main-thread task of 200 ms or more: ${JSON.stringify(out.topScripts)}`).toBeLessThan(200);
});
