/**
 * Browser-backed ShopperBackend: agent/MCP tool calls execute as real
 * Playwright actions against the local storefront fixture.
 *
 * Selected with SHOPPER_BACKEND=browser (web planner, MCP entrypoint)
 * or by passing this backend to runShopperAgent / createShopperMcpServer.
 * Product facts and cart state are read from the storefront DOM, never
 * from the in-memory service. EVERY operation (search, product
 * inspection, compare, cart, checkout) runs in the caller's own
 * session: each sessionId gets an isolated browser context (own
 * cookies/cart/page) and operations on one session are serialized on
 * that session's page, while different sessions run concurrently on
 * different pages. There is no shared search session. Observations are
 * recorded per session and drained only for that session, so traces
 * attribute browser actions to the correct user. Checkout stops
 * before payment. Local fixture only: this proves nothing about live
 * merchant sites.
 */
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { BrowserShopper, type BrowserCartItem, type BrowserProduct } from "./shopper-browser.ts";
import { startStorefront, type FailMode, type Storefront } from "./storefront.ts";
import type { CartResult, CheckoutResult, SearchArgs, ShopperBackend } from "../src/shopper/backend.ts";
import { ShopperError, type Cart, type Product } from "../src/shopper/schemas.ts";

interface Session { context: BrowserContext; page: Page; shopper: BrowserShopper; drained: number }

/**
 * Idempotency record for one browser add. Written BEFORE the click
 * (state "pending", with the exact expected final quantity), so a
 * timeout after a successful click can be resolved by re-reading the
 * actual browser cart instead of clicking again.
 */
interface IdempotencyRecord {
  fingerprint: string;
  productId: string;
  size?: string;
  priorQty: number;
  expectedQty: number;
  state: "pending" | "done";
}

/** Test fault injection, same spirit as the storefront fail modes. */
export type AddFaultOnce = "timeout_after_click" | "fail_before_click";

const toProduct = (p: BrowserProduct): Product => ({
  id: p.id, name: p.name, category: p.category ?? "unknown",
  priceUsd: p.priceUsd, rating: p.rating ?? 0, stock: p.stock ?? 0,
  sizes: p.sizes ?? [], colors: p.colors ?? [], attributes: {},
});
const toCart = (items: BrowserCartItem[]): Cart => ({
  items: items.map((i) => ({
    productId: i.productId, name: i.name ?? i.productId, quantity: i.quantity,
    unitPriceUsd: i.unitPriceUsd ?? 0, ...(i.size ? { size: i.size } : {}),
  })),
  subtotalUsd: Math.round(items.reduce((s, i) => s + (i.unitPriceUsd ?? 0) * i.quantity, 0) * 100) / 100,
  itemCount: items.reduce((s, i) => s + i.quantity, 0),
});
const qtyOf = (items: BrowserCartItem[], productId: string, size?: string) =>
  items.filter((i) => i.productId === productId && (i.size ?? undefined) === (size ?? undefined))
    .reduce((s, i) => s + i.quantity, 0);

export class BrowserBackend implements ShopperBackend {
  readonly backendName = "browser" as const;
  #browser: Browser;
  #storefront?: Storefront;
  baseUrl: string;
  #failMode?: FailMode;
  #addFaultOnce?: AddFaultOnce;
  #sessions = new Map<string, Session>();
  /** Per-session operation queue: one page is never navigated by two
   *  operations at once; different sessions proceed in parallel. */
  #queues = new Map<string, Promise<unknown>>();
  #idempotency = new Map<string, IdempotencyRecord>();
  /** Every browser action taken, for integration-test proof. */
  actionLog: string[] = [];

  private constructor(browser: Browser, baseUrl: string,
    opts: { failMode?: FailMode; storefront?: Storefront; addFaultOnce?: AddFaultOnce }) {
    this.#browser = browser; this.baseUrl = baseUrl;
    this.#failMode = opts.failMode; this.#storefront = opts.storefront;
    this.#addFaultOnce = opts.addFaultOnce;
  }

  static async create(opts: {
    baseUrl?: string; failMode?: FailMode; headless?: boolean;
    addFaultOnce?: AddFaultOnce;
  } = {}): Promise<BrowserBackend> {
    const storefront = opts.baseUrl ? undefined : await startStorefront(0);
    const browser = await chromium.launch({ headless: opts.headless ?? true });
    return new BrowserBackend(browser, opts.baseUrl ?? storefront!.url,
      { failMode: opts.failMode, storefront, addFaultOnce: opts.addFaultOnce });
  }

