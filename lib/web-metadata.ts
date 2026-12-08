export const appName = "BeeHealthy";
export const appDescription =
  "Turn grocery receipts into a pantry and discover healthier food swaps.";

const pageTitles: Readonly<Record<string, string>> = {
  "/sign-in": "Sign in",
  "/sign-up": "Create an account",
  "/scan": "Scan a receipt",
  "/swaps": "Food swaps",
  "/pantry": "Pantry",
  "/review_receipt": "Review receipt",
  "/receipts": "Receipt history",
  "/profile": "Profile",
};

export function getPageTitle(pathname = "/") {
  const path = pathname.replace(/\/+$/, "") || "/";
  const label = /^\/receipts\/[^/]+$/.test(path) ? "Receipt details" : pageTitles[path];
  return label ? `${label} | ${appName}` : appName;
}
