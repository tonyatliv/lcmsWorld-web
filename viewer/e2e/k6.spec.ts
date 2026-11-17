/* K6: server links served without PHP: server.json, ?file=, range-only reads,
 * the File menu, and companions through both read URL forms. */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page, type Route } from "@playwright/test";

const smallPath = fileURLToPath(new URL("../public/fixtures/small.lcms", import.meta.url));
const csvPath = fileURLToPath(new URL("../public/demo/small-annotations.csv", import.meta.url));
test.skip(!existsSync(smallPath) || !existsSync(csvPath), "public fixtures missing");
const small = readFileSync(smallPath);
const csv = readFileSync(csvPath);

const MAX_REQ_BYTES = 4 * 1024 * 1024;

/** Serve `body` honouring a single Range header (like the PHP api's `read`). */
function serveWithRange(body: Buffer): (route: Route) => void {
  return (route) => {
    const range = route.request().headers()["range"];
    if (!range) {
      route.fulfill({ body, contentType: "application/octet-stream" });
      return;
    }
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (m[1] === "" && m[2] === "")) {
      route.fulfill({ status: 416, body: "" });
      return;
    }
    const size = body.length;
    let start: number;
    let end: number;
    if (m[1] === "") {
      const n = Number(m[2]);
      if (n <= 0) {
        route.fulfill({ status: 416, body: "" });
        return;
      }
      start = Math.max(0, size - n);
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === "" ? size - 1 : Number(m[2]);
    }
    if (start > end || start >= size || end >= size) {
      route.fulfill({ status: 416, body: "" });
      return;
    }
    route.fulfill({
      status: 206,
      body: body.subarray(start, end + 1),
      contentType: "application/octet-stream",
      headers: { "Content-Range": `bytes ${start}-${end}/${size}` },
    });
  };
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

async function waitForLabels(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      window.lcmsState.annotations !== null &&
      [...document.querySelectorAll<HTMLElement>("#annotations .ann-label")].some(
        (e) => e.style.display !== "none",
      ),
    undefined,
    { timeout: 60_000 },
  );
}

function serverJson(useApiRead: boolean): string {
  return JSON.stringify({ api: "api.php", data: "data/", useApiRead });
}

test("?file=small.lcms opens through data/, every request is a Range under 4 MB", async ({ page }) => {
  const errors = watchErrors(page);
  await page.route("**/server.json", (r) => r.fulfill({ body: serverJson(false), contentType: "application/json" }));
  const ranges: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.endsWith("/data/small.lcms")) ranges.push(r.headers()["range"] ?? "");
  });
  await page.route("**/data/small.lcms", serveWithRange(small));
  await page.goto("/?file=small.lcms");
  await page.waitForFunction(() => window.lcmsStats().draw > 0, undefined, { timeout: 120_000 });
  expect(ranges.length).toBeGreaterThan(0);
  for (const r of ranges) {
    expect(r, "request without a Range header").toMatch(/^bytes=\d+-\d+$/);
    const m = /^bytes=(\d+)-(\d+)$/.exec(r);
    expect(Number(m[2]) - Number(m[1]) + 1).toBeLessThanOrEqual(MAX_REQ_BYTES);
  }
  // the File menu now has the server items
  await page.click('.menu-top:has-text("File")');
  await expect(page.locator('.menu-row:has-text("Open from server…")')).toBeVisible();
  await expect(page.locator('.menu-row:has-text("Copy link to this view")')).toBeVisible();
  expect(errors).toEqual([]);
});

test("without server.json the File menu has no server items", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await page.click('.menu-top:has-text("File")');
  await expect(page.locator('.menu-row:has-text("Open from server…")')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("?file= with useApiRead false finds the companion at data/small.csv", async ({ page }) => {
  const errors = watchErrors(page);
  await page.route("**/server.json", (r) => r.fulfill({ body: serverJson(false), contentType: "application/json" }));
  await page.route("**/data/small.lcms", serveWithRange(small));
  await page.route("**/data/small.csv", (r) => r.fulfill({ body: csv }));
  await page.goto("/?file=small.lcms");
  await waitForLabels(page);
  expect(errors).toEqual([]);
});

test("?file= with useApiRead true finds the companion at api.php?action=read&file=small.csv", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.route("**/server.json", (r) => r.fulfill({ body: serverJson(true), contentType: "application/json" }));
  await page.route(
    (u) => u.pathname.endsWith("/api.php") && u.searchParams.get("action") === "read",
    (route) => {
      const file = new URL(route.request().url()).searchParams.get("file") ?? "";
      if (file === "small.lcms") serveWithRange(small)(route);
      else if (file === "small.csv") route.fulfill({ body: csv });
      else route.fulfill({ status: 404, body: '{"error":"no such file"}' });
    },
  );
  await page.goto("/?file=small.lcms");
  await waitForLabels(page);
  expect(errors).toEqual([]);
});
