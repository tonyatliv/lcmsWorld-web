// Check a drop-in release zip (scripts/make-embed-release.sh) the way a host uses it:
//   node scripts/check-release.mjs ../release/lcmsworld-viewer-embed-<version>.zip
// Unzips it to a temporary folder, serves viewer/ and a test .lcms (with Range -> 206)
// from a small local server, and in headless Chromium checks:
//   0. tools/linux-x64/lcms converts a tracked mzML fixture and `lcms verify --source`
//      passes; under WSL, tools/windows-x64/lcms.exe converts it too (via interop) and both
//      outputs verify; the converted file is what the viewer opens below;
//   1. the zip holds only viewer/{index.html,favicon.svg,assets}, host-example/, tools/, README.md,
//      LICENSE, VERSION;
//   2. WebView2 transport (chrome.webview stand-in): ready carries "<version> (...)" and the
//      capabilities, config and open answer ok, open's reply has the file's meta;
//   3. iframe transport: a host page receives ready and gets open answered;
//   4. without ?embed=1 the folder is the standalone viewer (menu bar shown);
//   5. no request for a viewer file failed (the stripped folder is complete); the optional
//      probes server.json and plugins/manifest.json are expected to 404.
// Exit code 0 when all pass, 1 otherwise. Plain JS (runs on Node 20).
/* global window, console, process */
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const zip = process.argv[2];
if (!zip || !existsSync(zip)) {
  console.error("usage: node scripts/check-release.mjs <release zip>");
  process.exit(1);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const mzml = path.resolve(here, "../public/fixtures/frag_demo.mzML");
const tmp = mkdtempSync(path.join(os.tmpdir(), "lcms-release-"));
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failures.push(what);
};

// extract with the stored permissions (zipfile.extractall drops them): a user's unzip keeps
// the executable bit of tools/linux-x64/lcms, so this check relies on the zip carrying it
execFileSync("python3", ["-c", [
  "import os,sys,zipfile",
  "z=zipfile.ZipFile(sys.argv[1])",
  "for i in z.infolist():",
  "    p=z.extract(i, sys.argv[2])",
  "    m=(i.external_attr>>16)&0o777",
  "    if m: os.chmod(p, m)",
].join("\n"), zip, tmp]);
const [top] = readdirSync(tmp);
const root = path.join(tmp, top);
const version = readFileSync(path.join(root, "VERSION"), "utf8").split("\n")[0];

// 1. contents
const topEntries = readdirSync(root).sort().join(",");
check(topEntries === "LICENSE,README.md,VERSION,host-example,tools,viewer", `zip top level: ${topEntries}`);
const toolEntries = ["linux-x64", "windows-x64"].map((d) => `${d}/${readdirSync(path.join(root, "tools", d)).join("+")}`).join(",");
check(toolEntries === "linux-x64/lcms,windows-x64/lcms.exe", `tools/: ${toolEntries}`);

