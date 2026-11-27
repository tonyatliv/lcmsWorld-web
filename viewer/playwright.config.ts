import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 180_000,
  // one browser at a time: deep-zoom e2e tests saturate the headless swiftshader
  // GPU process on this VM and starve each other when run in parallel
  workers: 1,
  fullyParallel: false,
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        baseURL: "http://localhost:5173",
        // linked-cameras.spec drives two live pages in one browser: without these, the
        // background tab's RAF and message delivery are throttled to ~1 Hz
        // and camera-link messages arrive as stale echoes seconds late.
        launchOptions: {
          args: [
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling",
          ],
        },
      },
    },
  ],
  webServer: {
    command: "npm run dev",
    url: "http://localhost:5173",
    reuseExistingServer: true,
    timeout: 180_000,
  // one browser at a time: deep-zoom e2e tests saturate the headless swiftshader
  // GPU process on this VM and starve each other when run in parallel
  workers: 1,
  fullyParallel: false,
  },
});
