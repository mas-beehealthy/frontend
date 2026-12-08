/**
 * Swaps and the current recommendation (browser).
 *
 * A swap is one card that moves between Suggested, Saved and Dismissed
 * through the real state actions; a rejected save rolls it back to Suggested
 * with the server's message.
 */

import type { Page } from "@playwright/test";

import { expect, scenario, test } from "./support/fixtures";
import { requestsMatching } from "./support/journal";
import {
  journal,
  signIn,
} from "./support/ui";

const CARD = "[data-testid^='swap-card-']";

/** One of the list tabs; its accessible name includes the live count. */
function swapTab(page: Page, label: "Suggested" | "Saved" | "Dismissed") {
  return page.getByRole("tab", { name: new RegExp(`^${label} swaps \\(\\d+\\)$`) });
}

test.describe("swaps and recommendation", () => {
  test(
    "Home recommendation opens Swaps; the card moves Saved → Suggested → Dismissed → Suggested",
    scenario("workspace"),
    async ({ page }) => {
      await signIn(page);
      await expect(page.getByText("Try plain popcorn", { exact: true })).toBeVisible();
      await page.getByTestId("home-recommendation").click();
      await expect(page.getByTestId("swaps-screen")).toBeVisible();

      const card = page.locator(CARD).filter({ hasText: "Plain popcorn" });
      await expect(card).toHaveCount(1);
      await expect(card).toContainText("Potato chips");
      await expect(
        page.getByRole("tab", { name: "Suggested swaps (1)", exact: true }),
      ).toBeVisible();

      // Save: located only in Saved.
      await page
        .getByRole("button", { name: "Save swap to Plain popcorn", exact: true })
        .click();
      await expect(card).toHaveCount(0);
      await expect(
        page.getByRole("tab", { name: "Saved swaps (1)", exact: true }),
      ).toBeVisible();
      await swapTab(page, "Saved").click();
      await expect(card).toHaveCount(1);
      await expect(page.getByText("✓ Saved", { exact: true })).toBeVisible();

      // Remove from saved: back to Suggested.
      await page
        .getByRole("button", { name: "Remove Plain popcorn from saved", exact: true })
        .click();
      await expect(card).toHaveCount(0);
      await swapTab(page, "Suggested").click();
      await expect(card).toHaveCount(1);

      // Dismiss, then restore from Dismissed.
      await page
        .getByRole("button", { name: "Dismiss swap for Potato chips", exact: true })
        .click();
      await expect(card).toHaveCount(0);
      await expect(
        page.getByRole("tab", { name: "Dismissed swaps (1)", exact: true }),
      ).toBeVisible();
      await swapTab(page, "Dismissed").click();
      await expect(card).toHaveCount(1);
      await expect(page.getByText("Dismissed", { exact: true })).toBeVisible();

      await page
        .getByRole("button", { name: "Restore swap to Plain popcorn", exact: true })
        .click();
      await expect(card).toHaveCount(0);
      await swapTab(page, "Suggested").click();
      await expect(card).toHaveCount(1);
    },
  );

  test(
    "swap-rejected: a rejected save shows the server message and the card returns to Suggested, not Saved",
    scenario("swap-rejected"),
    async ({ page, request }) => {
      await signIn(page);
      await page.getByTestId("home-recommendation").click();
      const card = page.locator(CARD).filter({ hasText: "Plain popcorn" });
      await expect(card).toHaveCount(1);

      await page
        .getByRole("button", { name: "Save swap to Plain popcorn", exact: true })
        .click();
      await expect(card.getByRole("alert")).toHaveText("Fixture swap save rejected");
      await expect(card).toHaveCount(1);
      await expect(
        page.getByRole("tab", { name: "Suggested swaps (1)", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("tab", { name: "Saved swaps (0)", exact: true }),
      ).toBeVisible();

      await swapTab(page, "Saved").click();
      await expect(page.getByText("Your ideas, saved here.", { exact: true })).toBeVisible();
      await expect(card).toHaveCount(0);

      const saves = requestsMatching(await journal(request), "PUT", /\/api\/swaps\/[^/]+\/state$/);
      expect(saves).toHaveLength(1);
      expect(saves[0].status).toBe(409);
    },
  );
});
