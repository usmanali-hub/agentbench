/**
 * Browser shopper worker: Playwright against the local storefront fixture.
 *
 * Central rule, same as the service layer: a click is a claim, verified
 * browser state is the proof. addToCart returns success only after the
 * cart page shows the product ID at the expected quantity. Failure
 * shapes are detected by URL/heading/DOM state, recovered where safe
 * (dismiss popup, re-login, correct quantity, re-read before any retry
 * so an item is never double-added), and otherwise reported with a
 * category, screenshot, and log. Checkout stops before payment.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { TraceRecorder, type ShopperTrace } from "../src/shopper/trace.ts";
import type { FailMode } from "./storefront.ts";

export interface BrowserCartItem { productId: string; quantity: number }
export interface BrowserProduct { id: string; name: string; priceUsd: number }

export function classifyBrowserError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/closed|disconnected|target page|browser has been closed/i.test(m)) return "browser_disconnected";
  if (/timeout/i.test(m)) return "cart_timeout";
  return "tool_error";
}

export class BrowserShopperError extends Error {
  category: string;
  constructor(category: string, message: string) {
    super(message); this.name = "BrowserShopperError"; this.category = category;
  }
}

interface StepLog {
  action: string; ok: boolean; category?: string; detail: string; retries: number;
}

export class BrowserShopper {
  page: Page;
  baseUrl: string;
  failMode?: FailMode;
  artifactDir?: string;
  verifyTimeoutMs: number;
  log: StepLog[] = [];
  #recorder: TraceRecorder;
  #artifactSeq = 0;

  constructor(page: Page, baseUrl: string, opts: {
    failMode?: FailMode; artifactDir?: string; verifyTimeoutMs?: number; taskId?: string;
  } = {}) {
    this.page = page;
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.failMode = opts.failMode;
    this.artifactDir = opts.artifactDir;
    this.verifyTimeoutMs = opts.verifyTimeoutMs ?? 4000;
    this.#recorder = new TraceRecorder(
      opts.taskId ?? `browser-${Date.now()}`, "browser shopping task",
      "playwright", "fixture-storefront",
    );
  }

  assertConnected(): void {
    if (this.page.isClosed())
      throw new BrowserShopperError("browser_disconnected",
        "Browser page closed/disconnected; state unknown, not claiming success");
  }

  #url(path: string): string {
    const u = new URL(path, this.baseUrl);
    if (this.failMode && !u.searchParams.has("fail")) u.searchParams.set("fail", this.failMode);
    return u.href;
  }

  async #record(action: string, ok: boolean, detail: string, retries = 0, category?: string) {
    this.log.push({ action, ok, detail, retries, ...(category ? { category } : {}) });
    this.#recorder.record({
      tool: action, args: {}, ok, retries,
      ...(ok ? { verification: detail } : {}),
      ...(category ? { failureCategory: category } : {}),
      startedAt: new Date().toISOString(), durationMs: 0,
    });
    if (!ok && this.artifactDir) await this.#saveArtifacts(action, category ?? "failure", detail);
  }

  async #saveArtifacts(action: string, category: string, detail: string) {
    await mkdir(this.artifactDir!, { recursive: true });
    const base = join(this.artifactDir!, `${++this.#artifactSeq}-${action}-${category}`);
    await this.page.screenshot({ path: `${base}.png` }).catch(() => undefined);
    await writeFile(`${base}.log.json`, JSON.stringify({
      action, category, detail, url: this.page.url(), log: this.log,
    }, null, 2));
  }

  /** Dismiss a blocking popup if present. Returns true if one was closed. */
  async dismissPopup(): Promise<boolean> {
    const close = this.page.getByRole("button", { name: "No thanks" });
    if (await close.isVisible().catch(() => false)) {
      await close.click();
      await this.page.getByRole("dialog").waitFor({ state: "detached", timeout: 2000 }).catch(() => undefined);
      await this.#record("dismiss_popup", true, "popup dismissed and verified gone", 1, "popup_blocked");
      return true;
    }
    return false;
  }

  async login(username = "user-1"): Promise<void> {
    this.assertConnected();
    await this.page.goto(this.#url("/login"));
    await this.dismissPopup();
    await this.page.getByLabel("Username").fill(username);
    await this.page.getByRole("button", { name: "Sign in" }).click();
    await this.page.locator("#session").filter({ hasText: "signed in" })
      .waitFor({ timeout: this.verifyTimeoutMs });
    await this.#record("login", true, `session verified signed in as ${username}`);
  }

  async isSignedIn(): Promise<boolean> {
    const text = await this.page.locator("#session").innerText().catch(() => "");
    return text.includes("signed in");
  }

  async search(query: string): Promise<BrowserProduct[]> {
    this.assertConnected();
    await this.page.goto(this.#url(`/?q=${encodeURIComponent(query)}`));
    await this.dismissPopup();
    const cards = this.page.getByTestId("product");
    const out: BrowserProduct[] = [];
    for (let i = 0; i < await cards.count(); i++) {
      const card = cards.nth(i);
      const id = await card.getAttribute("data-product-id");
      const name = (await card.getByRole("link").innerText()).trim();
      const price = Number((await card.getByTestId("price").innerText()).replace(/[^0-9.]/g, ""));
      if (id) out.push({ id, name, priceUsd: price });
    }
    await this.#record("search_products", true, `search "${query}" returned ${out.length} product(s) from DOM`);
    return out;
  }

  async openProduct(productId: string): Promise<{ name: string; priceUsd: number; available: boolean }> {
    await this.page.goto(this.#url(`/product/${productId}`));
    await this.dismissPopup();
    const heading = this.page.getByTestId("product-name");
    if (await heading.count() === 0)
      throw new BrowserShopperError("unexpected_navigation",
        `Expected product page for ${productId}, landed on ${this.page.url()}`);
    const name = (await heading.innerText()).trim();
    const priceUsd = Number((await this.page.getByTestId("price").innerText()).replace(/[^0-9.]/g, ""));
    const available = await this.page.getByTestId("unavailable").count() === 0;
    await this.#record("get_product", true, `${productId} detail verified: ${name} $${priceUsd} available=${available}`);
    return { name, priceUsd, available };
  }

  async getCart(): Promise<BrowserCartItem[]> {
    this.assertConnected();
    await this.page.goto(this.#url("/cart"));
    await this.dismissPopup();
    return this.#readCartDom();
  }

  async #readCartDom(): Promise<BrowserCartItem[]> {
    const rows = this.page.getByTestId("cart-item");
    const out: BrowserCartItem[] = [];
    for (let i = 0; i < await rows.count(); i++) {
      const row = rows.nth(i);
      out.push({
        productId: (await row.getAttribute("data-product-id")) ?? "",
        quantity: Number(await row.getAttribute("data-quantity")),
      });
    }
    return out;
  }

  #qtyOf(items: BrowserCartItem[], productId: string): number {
    return items.filter((i) => i.productId === productId)
      .reduce((s, i) => s + i.quantity, 0);
  }

  /**
   * Add and verify. Recovers: popup, session expiry (re-login, re-read,
   * retry only if absent), unexpected navigation (re-read, retry),
   * cart timeout (poll cart state, never blind re-add), wrong quantity
   * (correct via cart page, re-verify). Unavailable is reported, with
   * cart verified unchanged. Success requires cart-page proof.
   */
  async addToCart(productId: string, opts: { quantity?: number; size?: string } = {}):
    Promise<{ cart: BrowserCartItem[]; verified: true; verification: string; retries: number }> {
    this.assertConnected();
    const quantity = opts.quantity ?? 1;
    const before = await this.getCart();
    const expected = this.#qtyOf(before, productId) + quantity;
    let retries = 0;

    for (let attempt = 0; attempt < 3; attempt++) {
      const detail = await this.openProduct(productId);
      if (!detail.available) {
        const after = await this.getCart();
        const unchanged = this.#qtyOf(after, productId) === this.#qtyOf(before, productId);
        await this.#record("add_to_cart", false,
          `${productId} unavailable; cart unchanged=${unchanged}`, retries, "product_unavailable");
        throw new BrowserShopperError("product_unavailable",
          `${detail.name} is unavailable; cart verified unchanged=${unchanged}`);
      }
      if (opts.size) await this.page.getByLabel("Size").selectOption(opts.size);
      await this.page.getByLabel("Quantity").fill(String(quantity));
      await this.page.getByRole("button", { name: "Add to cart" })
        .click({ noWaitAfter: true });

      // Wait for a recognizable landing state, bounded.
      const waitLanding = (re: RegExp, label: "cart" | "login" | "promo") =>
        this.page.waitForURL(re, { timeout: this.verifyTimeoutMs })
          .then(() => label)
          .catch(() => new Promise<never>(() => undefined));
      const landed = await Promise.race([
        waitLanding(/\/cart(\?|$)/, "cart"),
        waitLanding(/\/login(\?|$)/, "login"),
        waitLanding(/\/promo(\?|$)/, "promo"),
        this.page.waitForTimeout(this.verifyTimeoutMs).then(() => "timeout" as const),
      ]);

      if (landed === "login") {
        retries++;
        await this.#record("add_to_cart", false, "session expired mid-add; re-login then re-read cart",
          retries, "session_expired");
        await this.login();
        const now = await this.getCart();
        if (this.#qtyOf(now, productId) === expected)
          return this.#verified(now, productId, expected, retries);
        continue; // absent: safe to retry the add once session restored
      }
      if (landed === "promo") {
        retries++;
        await this.#record("add_to_cart", false,
          `unexpected navigation to ${this.page.url()}; re-read cart before retry`,
          retries, "unexpected_navigation");
        const now = await this.getCart();
        if (this.#qtyOf(now, productId) === expected)
          return this.#verified(now, productId, expected, retries);
        continue;
      }
      if (landed === "timeout") {
        retries++;
        await this.#record("add_to_cart", false,
          `no cart state within ${this.verifyTimeoutMs}ms; polling cart, no blind re-add`,
          retries, "cart_timeout");
        // Delayed responses land eventually: poll actual cart state.
        for (let poll = 0; poll < 12; poll++) {
          await this.page.waitForTimeout(500);
          const now = await this.getCart().catch(() => null);
          if (now && this.#qtyOf(now, productId) === expected)
            return this.#verified(now, productId, expected, retries);
          if (now && this.#qtyOf(now, productId) > expected)
            return this.#correctQuantity(productId, expected, retries);
        }
        continue; // still absent after polling: retry add (idempotency key per page render)
      }

      // Landed on cart: verify product ID + quantity from DOM.
      const items = await this.#readCartDom();
      const found = this.#qtyOf(items, productId);
      if (found === expected) return this.#verified(items, productId, expected, retries);
      if (found > expected) return this.#correctQuantity(productId, expected, retries);
      retries++;
      await this.#record("add_to_cart", false,
        `cart verification mismatch: expected ${productId}x${expected}, found x${found}`,
        retries, "verification_failed");
    }
    await this.#record("add_to_cart", false,
      `could not verify ${productId}x${expected} after retries`, retries, "verification_failed");
    throw new BrowserShopperError("verification_failed",
      `Could not verify ${productId} quantity ${expected} in cart after ${retries} recoveries`);
  }

  async #correctQuantity(productId: string, expected: number, retries: number) {
    retries++;
    const items = await this.getCart();
    const found = this.#qtyOf(items, productId);
    await this.#record("add_to_cart", false,
      `wrong quantity in cart: expected x${expected}, found x${found}; correcting via cart page`,
      retries, "wrong_quantity");
    const row = this.page.getByTestId("cart-item")
      .filter({ has: this.page.locator(`[data-product-id="${productId}"]`) }).first();
    const target = (await row.count()) ? row
      : this.page.locator(`[data-testid="cart-item"][data-product-id="${productId}"]`).first();
    await target.getByLabel("Quantity").fill(String(expected));
    await target.getByRole("button", { name: "Update quantity" }).click();
    await this.page.waitForURL(/\/cart(\?|$)/, { timeout: this.verifyTimeoutMs });
    const after = await this.#readCartDom();
    if (this.#qtyOf(after, productId) !== expected) {
      await this.#record("add_to_cart", false,
        `quantity correction failed: still x${this.#qtyOf(after, productId)}`, retries, "verification_failed");
      throw new BrowserShopperError("verification_failed",
        `Quantity correction failed for ${productId}: expected x${expected}`);
    }
    return this.#verified(after, productId, expected, retries);
  }

  async #verified(cart: BrowserCartItem[], productId: string, expected: number, retries: number) {
    const verification = `cart page verified: ${productId} qty ${expected}`;
    await this.#record("add_to_cart", true, verification, retries);
    return { cart, verified: true as const, verification, retries };
  }

  async prepareCheckout(): Promise<{ status: "approval_required"; detail: string }> {
    await this.page.goto(this.#url("/checkout"));
    await this.dismissPopup();
    const status = await this.page.getByTestId("checkout-status").innerText();
    if (!status.includes("approval_required") || !status.includes("before payment"))
      throw new BrowserShopperError("unexpected_navigation",
        `Checkout page did not show stop-before-payment state: ${status}`);
    await this.#record("prepare_checkout", true, "checkout verified approval_required, stopped before payment");
    return { status: "approval_required", detail: status.trim() };
  }

  /** AgentBench trace-v2 for everything this worker did. */
  trace(expectedOutcome: string, actualOutcome: string, failureCategory?: string): ShopperTrace {
    return this.#recorder.finish({
      expectedOutcome, actualOutcome,
      status: failureCategory ? "error" : "ok",
      ...(failureCategory ? { failureCategory } : {}),
    });
  }
}
