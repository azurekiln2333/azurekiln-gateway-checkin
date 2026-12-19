import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_URL, UPSTREAMS } from "./e2e/test-data.js";

const repoRoot = path.resolve(import.meta.dirname, "..");
const dataDir = mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "gateway-e2e-"));

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.js",
  fullyParallel: false,
  // The real application owns one store; fixtures clean it through the UI.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 60000,
  expect: { timeout: 10000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: path.join(repoRoot, "playwright-report") }]],
  outputDir: path.join(repoRoot, "test-results"),
  use: {
    baseURL: APP_URL,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 10000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } } }],
  webServer: [
    {
      command: "node test/e2e/mock-upstream.js",
      cwd: repoRoot,
      url: `${UPSTREAMS.sub2api.url}/__health`,
      reuseExistingServer: false,
      timeout: 30000,
    },
    {
      command: "node server/index.js",
      cwd: repoRoot,
      url: APP_URL,
      env: {
        DATA_DIR: dataDir,
        HOST: "127.0.0.1",
        PORT: new URL(APP_URL).port,
        TZ_DEFAULT: "Asia/Shanghai",
        ADMIN_PASSWORD: "",
        APP_SECRET: "",
        WEB_DIR: path.join(repoRoot, "web/dist"),
      },
      reuseExistingServer: false,
      timeout: 30000,
    },
  ],
});
