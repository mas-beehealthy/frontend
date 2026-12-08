/**
 * Auth, route guard and account cache (browser).
 *
 * The route guard, the Better Auth cookie session, the account-scoped data
 * reset on logout and sign-up are all exercised through the real screens:
 * no test login endpoint and no injected storage state.
 */

import { AVERY, BLAIR, expect, scenario, test } from "./support/fixtures";
import {
  goBack,
  openPantryFromHome,
  openProfile,
  openTab,
  signIn,
  signOut,
} from "./support/ui";

test.describe("auth", () => {
  test(
    "sign-in: route guard, wrong password, session survives reload, Profile sign-out",
    scenario("workspace"),
    async ({ page }) => {
      // A signed-out deep link is redirected to sign-in without exposing identity.
      await page.goto("/profile");
      await expect(page).toHaveURL(/\/sign-in$/);
      await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
      await expect(page.getByText(AVERY.name)).toHaveCount(0);
      await expect(page.getByText(AVERY.email)).toHaveCount(0);

      // Wrong password: stays on sign-in and shows the invalid-credentials error.
      await page.getByTestId("sign-in-email").fill(AVERY.email);
      await page.getByTestId("sign-in-password").fill("not-the-password");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("alert")).toContainText(/invalid email or password/i);
      await expect(page).toHaveURL(/\/sign-in$/);
      await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
      await expect(page.getByTestId("home-screen")).toHaveCount(0);

      // Correct password: Home shows Avery's latest confirmed receipt.
      await page.getByTestId("sign-in-password").fill(AVERY.password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByTestId("home-screen")).toBeVisible();
      await expect(page.getByTestId("home-latest-receipt-link")).toContainText("Pantry Market");

      // Reload without clearing state: the browser cookie session persists.
      await page.reload();
      await expect(page.getByTestId("home-screen")).toBeVisible();
      await expect(page.getByTestId("home-latest-receipt-link")).toContainText("Pantry Market");

      // Profile → Sign out returns to sign-in and revokes the cookie.
      await openProfile(page);
      await expect(page.getByTestId("profile-email")).toHaveText(AVERY.email);
      await page.getByRole("button", { name: "Sign out", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
      await expect(page).toHaveURL(/\/sign-in$/);
      await page.reload();
      await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    },
  );

  test(
    "sign-up: short password is disabled; Blair starts with an empty pantry and Blair's identity",
    scenario("workspace"),
    async ({ page }) => {
      // Same browser context as Avery: account-scoped state must not leak.
      await signIn(page);
      await signOut(page);

      await page.getByRole("link", { name: "No account yet? Create one" }).click();
      await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();

      const create = page.getByRole("button", { name: "Create account", exact: true });
      await page.getByTestId("sign-up-name").fill(BLAIR.name);
      await page.getByTestId("sign-up-email").fill(BLAIR.email);
      await page.getByTestId("sign-up-password").fill("short");
      await expect(create).toBeDisabled();
      await expect(page.getByText("Password must be at least 8 characters.")).toBeVisible();

      await page.getByTestId("sign-up-password").fill(BLAIR.password);
      await expect(create).toBeEnabled();
      await create.click();
      await expect(page.getByTestId("home-screen")).toBeVisible();

      // Blair's fresh account: empty pantry, none of Avery's receipts.
      await expect(page.getByText("Scan your first receipt to see it here.")).toBeVisible();
      await expect(page.getByText(/^0 items available/)).toBeVisible();
      await expect(page.getByText("Pantry Market")).toHaveCount(0);

      await openProfile(page);
      await expect(page.getByTestId("profile-name")).toHaveText(BLAIR.name);
      await expect(page.getByTestId("profile-email")).toHaveText(BLAIR.email);
      await expect(page.getByText(AVERY.email)).toHaveCount(0);

      await goBack(page);
      await openTab(page, "Pantry");
      await expect(page.getByTestId("pantry-screen")).toBeVisible();
      await expect(page.getByText("Your pantry is empty.", { exact: true })).toBeVisible();

      // And from Home's basket link as well.
      await openTab(page, "Home");
      await openPantryFromHome(page);
      await expect(page.getByText("Your pantry is empty.", { exact: true })).toBeVisible();
    },
  );
});
