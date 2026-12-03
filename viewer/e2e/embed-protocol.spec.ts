// PLAN_EMBED E2: the protocol over both transports.
// The host page (e2e/fixtures/embed/host.html) is served ONLY through page.route,
// as the plugin test does; the webview2 transport is faked with an addInitScript
// window.chrome.webview that records postMessage calls and can dispatch messages.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

// Chromium's Local Network Access check refuses a public/null-context page (an
// about:blank host) any request to localhost, which is exactly the wrong-origin
// situation the last test needs. The check is off for this file only (Playwright
// starts a browser per distinct launchOptions); same-origin tests never relied on it.
test.use({ launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks"] } });

const HOST_HTML = fileURLToPath(new URL("./fixtures/embed/host.html", import.meta.url));
const LCMS = fileURLToPath(new URL("../public/fixtures/small_ms2.lcms", import.meta.url));
const LCMS_CLI = fileURLToPath(new URL("../../target/release/lcms", import.meta.url));
const ORIGIN = "http://localhost:5173";
const PARENT_SRC = `/?embed=1&transport=parent&parentOrigin=${ORIGIN}`;

interface Reply {
  v: number;
  type: string;
  re?: string;
  ok?: boolean;
  error?: string;
  meta?: { mzMin: number; mzMax: number; rtMin: number; rtMax: number; ms1Scans: number; ms2: { spectra: number; acquisition: string } | null };
  [k: string]: unknown;
}

function hostWin(page: Page): Promise<Reply[]> {
  return page.evaluate(() => {
    const w = window as unknown as { hostLog?: () => unknown[] };
    return (w.hostLog?.() ?? []) as unknown[];
  });
}

async function sendToViewer(page: Page, msg: unknown): Promise<void> {
  await page.evaluate((m) => {
    (window as unknown as { hostSend: (msg: unknown) => void }).hostSend(m);
  }, msg);
}

async function loadViewer(page: Page, src: string): Promise<void> {
  await page.evaluate((s) => {
    (window as unknown as { loadViewer: (url: string) => void }).loadViewer(s);
  }, src);
}

// the predicate cannot cross into the page (Playwright cannot serialize functions),
// so the log is polled from the test side
async function waitForMessages(page: Page, want: (log: Reply[]) => boolean, timeout = 120_000): Promise<Reply[]> {
  let log: Reply[] = [];
  await expect
    .poll(
      async () => {
        log = await hostWin(page);
        return want(log);
      },
      { timeout },
    )
    .toBe(true);
  return log;
}

async function waitForReply(page: Page, id: string, timeout = 120_000): Promise<Reply> {
  const log = await waitForMessages(page, (l) => l.some((m) => m.type === "reply" && m.re === id), timeout);
  return log.find((m) => m.type === "reply" && m.re === id) as Reply;
}

async function readyHostPage(page: Page): Promise<void> {
  await page.route("**/embedhost.html", (r) =>
    void r.fulfill({
      status: 200,
      headers: { "content-type": "text/html" },
      body: readFileSync(HOST_HTML),
    }),
  );
  await page.goto("/embedhost.html");
  await loadViewer(page, PARENT_SRC);
  await waitForMessages(page, (l) => l.some((m) => m.type === "ready"));
}

/** the meta `lcms info` reports for the fixture, parsed from its own output */
function cliMeta(): { mzMin: number; mzMax: number; rtMin: number; rtMax: number; ms1Scans: number; ms2: { spectra: number; acquisition: string } | null } {
  const out = execFileSync(LCMS_CLI, ["info", LCMS], { encoding: "utf8", timeout: 60_000 });
  const span = /m\/z:\s*\[([^\]]+)\]\s*RT:\s*\[([^\]]+)\]/.exec(out);
  const scans = /scans:\s*(\d+)/.exec(out);
  const ms2 = /MS2:\s*(\d+) spectra \((\w+)\)/.exec(out);
  if (!span || !scans) throw new Error(`cannot parse lcms info output:\n${out}`);
  const [mzMin, mzMax] = span[1].split(",").map(Number);
  const [rtMin, rtMax] = span[2].split(",").map(Number);
  return {
    mzMin,
    mzMax,
    rtMin,
    rtMax,
    ms1Scans: Number(scans[1]),
    ms2: ms2 ? { spectra: Number(ms2[1]), acquisition: ms2[2] } : null,
  };
}

