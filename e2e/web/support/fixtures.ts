/**
 * Shared Playwright fixtures for the BeeHealthy browser suite.
 *
 * Every test runs in a fresh browser context (Playwright default: no storage
 * state) against the fixture server, which serves both the exported app and
 * the synthetic API/storage on one origin.
 *
 * - `scenario(...)` in a test's title options selects the fixture state; an
 *   automatic fixture resets it (`POST /__e2e/reset`) before the test's first
 *   navigation. Tests then always use the real screens and forms.
 * - The context blocks every non-fixture network request (service workers are
 *   blocked in `playwright.config.ts`). A test that made the app reach
 *   somewhere else fails in teardown with the offending URLs.
 */

import path from "node:path";

import { expect, test as base } from "@playwright/test";

/** The only origin the browser may talk to (app export + synthetic API/storage). */
export const FIXTURE_ORIGIN = "http://127.0.0.1:4173";

/** Fixture scenarios named by the testing plan; see e2e/support/scenarios.mjs. */
export const SCENARIOS = [
  "empty",
  "workspace",
  "upload-retry",
  "draft-conflict",
  "confirm-retry",
  "pantry-drop",
  "profile-retry",
  "swap-rejected",
] as const;

export type Scenario = (typeof SCENARIOS)[number];

/** The seeded account. Blair is created through the real sign-up form. */
export const AVERY = {
  name: "Avery QA",
  email: "avery@example.test",
  password: "BeeHealthy-E2E-123!",
} as const;

export const BLAIR = {
  name: "Blair QA",
  email: "blair@example.test",
  password: AVERY.password,
} as const;

/** Fixture-owned synthetic receipt; imported through the real file chooser. */
export const RECEIPT_JPEG = path.join(
  process.cwd(),
  ".maestro",
  "assets",
  "synthetic-receipt.jpg",
);

const SCENARIO_ANNOTATION = "scenario";

/**
 * Declares the fixture state a test runs against:
 * `test("…", scenario("workspace"), async ({ page }) => { … })`.
 * Tests without it run against `empty`.
 */
export function scenario(name: Scenario) {
  if (!SCENARIOS.includes(name)) {
    throw new Error(`Unknown fixture scenario "${name}".`);
  }
  return { annotation: { type: SCENARIO_ANNOTATION, description: name } };
}

type BrowserFixtures = {
  /** Non-fixture requests the context blocked; always empty unless a test failed. */
  blockedRequests: string[];
};

function isForeignUrl(url: URL): boolean {
  return (url.protocol === "http:" || url.protocol === "https:") && url.origin !== FIXTURE_ORIGIN;
}

export const test = base.extend<BrowserFixtures>({
  blockedRequests: [
    async ({ context, request }, use, testInfo) => {
      const declared = testInfo.annotations.filter(
        (annotation) => annotation.type === SCENARIO_ANNOTATION,
      );
      const name = declared[declared.length - 1]?.description ?? "empty";
      if (!SCENARIOS.includes(name as Scenario)) {
        throw new Error(`Test "${testInfo.title}" declares unknown scenario "${name}".`);
      }

      const blocked: string[] = [];
      await context.route(isForeignUrl, async (route) => {
        blocked.push(`${route.request().method()} ${route.request().url()}`);
        await route.abort("blockedbyclient");
      });

      const reset = await request.post("/__e2e/reset", { data: { scenario: name } });
      expect(
        reset.ok(),
        `POST /__e2e/reset {"scenario":"${name}"} answered HTTP ${reset.status()}.`,
      ).toBe(true);
      await expect(reset.json()).resolves.toEqual({ scenario: name });

      await use(blocked);

      expect(
        blocked,
        "The app must only contact the fixture origin; these requests were blocked.",
      ).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