// 0. the converters
const lcmsLinux = path.join(root, "tools", "linux-x64", "lcms");
const dataFile = path.join(tmp, "converted.lcms");
const run = (cmd, args) => {
  try {
    return { ok: true, out: execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}` || String(e.message) };
  }
};
const b1 = run(lcmsLinux, ["build", mzml, "-o", dataFile]);
check(b1.ok, `linux lcms build of frag_demo.mzML${b1.ok ? "" : ": " + b1.out.trim()}`);
const v1 = run(lcmsLinux, ["verify", dataFile, "--source", mzml]);
check(v1.ok && /structure: OK/.test(v1.out), `linux lcms verify --source: ${v1.out.trim().split("\n").join(" | ")}`);
if (existsSync("/proc/sys/fs/binfmt_misc/WSLInterop")) {
  const exe = path.join(root, "tools", "windows-x64", "lcms.exe");
  const winOut = path.join(tmp, "converted-win.lcms");
  const wp = (p) => execFileSync("wslpath", ["-w", p], { encoding: "utf8" }).trim();
  const b2 = run(exe, ["build", wp(mzml), "-o", wp(winOut)]);
  check(b2.ok, `lcms.exe build (Windows, via WSL interop)${b2.ok ? "" : ": " + b2.out.trim()}`);
  const v2 = run(lcmsLinux, ["verify", winOut, "--source", mzml]);
  check(v2.ok && /structure: OK/.test(v2.out), "lcms.exe output verifies against the mzML");
  const v3 = run(exe, ["verify", wp(dataFile)]);
  check(v3.ok && /structure: OK/.test(v3.out), "lcms.exe verify reads the Linux build");
} else {
  console.log("not run  lcms.exe (needs WSL interop)");
}
const viewerEntries = readdirSync(path.join(root, "viewer")).sort().join(",");
check(viewerEntries === "assets,favicon.svg,index.html", `viewer/: ${viewerEntries}`);
check(readdirSync(path.join(root, "host-example")).join(",") === "LcmsEmbed.cs", "host-example/LcmsEmbed.cs only");

// a static server with Range support: /viewer/... from the zip, /data/test.lcms from the fixture
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".json": "application/json" };
const failedViewerRequests = [];
// probes the viewer makes on purpose; a 404 means "no server bundle" / "no plugins installed"
const OPTIONAL = new Set(["/viewer/server.json", "/viewer/plugins/manifest.json"]);
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url ?? "/").split("?")[0]);
  let file = null;
  if (url === "/host.html") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(HOST_PAGE);
    return;
  }
  if (url === "/data/test.lcms") file = dataFile;
  else if (url.startsWith("/viewer/")) {
    const p = path.resolve(root, "." + url);
    if (p.startsWith(path.join(root, "viewer") + path.sep)) file = p;
  }
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    if (url.startsWith("/viewer/") && !OPTIONAL.has(url)) failedViewerRequests.push(url);
    res.writeHead(404);
    res.end();
    return;
  }
  const size = statSync(file).size;
  const type = TYPES[path.extname(file)] ?? "application/octet-stream";
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
  if (m) {
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1, "Accept-Ranges": "bytes", "Content-Type": type });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "Content-Length": size, "Accept-Ranges": "bytes", "Content-Type": type });
    createReadStream(file).pipe(res);
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

// the iframe host page of the README's quick start
const HOST_PAGE = `<!doctype html><html><body>
<iframe id="lcms" src="/viewer/index.html?embed=1&transport=parent&parentOrigin=${encodeURIComponent(origin)}" style="width:800px;height:600px;border:0"></iframe>
<script>
  window.__got = [];
  const frame = document.getElementById("lcms");
  window.addEventListener("message", (e) => {
    if (e.origin !== ${JSON.stringify(origin)} || e.source !== frame.contentWindow) return;
    window.__got.push(e.data);
    if (e.data.type === "ready") {
      frame.contentWindow.postMessage({ v: 1, type: "open", id: "o1", url: "/data/test.lcms", label: "test" }, ${JSON.stringify(origin)});
    }
  });
</script></body></html>`;

const browser = await chromium.launch();
try {
  // 2. WebView2 transport
  {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      const sent = [];
      const listeners = [];
      window.chrome = {
        webview: {
          postMessage: (m) => sent.push(m),
          addEventListener: (t, cb) => t === "message" && listeners.push(cb),
        },
      };
      window.__sent = sent;
      window.__hostSend = (m) => listeners.forEach((cb) => cb({ data: m }));
    });
    await page.goto(`${origin}/viewer/index.html?embed=1`);
    await page.waitForFunction(() => window.__sent.some((m) => m.type === "ready"), undefined, { timeout: 60_000 });
    const ready = await page.evaluate(() => window.__sent.find((m) => m.type === "ready"));
    check(typeof ready.version === "string" && ready.version.startsWith(`${version} (`), `ready.version "${ready.version}"`);
    check(["open", "config", "annotations", "overlay3d"].every((t) => ready.capabilities.includes(t)), "capabilities include open, config, annotations, overlay3d");
    const reply = async (msg) => {
      await page.evaluate((m) => window.__hostSend(m), msg);
      await page.waitForFunction((id) => window.__sent.some((m) => m.type === "reply" && m.re === id), msg.id, { timeout: 120_000 });
      return page.evaluate((id) => window.__sent.find((m) => m.type === "reply" && m.re === id), msg.id);
    };
    const c = await reply({ v: 1, type: "config", id: "c1", menus: "none", allowCrossOrigin: true });
    check(c.ok === true, "config ok");
    const o = await reply({ v: 1, type: "open", id: "o1", url: `${origin}/data/test.lcms`, label: "test" });
    check(o.ok === true && o.meta && o.meta.mzMax > o.meta.mzMin, `open ok with meta (m/z ${o.meta?.mzMin}-${o.meta?.mzMax})`);
    await page.close();
  }
  // 3. iframe transport
  {
    const page = await browser.newPage();
    await page.goto(`${origin}/host.html`);
    await page.waitForFunction(() => window.__got.some((m) => m.type === "reply" && m.re === "o1"), undefined, { timeout: 120_000 });
    const o = await page.evaluate(() => window.__got.find((m) => m.type === "reply" && m.re === "o1"));
    check(o.ok === true, "iframe: ready received, open ok");
    await page.close();
  }
  // 4. standalone
  {
    const page = await browser.newPage();
    await page.goto(`${origin}/viewer/index.html`);
    await page.locator("#menubar .menu-top").first().waitFor({ timeout: 30_000 });
    const n = await page.locator("#menubar .menu-top").count();
    check(n > 0, `standalone: menu bar with ${n} menus`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
// 5. completeness
check(failedViewerRequests.length === 0, `no failed viewer requests${failedViewerRequests.length ? ": " + failedViewerRequests.join(", ") : ""}`);

console.log(failures.length === 0 ? "release check: all passed" : `release check: ${failures.length} failed`);
process.exit(failures.length === 0 ? 0 : 1);
