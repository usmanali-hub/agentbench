/**
 * ShopperOS browser automation vs the local storefront fixture.
 * Every success is verified cart-page state; every failure mode is
 * injected by the fixture (?fail=...) and must be detected/recovered.
 * Local fixture only: not production testing on live stores.
 */
import { expect, test } from "@playwright/test";
import { startStorefront, type FailMode, type Storefront } from "../storefront.ts";
import { BrowserShopper, BrowserShopperError } from "../shopper-browser.ts";
import { parseRun } from "../../src/traces.ts";

let store: Storefront;
test.beforeAll(async () => { store = await startStorefront(0); });
test.afterAll(async () => { await store.close(); });

const shopper = (page: any, failMode?: FailMode, verifyTimeoutMs?: number) =>
  new BrowserShopper(page, store.url, {
    ...(failMode ? { failMode } : {}),
    ...(verifyTimeoutMs ? { verifyTimeoutMs } : {}),
    artifactDir: "test-results/browser-artifacts",
  });

test("happy path: search, detail, add verified by product ID+qty, checkout stops before payment", async ({ page }) => {
  const s = shopper(page);
  await s.login();
  const found = await s.search("running shoes");
  expect(found.map((p) => p.id)).toContain("shoe-run-1");
  expect(found.find((p) => p.id === "shoe-run-1")?.priceUsd).toBe(89.99);
  const detail = await s.openProduct("shoe-run-1");
  expect(detail).toMatchObject({ name: "Velocity Runner", priceUsd: 89.99, available: true });
  const added = await s.addToCart("shoe-run-1", { quantity: 2, size: "10" });
  expect(added.verified).toBe(true);
  expect(added.cart).toEqual([expect.objectContaining({ productId: "shoe-run-1", quantity: 2 })]);
  expect((await s.prepareCheckout()).status).toBe("approval_required");
  const trace = s.trace("cart:shoe-run-1x2", "cart:shoe-run-1x2");
  expect(parseRun(JSON.parse(JSON.stringify(trace))).actualOutcome).toBe("cart:shoe-run-1x2");
});

test("popup blocks, dismissed, then add verified", async ({ page }) => {
  const s = shopper(page, "popup");
  const added = await s.addToCart("bag-1");
  expect(added.cart).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
  expect(s.log.some((l) => l.category === "popup_blocked")).toBe(true);
});

test("product unavailable: reported, cart verified unchanged, no success claim", async ({ page }) => {
  const s = shopper(page, "unavailable");
  await expect(s.addToCart("bag-1")).rejects.toMatchObject({ category: "product_unavailable" });
  expect(await s.getCart()).toEqual([]);
});

test("wrong quantity detected and corrected, then re-verified", async ({ page }) => {
  const s = shopper(page, "wrong-qty");
  const added = await s.addToCart("bag-1", { quantity: 1 });
  expect(added.cart).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
  expect(s.log.some((l) => l.category === "wrong_quantity")).toBe(true);
  expect(added.retries).toBeGreaterThan(0);
});

test("session expires mid-add: re-login, re-read, retry, verified", async ({ page }) => {
  const s = shopper(page, "session-expired");
  await s.login();
  const added = await s.addToCart("bag-1");
  expect(added.cart).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
  expect(s.log.some((l) => l.category === "session_expired")).toBe(true);
  expect(await s.isSignedIn()).toBe(true);
});

test("unexpected navigation detected, cart re-read before retry, verified", async ({ page }) => {
  const s = shopper(page, "unexpected-nav");
  const added = await s.addToCart("bag-1");
  expect(added.cart).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
  expect(s.log.some((l) => l.category === "unexpected_navigation")).toBe(true);
});

test("delayed response: polling verifies success, no double add", async ({ page }) => {
  const s = shopper(page, "delayed");
  const added = await s.addToCart("bag-1");
  expect(added.cart).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
});

test("cart timeout: detected, recovery polls state, item added exactly once", async ({ page }) => {
  const s = shopper(page, "cart-timeout", 900);
  const added = await s.addToCart("bag-1");
  expect(added.cart).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
  expect(s.log.some((l) => l.category === "cart_timeout")).toBe(true);
});

test("session + cart persist via storageState in a new context", async ({ page, browser }) => {
  const s = shopper(page);
  await s.login();
  await s.addToCart("bag-1");
  const state = await page.context().storageState();
  const ctx2 = await browser.newContext({ storageState: state });
  const page2 = await ctx2.newPage();
  const s2 = shopper(page2);
  await page2.goto(store.url + "/");
  expect(await s2.isSignedIn()).toBe(true);
  expect(await s2.getCart()).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
  await ctx2.close();
});

test("failure artifacts: screenshot + log written on unavailable", async ({ page }) => {
  const s = shopper(page, "unavailable");
  const err = await s.addToCart("bag-1").catch((e) => e);
  expect(err).toBeInstanceOf(BrowserShopperError);
  const fs = await import("node:fs");
  const files = fs.readdirSync("test-results/browser-artifacts");
  expect(files.some((f) => f.endsWith(".png"))).toBe(true);
  expect(files.some((f) => f.endsWith(".log.json"))).toBe(true);
});

test("browser disconnect: closed page classified, no success claim", async ({ page }) => {
  const s = shopper(page);
  await s.login();
  await page.close();
  const err = await s.addToCart("bag-1").catch((e) => e);
  expect(err).toBeInstanceOf(BrowserShopperError);
  expect(err.category).toBe("browser_disconnected");
});