  /** Serialize operations within one session; isolate across sessions. */
  #locked<T>(sessionId: string, op: () => Promise<T>): Promise<T> {
    const prev = this.#queues.get(sessionId) ?? Promise.resolve();
    const run = prev.then(op, op);
    this.#queues.set(sessionId, run.then(() => undefined, () => undefined));
    return run;
  }

  async #session(sessionId: string): Promise<Session> {
    let s = this.#sessions.get(sessionId);
    if (!s || s.page.isClosed()) {
      const context = await this.#browser.newContext();
      const page = await context.newPage();
      const shopper = new BrowserShopper(page, this.baseUrl, {
        ...(this.#failMode ? { failMode: this.#failMode } : {}),
        artifactDir: "test-results/browser-artifacts",
        sessionId,
      });
      s = { context, page, shopper, drained: 0 };
      this.#sessions.set(sessionId, s);
      await shopper.login(sessionId.slice(0, 40) || "user-1");
      this.actionLog.push(`login:${sessionId}`);
    }
    return s;
  }

  drainObservations(sessionId: string): Array<Record<string, unknown>> {
    const s = this.#sessions.get(sessionId);
    if (!s) return [];
    const out = s.shopper.log.slice(s.drained).map((l) => ({ ...l, sessionId }));
    s.drained = s.shopper.log.length;
    return out;
  }

  async search(sessionId: string, input: SearchArgs): Promise<{ products: Product[] }> {
    return this.#locked(sessionId, async () => {
      const s = await this.#session(sessionId);
      this.actionLog.push(`search:${sessionId}:${input.query}`);
      const found = await s.shopper.search(input.query);
      let products = found.map(toProduct);
      if (input.category) products = products.filter((p) => p.category === input.category!.toLowerCase());
      if (input.maxPriceUsd !== undefined) products = products.filter((p) => p.priceUsd <= input.maxPriceUsd!);
      if (input.minRating !== undefined) products = products.filter((p) => p.rating >= input.minRating!);
      if (input.size) products = products.filter((p) => !p.sizes.length || p.sizes.includes(input.size!));
      if (input.inStockOnly !== false) products = products.filter((p) => p.stock > 0);
      return { products: products.slice(0, input.limit ?? 8) };
    });
  }

  async #getProduct(sessionId: string, productId: string): Promise<{ product: Product }> {
    const s = await this.#session(sessionId);
    this.actionLog.push(`get_product:${sessionId}:${productId}`);
    try {
      const detail = await s.shopper.openProduct(productId);
      return { product: toProduct(detail) };
    } catch (e) {
      if ((e as { category?: string }).category === "unexpected_navigation")
        throw new ShopperError("product_not_found", `No product ${productId} in storefront`);
      throw e;
    }
  }

  async getProduct(sessionId: string, productId: string): Promise<{ product: Product }> {
    return this.#locked(sessionId, () => this.#getProduct(sessionId, productId));
  }

  async compare(sessionId: string, productIds: string[]) {
    return this.#locked(sessionId, async () => {
      const products: Product[] = [];
      for (const id of productIds) products.push((await this.#getProduct(sessionId, id)).product);
      const cheapest = [...products].sort((a, b) => a.priceUsd - b.priceUsd)[0]!;
      const best = [...products].sort((a, b) => b.rating - a.rating)[0]!;
      return { products, cheapestId: cheapest.id, highestRatedId: best.id };
    });
  }

  async #readCart(sessionId: string): Promise<BrowserCartItem[]> {
    const s = await this.#session(sessionId);
    return s.shopper.getCart();
  }

  /**
   * Browser add with enforced idempotency-key semantics, mirroring the
   * service backend:
   * - Intent (fingerprint + exact expected final quantity) is recorded
   *   before any click, in "pending" state.
   * - A repeat with the same key re-reads the actual browser cart
   *   first. If the expected quantity is already there (including the
   *   timeout-after-successful-click case), it returns the verified
   *   cart WITHOUT clicking again: no duplicate quantity.
   * - If a pending operation never landed (cart below expected), the
   *   retry adds only the missing delta and verifies the exact
   *   expected quantity.
   * - Replay requires exact equality with the recorded quantity:
   *   excessive quantity fails verification, and a completed
   *   operation whose quantity later changed is not silently
   *   re-added on replay; it fails verification, same as the
   *   service backend.
   * - Same key, different product/quantity/size: duplicate_operation.
   *   A new key is a genuinely new operation.
   * Bounded retries/classifications inside BrowserShopper.addToCart
   * are preserved; this layer never blind-retries a mutation.
   */
  async addToCart(sessionId: string, productId: string, quantity: number,
    size?: string, idempotencyKey?: string): Promise<CartResult> {
    return this.#locked(sessionId, async () => {
      const s = await this.#session(sessionId);
      this.actionLog.push(`add_to_cart:${sessionId}:${productId}x${quantity}`);
      const fingerprint = `${productId}|${quantity}|${size ?? ""}`;
      const mapKey = idempotencyKey ? `${sessionId}:${idempotencyKey}` : undefined;
      let record = mapKey ? this.#idempotency.get(mapKey) : undefined;

      if (record) {
        if (record.fingerprint !== fingerprint)
          throw new ShopperError("duplicate_operation",
            `Idempotency key ${idempotencyKey} already used for a different add`);
        const now = await this.#readCart(sessionId);
        const qty = qtyOf(now, productId, size);
        if (qty === record.expectedQty) {
          record.state = "done";
          return { cart: toCart(now), verified: true,
            verification: `browser: idempotent replay, cart re-read: ${productId} qty ${qty}, no double-add` };
        }
        if (qty > record.expectedQty)
          throw new ShopperError("verification_failed",
            `Idempotent replay but browser cart qty ${qty} > recorded ${record.expectedQty}`, true);
        if (record.state === "done")
          throw new ShopperError("verification_failed",
            `Idempotent replay but browser cart qty ${qty} < recorded ${record.expectedQty}`, true);
        quantity = record.expectedQty - qty;
      }

      const detail = await s.shopper.openProduct(productId).catch((e) => {
        if ((e as { category?: string }).category === "unexpected_navigation")
          throw new ShopperError("product_not_found", `No product ${productId} in storefront`);
        throw e;
      });
      if (!detail.available)
        throw new ShopperError("product_unavailable", `${detail.name} is out of stock (browser product page)`);
      if (detail.sizes?.length && !size)
        throw new ShopperError("missing_size", `${detail.name} needs a size: ${detail.sizes.join(", ")}`);
      if (size && detail.sizes?.length && !detail.sizes.includes(size))
        throw new ShopperError("invalid_size", `Size ${size} not available for ${detail.name}`);

      if (mapKey && !record) {
        const before = await this.#readCart(sessionId);
        const priorQty = qtyOf(before, productId, size);
        record = { fingerprint, productId, ...(size ? { size } : {}),
          priorQty, expectedQty: priorQty + quantity, state: "pending" };
        this.#idempotency.set(mapKey, record);
      }

      if (this.#addFaultOnce === "fail_before_click") {
        this.#addFaultOnce = undefined;
        throw new ShopperError("cart_timeout",
          "Injected failure before click; operation pending, cart unchanged", true);
      }
      const added = await s.shopper.addToCart(productId, { quantity, size });
      if (this.#addFaultOnce === "timeout_after_click") {
        this.#addFaultOnce = undefined;
        throw new ShopperError("cart_timeout",
          "Injected timeout after successful click; outcome uncertain to caller", true);
      }
      if (record) {
        const qty = qtyOf(added.cart, productId, size);
        if (qty !== record.expectedQty)
          throw new ShopperError("verification_failed",
            `Browser cart verification failed for ${productId}: expected qty ${record.expectedQty}, found ${qty}`, true);
        record.state = "done";
      }
      return { cart: toCart(added.cart), verified: true, verification: `browser: ${added.verification}` };
    });
  }

  async getCart(sessionId: string): Promise<CartResult> {
    return this.#locked(sessionId, async () => {
      this.actionLog.push(`get_cart:${sessionId}`);
      const items = await this.#readCart(sessionId);
      return { cart: toCart(items), verified: true, verification: "browser: cart re-read from cart page DOM" };
    });
  }

  async removeFromCart(sessionId: string, productId: string): Promise<CartResult> {
    return this.#locked(sessionId, async () => {
      const s = await this.#session(sessionId);
      this.actionLog.push(`remove_from_cart:${sessionId}:${productId}`);
      const removed = await s.shopper.removeFromCart(productId);
      return { cart: toCart(removed.cart), verified: true, verification: `browser: ${removed.verification}` };
    });
  }

  async prepareCheckout(sessionId: string): Promise<CheckoutResult> {
    return this.#locked(sessionId, async () => {
      const s = await this.#session(sessionId);
      this.actionLog.push(`prepare_checkout:${sessionId}`);
      const cart = toCart(await this.#readCart(sessionId));
      if (!cart.items.length) throw new ShopperError("empty_cart", "Cart is empty, nothing to check out");
      const co = await s.shopper.prepareCheckout();
      return {
        cart, status: co.status,
        message: "Checkout prepared in browser. Stopping before payment; human approval required.",
      };
    });
  }

  async close(): Promise<void> {
    for (const s of this.#sessions.values()) await s.context.close().catch(() => undefined);
    this.#sessions.clear();
    this.#queues.clear();
    this.#idempotency.clear();
    await this.#browser.close().catch(() => undefined);
    await this.#storefront?.close().catch(() => undefined);
  }
}
