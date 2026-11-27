import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// P3: the WASM build must produce encoding-2 bytes identical to the native
// build (PLAN_COMPRESS P3). Byte identity only: rendering the new encoding is
// P4, so this test never asks the viewer to decode the tiles.

const mzml = new URL("../public/fixtures/small.mzML", import.meta.url);
const SOURCE = new URL("../../testdata/synth/small.mzML", import.meta.url);

test.skip(!existsSync(mzml), "public/fixtures/small.mzML missing (copy from testdata/synth)");

function sha256ExceptGeneration(path: string): string {
  const buf = readFileSync(path);
  buf.writeUInt32LE(0, 56);
  return createHash("sha256").update(buf).digest("hex");
}

test("packing: wasm build bytes match native build bytes @slow", async ({ page }) => {
  test.setTimeout(420_000);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.lcmsBuildOptions = { strip_max_scans: 5 };
  });
  await page.goto("/");
  await page.setInputFiles("#file", mzml.pathname);
  await expect(page.locator("#stored")).toContainText("small.lcms", { timeout: 240_000 });

  execFileSync(
    "cargo",
    [
      "-q",
      "run",
      "-p",
      "lcms-cli",
      "--",
      "build",
      SOURCE.pathname,
      "--out",
      "/tmp/opencode/p3_native_small.lcms",
      "--strip-max-scans",
      "5",
    ],
    { stdio: "ignore", timeout: 60_000 },
  );
  const dl = page.waitForEvent("download", { timeout: 60_000 });
  const ok = await page.evaluate(() => window.lcmsSaveCopy());
  expect(ok).toBe(true);
  const d = await dl;
  const stored = "/tmp/opencode/p3_stored_small.lcms";
  await d.saveAs(stored);
  expect(sha256ExceptGeneration(stored)).toBe(sha256ExceptGeneration("/tmp/opencode/p3_native_small.lcms"));
});
