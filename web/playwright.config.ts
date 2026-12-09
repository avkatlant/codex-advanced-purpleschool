import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  reporter: "list",
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3000",
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      outputDir: "../tmp/playwright/results",
    },
    {
      name: "recording",
      outputDir: "../tmp/playwright/recordings",
      use: {
        launchOptions: { slowMo: 350 },
        video: { mode: "on", size: { width: 1120, height: 900 } },
      },
    },
  ],
});
