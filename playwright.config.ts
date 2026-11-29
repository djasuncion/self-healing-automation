import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/browser",
  reporter: "list",
  workers: 2,
  use: { baseURL: "http://localhost:4106" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome" } },
    { name: "phone", use: { ...devices["Desktop Chrome"], channel: "chrome", viewport: { width: 375, height: 800 } } },
  ],
  webServer: { command: "node tests/browser/serve.mjs", url: "http://localhost:4106", reuseExistingServer: false },
});
