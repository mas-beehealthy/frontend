/**
 * Scan → match → confirm → inventory, plus receipt retry/consistency (browser).
 *
 * The photo always enters through the real file chooser and the fixture's
 * synthetic JPEG; confirmations use the app's real request paths. Wire-level
 * expectations that have no UI (poll sequence, header hygiene, idempotent
 * replay) are read from the fixture's request journal.
 */

import type { Page } from "@playwright/test";

import { expect, scenario, test } from "./support/fixtures";
import { readJournal, requestsMatching } from "./support/journal";
import {
  answerConfirm,
  expectReceiptRead,
  goBack,
  historyRows,
  importReceiptPhoto,
  journal,
  matchOatCereal,
  openHistory,
  openPantryFromHome,
  openReviewFromScan,
  openScanFromHome,
  openTab,
  pantryRows,
  signIn,
  storeField,
} from "./support/ui";

const READY_SUMMARY = "Read 1 item, 1 needs a check";

/** Signs in and lands on Scan's ready summary for a freshly imported receipt. */
async function importReceipt(page: Page): Promise<void> {
  await signIn(page);
  await openScanFromHome(page);
  await importReceiptPhoto(page);
  await expectReceiptRead(page);
}

test.describe("scan → match → confirm → inventory", () => {
  test(
    "imports the synthetic JPEG, matches Oat cereal, confirms, and Pantry reflects it",
    scenario("empty"),
    async ({ page, request }) => {
      await importReceipt(page);

      await openReviewFromScan(page);

      // An empty store blocks confirmation through form validation.
      const store = storeField(page);
      const confirm = page.getByRole("button", {
        name: "Confirm & add to pantry",
        exact: true,
      });
      await expect(confirm).toBeEnabled();
      await store.clear();
      await expect(store).toHaveValue("");
      await expect(confirm).toBeDisabled();
      await expect(page.getByText("Check these fields", { exact: true })).toBeVisible();
      await store.fill("Fixture Grocer");
      await expect(confirm).toBeEnabled();
      await expect(page.getByText("Check these fields", { exact: true })).toHaveCount(0);

      await matchOatCereal(page);
      await confirm.click();
      await expect(page.getByText("Receipt saved", { exact: true })).toBeVisible();

      // Read-only confirmed detail: store, line, quantity and the uploaded image.
      await page.getByRole("button", { name: "View receipt", exact: true }).click();
      await expect(page.getByText("Receipt details", { exact: true })).toBeVisible();
      const detail = page.getByTestId("receipt-detail");
      await expect(detail.getByText("Fixture Grocer", { exact: true })).toBeVisible();
      await expect(detail.getByText("Confirmed", { exact: true })).toBeVisible();
      await expect(detail.getByText("OAT SNK", { exact: true })).toBeVisible();
      await expect(detail.getByText("×2", { exact: true })).toBeVisible();
      await expect(detail.getByText(/Read-only · confirmed receipts/)).toBeVisible();
      const image = detail.getByTestId("receipt-image");
      await expect(image).toBeVisible();
      await expect
        .poll(() => image.locator("img").evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBeGreaterThan(0);

      // In-app back to Home: latest receipt and basket refresh, then Pantry.
      await goBack(page);
      await openTab(page, "Home");
      await expect(page.getByTestId("home-screen")).toBeVisible();
      await expect(page.getByTestId("home-latest-receipt-link")).toContainText("Fixture Grocer");
      await expect(page.getByTestId("home-basket-summary")).toContainText("1 item available");
      await openPantryFromHome(page);
      await expect(pantryRows(page)).toHaveCount(1);
      await expect(pantryRows(page)).toContainText("OAT SNK");
      await expect(pantryRows(page)).toContainText("Oat cereal");
      await expect(pantryRows(page)).toContainText("Qty: 2");

      // Wire: one processing poll that stays `processing`, one that reports
      // `ready`, then the full resource; the storage PUT carried no auth or
      // idempotency headers.
      const requests = await journal(request);
      const polls = requestsMatching(requests, "GET", /\/api\/receipts\/[^/]+\/status$/);
      expect(polls.map((poll) => poll.receiptStatus)).toEqual(["processing", "ready"]);
      expect(polls[0].retryAfterMs).toBe(1000);
      const puts = requestsMatching(requests, "PUT", /^\/__e2e\/storage\//);
      expect(puts).toHaveLength(1);
      expect(puts[0].sentHeaders).toEqual({ cookie: false, authorization: false, idempotencyKey: false });
      const allocations = requestsMatching(requests, "POST", "/api/receipts/upload");
      expect(allocations).toHaveLength(1);
      expect(allocations[0].sentHeaders).toMatchObject({ cookie: true, idempotencyKey: true });
      const confirmations = requestsMatching(requests, "POST", "/api/receipts");
      expect(confirmations).toHaveLength(1);
      expect(confirmations[0].sentHeaders).toMatchObject({ cookie: true, idempotencyKey: true });
    },
  );

  test(
    "Retake photo?: dismiss keeps the read receipt; accept returns to import and the draft stays in History",
    scenario("empty"),
    async ({ page }) => {
      await importReceipt(page);

      await answerConfirm(page, "dismiss", { title: "Retake photo?" }, () =>
        page.getByRole("button", { name: "Retake", exact: true }).click(),
      );
      await expect(page.getByText(READY_SUMMARY)).toBeVisible();

      await answerConfirm(page, "accept", { title: "Retake photo?" }, () =>
        page.getByRole("button", { name: "Retake", exact: true }).click(),
      );
      await expect(page.getByText("Choose a clear photo of your receipt.")).toBeVisible();
      await expect(page.getByText(READY_SUMMARY)).toHaveCount(0);

      // The parsed receipt was persisted as a ready draft before the retake.
      await openTab(page, "Home");
      await openHistory(page);
      await page.getByTestId("receipts-filter-ready").click();
      await expect(historyRows(page, "Fixture Grocer")).toHaveCount(1);
      await expect(historyRows(page, "Fixture Grocer")).toContainText("Ready to review");
    },
  );
});

test.describe("receipt retry and consistency", () => {
  test(
    "upload-retry: Retry upload reuses the allocation key and allocates exactly once",
    scenario("upload-retry"),
    async ({ page, request }) => {
      await signIn(page);
      await openScanFromHome(page);
      await importReceiptPhoto(page);
      await expect(page.getByText("Something needs attention", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Retry upload", exact: true }).click();
      await expectReceiptRead(page);

      const requests = await journal(request);
      const allocations = requestsMatching(requests, "POST", "/api/receipts/upload");
      expect(allocations.map((entry) => entry.status)).toEqual([500, 201]);
      expect(allocations[1].replay).toEqual({ repeatedKey: true, identicalBody: true });
      expect(allocations.map(({ writes }) => writes?.allocations)).toEqual([0, 1]);
      expect(requestsMatching(requests, "PUT", /^\/__e2e\/storage\//)).toHaveLength(1);
    },
  );

  test(
    "draft-conflict: a version conflict keeps the local edit; Use server values adopts Server Market at version 4",
    scenario("draft-conflict"),
    async ({ page, request }) => {
      await signIn(page);
      await openHistory(page);
      await page.getByTestId("receipts-filter-ready").click();
      await page
        .getByRole("button", { name: "Review Draft Market receipt", exact: true })
        .click();
      const store = storeField(page);
      await expect(store).toHaveValue("Draft Market");
      await expect(page.getByText("Draft saved · version 3", { exact: true })).toBeVisible();

      await store.fill("Edited Market");
      await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Save draft", exact: true }).click();

      // Conflict banner, and the local edit is still on screen.
      await expect(page.getByText(/changed on the server/)).toBeVisible();
      await expect(page.getByText("VERSION_CONFLICT")).toBeVisible();
      await expect(store).toHaveValue("Edited Market");

      await page.getByRole("button", { name: "Use server values", exact: true }).click();
      await expect(store).toHaveValue("Server Market");
      await expect(page.getByText("Draft saved · version 4", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Use server values", exact: true }),
      ).toHaveCount(0);

      // Wire: one rejected PATCH, then the refresh that returned version 4.
      const patches = requestsMatching(await readJournal(request), "PATCH", /\/api\/receipts\/[^/]+$/);
      expect(patches).toHaveLength(1);
      expect(patches[0].status).toBe(409);
    },
  );

  test(
    "confirm-retry: a lost confirmation response freezes editing; Retry confirmation replays it once",
    scenario("confirm-retry"),
    async ({ page, request }) => {
      await importReceipt(page);
      await openReviewFromScan(page);
      await matchOatCereal(page);

      await page
        .getByRole("button", { name: "Confirm & add to pantry", exact: true })
        .click();
      await expect(page.getByText("Confirmation not confirmed yet", { exact: true })).toBeVisible();
      const retry = page.getByRole("button", { name: "Retry confirmation", exact: true });
      await expect(retry).toBeEnabled();
      // Editing is frozen while the first attempt's outcome is unknown.
      await expect(storeField(page)).not.toBeEditable();
      await expect(page.getByText("+ Add missing item")).toHaveCount(0);

      await retry.click();
      await expect(page.getByText("Receipt saved", { exact: true })).toBeVisible();

      // The replay used the identical key and body and committed once.
      const confirmations = requestsMatching(await journal(request), "POST", "/api/receipts");
      expect(confirmations).toHaveLength(2);
      expect(confirmations.map(({ status }) => status)).toEqual([null, 200]);
      expect(confirmations[1].replay).toEqual({ repeatedKey: true, identicalBody: true });
      expect(confirmations.map(({ writes }) => writes?.confirmations)).toEqual([1, 1]);
      expect(confirmations.map(({ writes }) => writes?.pantryRows)).toEqual([1, 1]);

      await page.getByRole("button", { name: "View receipt", exact: true }).click();
      await expect(page.getByText("Receipt details", { exact: true })).toBeVisible();
      await goBack(page);
      await openTab(page, "Home");
      await openPantryFromHome(page);
      await expect(pantryRows(page)).toHaveCount(1);
      await expect(pantryRows(page)).toContainText("Qty: 2");
    },
  );
});
