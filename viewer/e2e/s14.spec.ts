import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const DIST = new URL("../dist/", import.meta.url);
const PORT = 4173;

let server: ReturnType<typeof createServer>;

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const noRange = url.pathname.startsWith("/norange/");
    let base = noRange ? url.pathname.slice("/norange".length) : url.pathname;
    base = base.replace(/^\/app/, ""); // served from a sub-directory to prove relative assets
    const path = base === "/" || base === "" ? "/index.html" : base.endsWith("/") ? base + "index.html" : base;
    let file = new URL("." + path, DIST);
    try {
      let buf = await readFile(file);
      if (file.pathname.endsWith("/")) {
        file = new URL("index.html", file);
        buf = await readFile(file);
      }
      const range = req.headers.range;
      if (range && !noRange) {
        const m = /bytes=(\d+)-(\d*)/.exec(range);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Number(m[2]) : buf.length - 1;
          res.writeHead(206, {
            "Content-Range": `bytes ${start}-${end}/${buf.length}`,
            "Content-Length": String(end - start + 1),
            "Accept-Ranges": "bytes",
          });
          res.end(buf.subarray(start, end + 1));
          return;
        }
      }
      const ext = file.pathname.split(".").pop() ?? "";
      const types: Record<string, string> = { html: "text/html", js: "text/javascript", wasm: "application/wasm", css: "text/css", lcms: "application/octet-stream", svg: "image/svg+xml" };
      res.writeHead(200, { "Content-Type": types[ext] ?? "application/octet-stream" });
      res.end(buf);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise<void>((r) => server.listen(PORT, r));
});

test.afterAll(() => new Promise<void>((r) => server.close(() => r())));

test("static dist served from a sub-directory loads the demo", async ({ page }) => {
  test.skip(!existsSync(new URL("demo/small.lcms", DIST)), "run `npm run build` first (dist/ missing)");
  test.setTimeout(240_000);
  await page.goto(`http://localhost:${PORT}/app/?url=demo/small.lcms`);
  await expect(page.locator("#ip-file")).toContainText("small.lcms", { timeout: 120_000 });
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 120_000 });
});

test("landing page demo button opens the bundled file", async ({ page }) => {
  test.skip(!existsSync(new URL("demo/small.lcms", DIST)), "run `npm run build` first (dist/ missing)");
  test.setTimeout(240_000);
  await page.goto(`http://localhost:${PORT}/app/`);
  await page.click("#demo");
  await expect(page.locator("#ip-file")).toContainText("small.lcms", { timeout: 120_000 });
});

test("a server without Range support gives the explanatory error", async ({ page }) => {
  test.skip(!existsSync(new URL("demo/small.lcms", DIST)), "run `npm run build` first (dist/ missing)");
  await page.goto(`http://localhost:${PORT}/norange/app/?url=demo/small.lcms`);
  await expect(page.locator("#banner")).toContainText("does not support range requests", { timeout: 60_000 });
});
