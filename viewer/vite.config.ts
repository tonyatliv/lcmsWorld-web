import { execSync } from "node:child_process";
import { defineConfig } from "vite";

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

// relative asset paths so dist/ works from any sub-directory (S14 step 1)
export default defineConfig({
  base: "./",
  define: {
    __BUILD_COMMIT__: JSON.stringify(gitCommit()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
});
