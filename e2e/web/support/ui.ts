/**
 * UI steps shared by the browser specs. Everything here drives the real app:
 * forms, buttons, the tab bar, the browser's own file chooser and confirm
 * dialog. No test login endpoint, no injected state, no patched globals.
 */

import { existsSync } from "node:fs";

import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import { AVERY, RECEIPT_JPEG } from "./fixtures";
import { readJournal, type JournalEntry } from "./journal";

export type Account = { email: string; password: string };

/** Signs in through the real form and waits for Home. Starts from a fresh document. */
export async function signIn(page: Page, account: Account = AVERY): Promise<void> {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await page.getByTestId("sign-in-email").fill(account.email);
  await page.getByTestId("sign-in-password").fill(account.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByTestId("home-screen")).toBeVisible();
}

/** Signs out from Profile and waits for the sign-in screen. */
export async function signOut(page: Page): Promise<void> {
  await openProfile(page);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
}

type Tab = "Home" | "Scan" | "Food swaps" | "Pantry";

/** Switches bottom tabs (only visible on tab screens). */
export async function openTab(page: Page, name: Tab): Promise<void> {
  await page.getByRole("tab", { name: new RegExp(`${name}$`) }).click();
}

/** Home header → Profile (read-only identity + preferences + sign-out). */
export async function openProfile(page: Page): Promise<void> {
  await page.getByTestId("home-profile-link").click();
  await expect(page.getByTestId("profile-screen")).toBeVisible();
}

/** Home basket card → Pantry. */
export async function openPantryFromHome(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Open pantry", exact: true }).click();
  await expect(page.getByTestId("pantry-screen")).toBeVisible();
}

/** Home latest-receipt card → Receipts history. */
export async function openHistory(page: Page): Promise<void> {
  await page.getByTestId("home-receipt-history-link").click();
  await expect(page.getByTestId("receipts-list")).toBeVisible();
}

/** Uses the in-app back control of the current pushed screen. */
export async function goBack(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^(Go back|‹ Back)$/ }).click();
}

/** Home → Scan tab, asserting the web import-only capture UI. */
export async function openScanFromHome(page: Page): Promise<void> {
  await page.getByTestId("home-scan-link").click();
  await expect(page.getByText("Scan your receipt", { exact: true })).toBeVisible();
  await expect(page.getByText("Choose a clear photo of your receipt.")).toBeVisible();
}

/** Drives the real file chooser with the fixture's synthetic receipt. */
export async function importReceiptPhoto(page: Page): Promise<void> {
  if (!existsSync(RECEIPT_JPEG)) {
    throw new Error(
      `Missing ${RECEIPT_JPEG}; the fixture-owned synthetic receipt must exist before the browser suite runs.`,
    );
  }
  const chooserReady = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import photo", exact: true }).click();
  await (await chooserReady).setFiles(RECEIPT_JPEG);
}

/** Scan's ready summary once the fixture has read the synthetic receipt. */
export function expectReceiptRead(page: Page): Promise<void> {
  return expect(page.getByText("Read 1 item, 1 needs a check")).toBeVisible({
    timeout: 30_000,
  });
}

/** Scan ready card → Review screen, with the parsed draft loaded. */
export async function openReviewFromScan(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Review receipt", exact: true }).click();
  await expect(storeField(page)).toHaveValue("Fixture Grocer");
}

export function storeField(page: Page): Locator {
  return page.getByLabel("Store", { exact: true });
}

/**
 * "Review next" → the unmatched OAT SNK line → search `oat` → pick the
 * OpenNutrition `Oat cereal` reference (resolved to a catalog food) → Done.
 * Asserts the matched chip on the review list afterwards.
 */
export async function matchOatCereal(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Review next", exact: true }).click();
  await expect(page.getByText("Edit item", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Choose food", exact: true }).click();
  await expect(page.getByText("Choose a food", { exact: true })).toBeVisible();
  const search = page.getByLabel("Search foods");
  await page.getByRole("button", { name: "Clear search", exact: true }).click();
  await expect(search).toHaveValue("");
  await search.pressSequentially("oat");
  await expect(search).toHaveValue("oat");
  const option = page.getByRole("button", { name: /^Oat cereal/ });
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.getByText("Choose a food", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change food", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("Edit item", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "OAT SNK, Oat cereal" })).toBeVisible();
  await expect(page.getByText("All items look good", { exact: true })).toBeVisible();
}

/**
 * Runs `trigger` and answers the browser's real `confirm` dialog. The web
 * confirmation helper shows the title and a blank line before the message.
 */
export async function answerConfirm(
  page: Page,
  action: "accept" | "dismiss",
  copy: { title: string; message?: RegExp },
  trigger: () => Promise<void>,
): Promise<void> {
  const answer = page.waitForEvent("dialog", { timeout: 10_000 }).then(async (dialog) => {
    try {
      expect(dialog.type(), "web confirmations use window.confirm").toBe("confirm");
      expect(dialog.message()).toContain(copy.title + "\n\n");
      if (copy.message) expect(dialog.message()).toMatch(copy.message);
    } catch (error) {
      await dialog.dismiss();
      throw error;
    }
    if (action === "accept") await dialog.accept();
    else await dialog.dismiss();
  });
  await Promise.all([answer, trigger()]);
}

/** History rows for the given store, in list order. */
export function historyRows(page: Page, store: string): Locator {
  return page.locator("[data-testid^='receipt-row-']").filter({ hasText: store });
}

/** The Pantry rows currently listed. */
export function pantryRows(page: Page): Locator {
  return page.locator("[data-testid^='pantry-row-']");
}

/** Scrolls the focused list until `condition` holds (web cursor pagination). */
export async function scrollUntil(page: Page, area: Locator, condition: () => Promise<void>) {
  await area.hover();
  await expect(async () => {
    await page.mouse.wheel(0, 1600);
    await condition();
  }).toPass({ timeout: 20_000 });
}

/** The fixture's request journal since the last scenario reset. */
export async function journal(request: APIRequestContext): Promise<JournalEntry[]> {
  return readJournal(request);
}
