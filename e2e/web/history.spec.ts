/**
 * Receipt review and history (browser).
 *
 * History reads the fixture's persisted summaries through the real list
 * (filters, cursor pagination), and review/detail use the app's own save,
 * line-edit and delete paths. Web confirmations go through the browser's real
 * dialog.
 */

import { FIXTURE_ORIGIN, expect, scenario, test } from "./support/fixtures";
import { readJournal, requestsMatching } from "./support/journal";
import {
  answerConfirm,
  goBack,
  historyRows,
  journal,
  openHistory,
  openPantryFromHome,
  openTab,
  pantryRows,
  scrollUntil,
  signIn,
  storeField,
} from "./support/ui";

const ROW = "[data-testid^='receipt-row-']";

/** Query parameters of a journaled list read. */
function paramsOf(path: string): URLSearchParams {
  return new URL(path, FIXTURE_ORIGIN).searchParams;
}

test.describe("receipt history", () => {
  test(
    "History: Confirmed excludes drafts and cursor pagination reaches Old Market",
    scenario("workspace"),
    async ({ page, request }) => {
      await signIn(page);
      await openHistory(page);
      await expect(historyRows(page, "Pantry Market")).toHaveCount(1);
      await expect(historyRows(page, "Draft Market")).toHaveCount(1);

      await page.getByTestId("receipts-filter-confirmed").click();
      await expect(historyRows(page, "Draft Market")).toHaveCount(0);
      await expect(historyRows(page, "Pantry Market")).toHaveCount(1);

      // 21 confirmed receipts: the oldest arrives only with the next cursor page.
      await expect(historyRows(page, "Old Market")).toHaveCount(0);
      await scrollUntil(page, page.getByTestId("receipts-list"), async () => {
        await expect(historyRows(page, "Old Market")).toHaveCount(1);
      });
      await expect(page.getByText(/reached the start of your receipt history/)).toBeVisible();

      // Wire: Home's latest receipt read, then history pages of 20 whose cursor
      // stays scoped to the active filter.
      const lists = requestsMatching(await journal(request), "GET", /^\/api\/receipts\?/);
      const home = lists.find((entry) => paramsOf(entry.path).get("limit") === "1");
      expect(home).toBeDefined();
      expect(paramsOf(home?.path ?? "/").get("status")).toBe("confirmed");

      const paged = lists.filter((entry) => paramsOf(entry.path).get("limit") === "20");
      expect(paged.map((entry) => paramsOf(entry.path).get("status"))).toEqual([
        null,
        "confirmed",
        "confirmed",
      ]);
      const cursors = paged.filter((entry) => paramsOf(entry.path).has("cursor"));
      expect(cursors).toHaveLength(1);
      expect(paramsOf(cursors[0].path).get("cursor")).not.toEqual("");
    },
  );

  test(
    "Ready draft: saved Store persists across leave/reopen; Remove this line? honours cancel and accept",
    scenario("workspace"),
    async ({ page }) => {
      await signIn(page);
      await openHistory(page);
      await page.getByTestId("receipts-filter-ready").click();
      await page
        .getByRole("button", { name: "Review Draft Market receipt", exact: true })
        .click();

      const store = storeField(page);
      await expect(store).toHaveValue("Draft Market");
      await store.fill("Edited Market");
      await page.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(page.getByText("Draft saved · version 4", { exact: true })).toBeVisible();

      // Add a line, cancel its removal: both lines persist.
      await page.getByText("+ Add missing item", { exact: true }).click();
      await expect(page.getByText("Items (2)", { exact: true })).toBeVisible();
      const added = page.getByRole("button", { name: "New item, Unmatched", exact: true });
      await added.click();
      await expect(page.getByText("Edit item", { exact: true })).toBeVisible();
      await answerConfirm(
        page,
        "dismiss",
        { title: "Remove this line?" },
        () => page.getByRole("button", { name: /Remove this line$/ }).click(),
      );
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await expect(page.getByText("Items (2)", { exact: true })).toBeVisible();
      await expect(added).toBeVisible();

      // Accept: only the original parsed line remains.
      await added.click();
      await answerConfirm(
        page,
        "accept",
        { title: "Remove this line?" },
        () => page.getByRole("button", { name: /Remove this line$/ }).click(),
      );
      await expect(page.getByText("Items (1)", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /^OAT SNK, / })).toBeVisible();
      await expect(added).toHaveCount(0);
      await expect(page.getByText("Edit item", { exact: true })).toHaveCount(0);

      // The saved store name survives leaving and reopening the draft.
      await goBack(page);
      await expect(page.getByTestId("receipts-list")).toBeVisible();
      await expect(historyRows(page, "Edited Market")).toHaveCount(1);
      await expect(historyRows(page, "Draft Market")).toHaveCount(0);
      await page
        .getByRole("button", { name: "Review Edited Market receipt", exact: true })
        .click();
      await expect(storeField(page)).toHaveValue("Edited Market");
    },
  );

  test(
    "Confirmed receipt: cancel keeps it; accepting Delete removes it from History and Rolled oats from Pantry",
    scenario("workspace"),
    async ({ page, request }) => {
      await signIn(page);
      await openHistory(page);
      await page.getByTestId("receipts-filter-confirmed").click();
      const unrelated = historyRows(page, "Fixture Market 01");
      await expect(historyRows(page, "Pantry Market")).toHaveCount(1);
      await expect(unrelated).toBeVisible();

      await historyRows(page, "Pantry Market").click();
      await expect(page.getByText("Receipt details", { exact: true })).toBeVisible();
      await expect(page.getByText("Rolled oats", { exact: true }).first()).toBeVisible();

      const deleteReceipt = () =>
        page.getByRole("button", { name: "Delete receipt", exact: true }).click();
      const warning = {
        title: "Delete receipt?",
        message: /removes its items from your pantry/,
      };

      await answerConfirm(page, "dismiss", warning, deleteReceipt);
      await expect(page.getByText("Receipt details", { exact: true })).toBeVisible();
      expect(
        requestsMatching(await readJournal(request), "DELETE", /\/api\/receipts\/[^/?]+$/),
      ).toHaveLength(0);

      await answerConfirm(page, "accept", warning, deleteReceipt);
      await expect(page.getByTestId("receipts-list")).toBeVisible();
      await expect(historyRows(page, "Pantry Market")).toHaveCount(0);
      await expect(unrelated).toBeVisible();

      const deletes = requestsMatching(
        await journal(request),
        "DELETE",
        /\/api\/receipts\/[^/?]+$/,
      );
      expect(deletes).toHaveLength(1);
      expect(deletes[0].status).toBe(204);

      // The receipt's pantry contribution went with it; unrelated data stays.
      await goBack(page);
      await openPantryFromHome(page);
      await expect(page.getByText("Rolled oats", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Your pantry is empty.", { exact: true })).toBeVisible();
      expect(await pantryRows(page).count()).toBe(0);
      await openTab(page, "Home");
      await expect(page.getByTestId("home-basket-summary")).toContainText(
        "0 items available",
      );
    },
  );
});
