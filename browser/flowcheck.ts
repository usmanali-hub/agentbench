/**
 * flowcheck — browser flow checks with state verification after each step.
 *
 * Runs against local fixture pages only. The point is the pattern that
 * survives real stores: dismiss the popup, verify session state, check
 * the cart actually changed, and stop before payment for a human.
 */
import { expect, type Page } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FIXTURE_URL = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), "fixtures", "shop.html"),
).href;

/** Close a blocking dialog if present. Returns true if one was closed. */
export async function dismissPopup(page: Page): Promise<boolean> {
  const close = page.getByRole("button", { name: "No thanks" });
  if (await close.isVisible()) {
    await close.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    return true;
  }
  return false;
}

/** Sign in if needed, then verify state — never assume the click worked. */
export async function ensureSignedIn(page: Page): Promise<void> {
  const session = await page.locator("#session").innerText();
  if (session.includes("signed out")) {
    await page.getByRole("button", { name: "Sign in" }).click();
  }
  await expect(page.locator("#session")).toContainText("signed in");
}

/** Add the first product and verify the cart count changed. */
export async function addFirstItem(page: Page): Promise<number> {
  const before = Number(await page.locator("#cart-count").innerText());
  await page.getByRole("button", { name: "Add to cart" }).first().click();
  await expect(page.locator("#cart-count")).toHaveText(String(before + 1));
  return before + 1;
}

/** Full flow. Stops at payment: a human approves money movement. */
export async function runCheckoutFlow(page: Page): Promise<string> {
  await page.goto(FIXTURE_URL);
  await dismissPopup(page);
  await ensureSignedIn(page);
  const count = await addFirstItem(page);
  const checkout = page.getByRole("button", { name: "Checkout" });
  await expect(checkout).toBeEnabled();
  await checkout.click();
  await expect(page.locator("#status")).toContainText("payment stops here");
  return `checkout reached with ${count} item(s), stopped before payment`;
}
