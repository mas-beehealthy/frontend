/**
 * Profile (browser).
 *
 * Identity is read-only; timezone/dietary/exclusion edits are a PATCH, and the
 * preference reset is a DELETE confirmed through the browser's real dialog.
 * A failed read must recover in place with "Try again".
 */

import type { Page } from "@playwright/test";

import { AVERY, expect, scenario, test } from "./support/fixtures";
import { readJournal, requestsMatching } from "./support/journal";
import { answerConfirm, goBack, openProfile, signIn } from "./support/ui";

const RESET_COPY = { title: "Reset preferences?", message: /Your name and email stay the same/ };

function preferenceFields(page: Page) {
  return {
    timezone: page.getByLabel("Timezone", { exact: true }),
    dietary: page.getByLabel("Dietary preferences, comma-separated", { exact: true }),
    excluded: page.getByLabel("Excluded ingredients, comma-separated", { exact: true }),
  };
}

test.describe("profile", () => {
  test(
    "read-only identity; preferences persist; Reset preferences honours cancel, then accept restores defaults",
    scenario("workspace"),
    async ({ page, request }) => {
      await signIn(page);
      await openProfile(page);
      await expect(page.getByText("Read only", { exact: true })).toBeVisible();
      await expect(page.getByTestId("profile-name")).toHaveText(AVERY.name);
      await expect(page.getByTestId("profile-email")).toHaveText(AVERY.email);

      const fields = preferenceFields(page);
      await expect(fields.timezone).toHaveValue("UTC");
      await expect(fields.dietary).toHaveValue("");
      await expect(fields.excluded).toHaveValue("");

      await fields.timezone.fill("America/Chicago");
      await fields.dietary.fill("vegetarian");
      await fields.excluded.fill("peanuts");
      await page.getByRole("button", { name: "Save profile", exact: true }).click();
      await expect(page.getByTestId("profile-saved")).toHaveText("Profile saved.");

      // Reopen: the saved values come back from the server.
      await goBack(page);
      await openProfile(page);
      await expect(fields.timezone).toHaveValue("America/Chicago");
      await expect(fields.dietary).toHaveValue("vegetarian");
      await expect(fields.excluded).toHaveValue("peanuts");

      // Cancel keeps everything; no reset request is sent.
      const reset = () =>
        page.getByRole("button", { name: "Reset preferences to defaults", exact: true })
          .click();
      await answerConfirm(page, "dismiss", RESET_COPY, reset);
      await expect(fields.timezone).toHaveValue("America/Chicago");
      await expect(fields.dietary).toHaveValue("vegetarian");
      await expect(fields.excluded).toHaveValue("peanuts");
      expect(
        requestsMatching(await readJournal(request), "DELETE", "/api/users/me/profile"),
      ).toHaveLength(0);

      // Accept: defaults return, identity is untouched.
      await answerConfirm(page, "accept", RESET_COPY, reset);
      await expect(fields.timezone).toHaveValue("UTC");
      await expect(fields.dietary).toHaveValue("");
      await expect(fields.excluded).toHaveValue("");
      await expect(page.getByTestId("profile-email")).toHaveText(AVERY.email);
      await expect(page.getByTestId("profile-name")).toHaveText(AVERY.name);
      const resets = requestsMatching(
        await readJournal(request),
        "DELETE",
        "/api/users/me/profile",
      );
      expect(resets).toHaveLength(1);
      expect(resets[0].status).toBe(204);
    },
  );

  test(
    "profile-retry: a failed first read recovers with Try again in place, without a fresh app launch",
    scenario("profile-retry"),
    async ({ page, request }) => {
      await signIn(page);
      const documents: string[] = [];
      page.on("load", () => documents.push(page.url()));

      await openProfile(page);
      await expect(page.getByText("Something went wrong", { exact: true })).toBeVisible();
      await expect(page.getByRole("alert")).toContainText(/503|unavailable|try again/i);
      await expect(page.getByTestId("profile-name")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Retry loading profile", exact: true }),
      ).toBeVisible();

      await page
        .getByRole("button", { name: "Retry loading profile", exact: true })
        .click();
      await expect(page.getByTestId("profile-name")).toHaveText(AVERY.name);
      await expect(page.getByTestId("profile-email")).toHaveText(AVERY.email);
      await expect(preferenceFields(page).timezone).toHaveValue("UTC");
      await expect(
        page.getByRole("button", { name: "Save profile", exact: true }),
      ).toBeEnabled();

      // Same document throughout: recovery was an in-place refetch.
      expect(documents).toEqual([]);
      const reads = requestsMatching(await readJournal(request), "GET", "/api/users/me");
      expect(reads.map((entry) => entry.status)).toEqual([503, 200]);
    },
  );
});
