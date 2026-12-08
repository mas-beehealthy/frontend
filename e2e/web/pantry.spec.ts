/**
 * Pantry (browser).
 *
 * Quantity edits are absolute PATCHes, "Use qty" is the non-idempotent partial
 * consume, and Remove is the 204 remove. A dropped consume response must be
 * reconciled by refetch, never replayed.
 */

import { expect, scenario, test } from "./support/fixtures";
import { requestsMatching } from "./support/journal";
import {
  journal,
  openPantryFromHome,
  openTab,
  pantryRows,
  signIn,
} from "./support/ui";

const ROW_CHANGED = /confirm that change — refreshed to check/;

test.describe("pantry", () => {
  test(
    "edits persist across leave/reopen; Use qty consumes; Remove empties the pantry and clears the Home basket",
    scenario("workspace"),
    async ({ page, request }) => {
      await signIn(page);
      await openPantryFromHome(page);
      const row = pantryRows(page).filter({ hasText: "Rolled oats" });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("Qty: 3");

      // Absolute quantity + use-by date.
      await row.getByRole("button", { name: "Edit Rolled oats", exact: true }).click();
      await row.getByTestId(/^pantry-edit-qty-/).fill("4");
      await row.getByTestId(/^pantry-edit-expiry-/).fill("2030-06-15");
      await row
        .getByRole("button", { name: "Save changes to Rolled oats", exact: true })
        .click();
      await expect(row).toContainText("Qty: 4");
      await expect(row).toContainText("Use by 2030-06-15");

      // Leave and reopen: the values come back from the server.
      await openTab(page, "Home");
      await openTab(page, "Pantry");
      await expect(page.getByTestId("pantry-screen")).toBeVisible();
      await expect(row).toContainText("Qty: 4");
      await expect(row).toContainText("Use by 2030-06-15");

      // Partial consume of 1.5 from 4.
      await row
        .getByLabel("Quantity to use up from Rolled oats", { exact: true })
        .fill("1.5");
      await row
        .getByRole("button", { name: "Use up quantity of Rolled oats", exact: true })
        .click();
      await expect(row).toContainText("Qty: 2.5");

      // Home's basket derives from the available row.
      await openTab(page, "Home");
      await expect(page.getByTestId("home-basket-summary")).toContainText("1 item available");
      await openTab(page, "Pantry");

      await row.getByRole("button", { name: "Remove Rolled oats", exact: true }).click();
      await expect(row).toHaveCount(0);
      await expect(page.getByText("Your pantry is empty.", { exact: true })).toBeVisible();

      await openTab(page, "Home");
      await expect(page.getByTestId("home-basket-summary")).toContainText(
        "0 items available",
      );

      // Wire: one absolute PATCH, one consume, one 204 remove.
      const requests = await journal(request);
      expect(requestsMatching(requests, "PATCH", /\/api\/pantry\/[^/]+$/)).toHaveLength(1);
      const consumes = requestsMatching(
        requests,
        "POST",
        /\/api\/pantry\/[^/]+\/consume$/,
      );
      expect(consumes).toHaveLength(1);
      expect(consumes[0].status).toBe(200);
      const removes = requestsMatching(requests, "POST", /\/api\/pantry\/[^/]+\/remove$/);
      expect(removes).toHaveLength(1);
      expect(removes[0].status).toBe(204);
    },
  );

  test(
    "pantry-drop: a dropped consume response reconciles to the server quantity without replaying",
    scenario("pantry-drop"),
    async ({ page, request }) => {
      await signIn(page);
      await openPantryFromHome(page);
      const row = pantryRows(page).filter({ hasText: "Rolled oats" });
      await expect(row).toContainText("Qty: 3");

      await row.getByLabel("Quantity to use up from Rolled oats", { exact: true }).fill("1");
      await row
        .getByRole("button", { name: "Use up quantity of Rolled oats", exact: true })
        .click();
      await expect(row).toContainText(ROW_CHANGED);
      await expect(row).toContainText("Qty: 2");

      // Exactly one consume reached the fixture; the committed one was dropped.
      const consumes = requestsMatching(
        await journal(request),
        "POST",
        /\/api\/pantry\/[^/]+\/consume$/,
      );
      expect(consumes).toHaveLength(1);
      expect(consumes[0]).toMatchObject({ outcome: "dropped", committed: true });
    },
  );
});
