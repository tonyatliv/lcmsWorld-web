import { execSync } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type PreviewServer, type ViteDevServer } from "vite";

/** Build identity shown in Help > About: git commit (+ "-modified" when the tree has
 * uncommitted changes) and the build time. "unknown" when git is not available. */
function gitCommit(): string {
  try {
    const hash = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
    const dirty = execSync("git status --porcelain --untracked-files=no", { encoding: "utf8" }).trim() !== "";
    return dirty ? `${hash}-modified` : hash;
  } catch {
    return "unknown";
  }
}

const TYPES: Record<string, string> = {
  ".json": "application/json",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".txt": "text/plain",
  ".wasm": "application/wasm",
};

/**
 * Development vs deployment (input plugin plan 2.2): plugins are never in
 * public/, so `npm run build` always produces the plugin-free dist/. In dev and
 * preview we serve /plugins/ from the gitignored viewer/plugins-local/ folder,
 * if it exists. Nothing is served when it does not.
 */
function pluginsLocal() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "plugins-local");
  const use = (server: ViteDevServer | PreviewServer): void => {
    if (!existsSync(dir)) return;
    server.middlewares.use((req, res, next) => {
      const url = req.url;
      if (!url || !url.startsWith("/plugins/")) return next();
      const rel = decodeURIComponent(url.slice("/plugins/".length).split("?")[0]);
      const file = path.resolve(dir, rel);
      if (file !== dir && !file.startsWith(dir + path.sep)) return next(); // no traversal
      if (!existsSync(file) || !statSync(file).isFile()) return next();
      res.setHeader("content-type", TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream");
      createReadStream(file).pipe(res);
    });
  };
  return {
    name: "plugins-local",
    configureServer: use,
    configurePreviewServer: use,
  };
}

/** Dev/preview Range-capable serving of ../testdata/out/ at /out/<file> for testing multi-GB files. */
function testdataOut() {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "testdata", "out");
  const use = (server: ViteDevServer | PreviewServer): void => {
    if (!existsSync(dir)) return;
    server.middlewares.use((req, res, next) => {
      const url = req.url;
      if (!url || !url.startsWith("/out/")) return next();
      const rel = decodeURIComponent(url.slice("/out/".length).split("?")[0]);
      const file = path.resolve(dir, rel);
      if (file === dir || !file.startsWith(dir + path.sep)) return next();
      if (!existsSync(file) || !statSync(file).isFile()) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      const st = statSync(file);
      const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
      const range = req.headers.range && /bytes=(\d+)-(\d*)/.exec(req.headers.range);
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
        if (start >= st.size || start > end) {
          res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${st.size}`,
          "Content-Length": String(end - start + 1),
          "Accept-Ranges": "bytes",
          "Content-Type": type,
        });
        if (req.method === "HEAD") res.end();
        else createReadStream(file, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, {
        "Content-Length": String(st.size),
        "Accept-Ranges": "bytes",
        "Content-Type": type,
      });
      if (req.method === "HEAD") res.end();
      else createReadStream(file).pipe(res);
    });
  };
  return {
    name: "testdata-out",
    configureServer: use,
    configurePreviewServer: use,
  };
}

// relative asset paths so dist/ works from any sub-directory (S14 step 1)
export default defineConfig({
  base: "./",
  plugins: [pluginsLocal(), testdataOut()],
  // workers are module workers (type: "module"); the build worker uses top-level await
  worker: { format: "es" },
  define: {
    // a release build (scripts/make-embed-release.sh) sets LCMS_BUILD_LABEL to "<version> (<commit>)"
    __BUILD_COMMIT__: JSON.stringify(process.env.LCMS_BUILD_LABEL || gitCommit()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
});
