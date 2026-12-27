/** Playwright tests against the local fixture shop. No network, no real store. */
import { expect, test } from "@playwright/test";

import {
  FIXTURE_URL,
  addFirstItem,
  dismissPopup,
  ensureSignedIn,
  runCheckoutFlow,
} from "../flowcheck.ts";

test("popup blocks then dismisses", async ({ page }) => {
  await page.goto(FIXTURE_URL);
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await dismissPopup(page)).toBe(true);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("session state verified", async ({ page }) => {
  await page.goto(FIXTURE_URL);
  await dismissPopup(page);
  await ensureSignedIn(page);
  // Reload: session must survive, and the check must see it without re-login.
  await page.reload();
  await dismissPopup(page);
  await ensureSignedIn(page);
});

test("cart count actually changes", async ({ page }) => {
  await page.goto(FIXTURE_URL);
  await dismissPopup(page);
  expect(await addFirstItem(page)).toBe(1);
  expect(await addFirstItem(page)).toBe(2);
});

test("checkout disabled until cart has item", async ({ page }) => {
  await page.goto(FIXTURE_URL);
  await dismissPopup(page);
  await expect(page.getByRole("button", { name: "Checkout" })).toBeDisabled();
  await addFirstItem(page);
  await expect(page.getByRole("button", { name: "Checkout" })).toBeEnabled();
});

test("full flow stops before payment", async ({ page }) => {
  const result = await runCheckoutFlow(page);
  expect(result).toContain("stopped before payment");
});
