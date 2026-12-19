import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./extension-e2e", testMatch: "**/*.spec.js", workers: 1, fullyParallel: false,
  timeout: 60000, expect: { timeout: 10000 }, retries: 0, forbidOnly: Boolean(process.env.CI),
  reporter: "list",
});
