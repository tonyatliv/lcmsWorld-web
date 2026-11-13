import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 180_000,
  // one browser at a time: deep-zoom e2e tests saturate the headless swiftshader
  // GPU process on this VM and starve each other when run in parallel
  workers: 1,
  fullyParallel: false,
  projects: [{ name: "chromium", use: { browserName: "chromium", baseURL: "http://localhost:5173" } }],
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