test("webview2 (fake): ready arrives with version and capabilities; a bad message gets a named-field error", async ({
  page,
}) => {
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
  });
  await page.goto("/?embed=1"); // transport auto-detects the fake webview
  await page.waitForFunction(() => {
    const s = (window as unknown as { __sent: { type: string }[] }).__sent;
    return s.some((m) => m.type === "ready");
  });
  const sent = (await page.evaluate(() => (window as unknown as { __sent: Reply[] }).__sent)).find(
    (m) => m.type === "ready",
  ) as Reply;
  expect(typeof sent.version).toBe("string");
  expect(sent.capabilities).toContain("open");
  expect(sent.v).toBe(1);

  // bad message: open without url -> error reply naming the field
  await page.evaluate(() => {
    (window as unknown as { __hostSend: (m: unknown) => void }).__hostSend({
      v: 1,
      type: "open",
      id: "b1",
      label: "x",
    });
  });
  await page.waitForFunction(() => {
    const s = (window as unknown as { __sent: Reply[] }).__sent;
    return s.some((m) => m.type === "reply" && m.re === "b1");
  });
  const reply = (await page.evaluate(() => (window as unknown as { __sent: Reply[] }).__sent)).find(
    (m) => m.type === "reply" && m.re === "b1",
  ) as Reply;
  expect(reply.ok).toBe(false);
  expect(reply.error).toContain("url");

  // and the happy path over this carrier too: open replies the meta lcms info reports
  test.skip(!existsSync(LCMS) || !existsSync(LCMS_CLI), "fixture or lcms CLI missing");
  const sendWv = (msg: unknown): Promise<void> =>
    page.evaluate((m) => {
      (window as unknown as { __hostSend: (m: unknown) => void }).__hostSend(m);
    }, msg);
  const replyFor = async (id: string): Promise<Reply> => {
    await page.waitForFunction(
      (rid: string) => {
        const s = (window as unknown as { __sent: Reply[] }).__sent;
        return s.some((m) => m.type === "reply" && m.re === rid);
      },
      id,
      { timeout: 120_000 },
    );
    const all = (await page.evaluate(() => (window as unknown as { __sent: Reply[] }).__sent)).filter(
      (m) => m.type === "reply" && m.re === id,
    );
    expect(all.length, "exactly one reply per request").toBe(1);
    return all[0];
  };
  await sendWv({ v: 1, type: "open", id: "o0", url: "/fixtures/small_ms2.lcms", label: "small_ms2" });
  const opened = await replyFor("o0");
  expect(opened.ok, `open failed: ${opened.error}`).toBe(true);
  const want = cliMeta();
  expect(opened.meta?.mzMax).toBeCloseTo(want.mzMax, 6);
  expect(opened.meta?.ms1Scans).toBe(want.ms1Scans);
  await sendWv({ v: 1, type: "close", id: "c0" });
  expect((await replyFor("c0")).ok).toBe(true);
  await expect(page.locator("#landing")).toContainText("Waiting for data…", { timeout: 10_000 });
});

