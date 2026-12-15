import { defineConfig } from "@playwright/test";

// One browser test, Chromium only. The test starts the app itself (see browser/app.spec.ts).
export default defineConfig({
  testDir: "browser",
  timeout: 120_000,
  workers: 1,
  reporter: "list",
  use: { browserName: "chromium", viewport: { width: 900, height: 700 } },
});
