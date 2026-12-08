/**
 * Playwright configuration for the browser regression suite.
 *
 * Runs the specs under `e2e/web` against a locally exported Expo Web build that
 * is served, together with the synthetic API/storage fixture, by
 * `npm run test:ui:web:serve` on http://127.0.0.1:4173 (see `e2e/web/serve.mjs`).
 * Nothing here reaches a deployed backend: every case resets its own scenario
 * in a fresh browser context, and the shared fixtures block non-fixture network
 * requests (see `e2e/web/support/fixtures.ts`).
 */

import path from "node:path";

import { defineConfig } from "@playwright/test";

const FIXTURE_ORIGIN = "http://127.0.0.1:4173";

/**
 * Evidence root: set by the release runner (`BEEHEALTHY_UI_ARTIFACTS`), else
 * `artifacts/ui/web` (git-ignored). Playwright's `outputDir` is a distinct
 * subdirectory because Playwright clears it at the start of every run; it must
 * never be the directory that holds the reports or the web export.
 */
const artifactsRoot = path.resolve(
  process.cwd(),
  process.env.BEEHEALTHY_UI_ARTIFACTS ?? path.join("artifacts", "ui", "web"),
);

export default defineConfig({
  testDir: "./e2e/web",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  outputDir: path.join(artifactsRoot, "test-results"),
  reporter: [
    ["list"],
    ["junit", { outputFile: path.join(artifactsRoot, "junit.xml") }],
    ["html", { outputFolder: path.join(artifactsRoot, "playwright-report"), open: "never" }],
  ],
  use: {
    baseURL: FIXTURE_ORIGIN,
    viewport: { width: 390, height: 844 },
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    serviceWorkers: "block",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    command: "npm run test:ui:web:serve",
    url: `${FIXTURE_ORIGIN}/__e2e/health`,
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
  },
});