test("parent: open of small_ms2.lcms replies ok with the meta lcms info reports", async ({ page }) => {
  test.skip(!existsSync(LCMS) || !existsSync(LCMS_CLI), "fixture or lcms CLI missing");
  await readyHostPage(page);
  await sendToViewer(page, { v: 1, type: "open", id: "o1", url: "/fixtures/small_ms2.lcms", label: "small_ms2" });
  const reply = await waitForReply(page, "o1");
  expect(reply.ok, `open failed: ${reply.error}`).toBe(true);
  const want = cliMeta();
  expect(reply.meta?.mzMin).toBeCloseTo(want.mzMin, 6);
  expect(reply.meta?.mzMax).toBeCloseTo(want.mzMax, 6);
  expect(reply.meta?.rtMin).toBeCloseTo(want.rtMin, 6);
  expect(reply.meta?.rtMax).toBeCloseTo(want.rtMax, 6);
  expect(reply.meta?.ms1Scans).toBe(want.ms1Scans);
  expect(reply.meta?.ms2).toEqual(want.ms2);

  // close -> back to the waiting landing page
  await sendToViewer(page, { v: 1, type: "close", id: "c1" });
  const closed = await waitForReply(page, "c1");
  expect(closed.ok).toBe(true);
  await expect(page.frameLocator("#viewer").locator("#landing")).toContainText("Waiting for data…", {
    timeout: 10_000,
  });
  await expect(page.frameLocator("#viewer").locator("#landing")).toBeVisible();
});

test("parent: a 200-only server answers with the range error; cross-origin is refused without fetching", async ({
  page,
}) => {
  // a server that answers every Range request with 200 and no Content-Range
  await page.route("**/norange.lcms", (r) =>
    void r.fulfill({
      status: 200,
      headers: { "content-type": "application/octet-stream" },
      body: "not a real .lcms file",
    }),
  );
  const fetched: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith("http://example.com/")) fetched.push(r.url());
  });
  await readyHostPage(page);

  await sendToViewer(page, { v: 1, type: "open", id: "r1", url: "/norange.lcms", label: "norange" });
  const range = await waitForReply(page, "r1");
  expect(range.ok).toBe(false);
  expect(range.error).toContain("range requests");

  await sendToViewer(page, { v: 1, type: "open", id: "x1", url: "http://example.com/x.lcms", label: "x" });
  const cross = await waitForReply(page, "x1");
  expect(cross.ok).toBe(false);
  expect(cross.error).toContain("same-origin");
  expect(fetched).toEqual([]);
});

test("parent: wrong v gets a named error; a message with no id is dropped with no reply", async ({ page }) => {
  await readyHostPage(page);
  await sendToViewer(page, { v: 2, type: "getView", id: "v1" });
  const wrong = await waitForReply(page, "v1");
  expect(wrong.ok).toBe(false);
  expect(wrong.error).toContain("v");

  const before = await hostWin(page);
  await sendToViewer(page, { v: 1, type: "open", url: 5 }); // no id: warned, never answered
  await page.waitForTimeout(700);
  const after = await hostWin(page);
  expect(after.length).toBe(before.length);
});

test("parent: messages from a different origin are dropped with exactly one console warning", async ({ page }) => {
  const warnings: string[] = [];
  page.on("console", (m) => {
    if (m.text().includes("dropped a message from")) warnings.push(m.text());
  });
  // about:blank has a different ("null") origin than the parentOrigin the viewer is
  // told about (its Local Network Access refusal is disabled for this file above).
  await page.goto("about:blank");
  await page.evaluate((src) => {
    const w = window as unknown as { __vLoaded?: boolean };
    w.__vLoaded = false;
    const f = document.createElement("iframe");
    f.id = "v";
    // the load event fires on the parent side even cross-origin; contentDocument
    // would be null here (the point of the test), so it cannot be the readiness flag
    f.addEventListener("load", () => {
      w.__vLoaded = true;
    });
    f.src = src;
    f.style.cssText = "width:900px;height:600px";
    document.body.append(f);
  }, `${ORIGIN}/?embed=1&transport=parent&parentOrigin=${ORIGIN}`);
  await page.waitForFunction(() => (window as unknown as { __vLoaded?: boolean }).__vLoaded === true);
  await page.waitForTimeout(1500); // let the chunk load and the transport subscribe
  for (let i = 0; i < 5; i++) {
    await page.evaluate((n) => {
      const f = document.getElementById("v") as HTMLIFrameElement;
      f.contentWindow?.postMessage({ v: 1, type: "getView", id: `w${n}` }, "*");
    }, i);
    await page.waitForTimeout(250);
  }
  await expect
    .poll(() => warnings.length, { timeout: 5_000 })
    .toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(700);
  expect(warnings.length).toBe(1); // one warning, not one per message
});
