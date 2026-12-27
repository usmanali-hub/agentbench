/**
 * Browser-backed ShopperBackend: agent/MCP tool calls execute as real
 * Playwright actions against the local storefront fixture.
 *
 * Selected with SHOPPER_BACKEND=browser (web planner, MCP entrypoint)
 * or by passing this backend to runShopperAgent / createShopperMcpServer.
 * Product facts and cart state are read from the storefront DOM, never
 * from the in-memory service. Each sessionId gets an isolated browser
 * context (own cookies/cart). Checkout stops before payment.
 * Local fixture only: this proves nothing about live merchant sites.
 */
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { BrowserShopper, type BrowserCartItem, type BrowserProduct } from "./shopper-browser.ts";
import { startStorefront, type FailMode, type Storefront } from "./storefront.ts";
import type { CartResult, CheckoutResult, SearchArgs, ShopperBackend } from "../src/shopper/backend.ts";
import { ShopperError, type Cart, type Product } from "../src/shopper/schemas.ts";

interface Session { context: BrowserContext; page: Page; shopper: BrowserShopper; drained: number }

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

export class BrowserBackend implements ShopperBackend {
  readonly backendName = "browser" as const;
  #browser: Browser;
  #storefront?: Storefront;
  baseUrl: string;
  #failMode?: FailMode;
  #sessions = new Map<string, Session>();
  /** Every browser action taken, for integration-test proof. */
  actionLog: string[] = [];

  private constructor(browser: Browser, baseUrl: string, opts: { failMode?: FailMode; storefront?: Storefront }) {
    this.#browser = browser; this.baseUrl = baseUrl;
    this.#failMode = opts.failMode; this.#storefront = opts.storefront;
  }

  static async create(opts: { baseUrl?: string; failMode?: FailMode; headless?: boolean } = {}): Promise<BrowserBackend> {
    const storefront = opts.baseUrl ? undefined : await startStorefront(0);
    const browser = await chromium.launch({ headless: opts.headless ?? true });
    return new BrowserBackend(browser, opts.baseUrl ?? storefront!.url,
      { failMode: opts.failMode, storefront });
  }

  async #session(sessionId: string): Promise<Session> {
    let s = this.#sessions.get(sessionId);
    if (!s || s.page.isClosed()) {
      const context = await this.#browser.newContext();
      const page = await context.newPage();
      const shopper = new BrowserShopper(page, this.baseUrl, {
        ...(this.#failMode ? { failMode: this.#failMode } : {}),
        artifactDir: "test-results/browser-artifacts",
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
    const out = s.shopper.log.slice(s.drained).map((l) => ({ ...l }));
    s.drained = s.shopper.log.length;
    return out;
  }

  async search(input: SearchArgs): Promise<{ products: Product[] }> {
    // Search runs in a throwaway session context if caller session unknown;
    // tool layer passes session only to cart ops, search uses "search" ctx.
    const s = await this.#session("__search__");
    this.actionLog.push(`search:${input.query}`);
    const found = await s.shopper.search(input.query);
    let products = found.map(toProduct);
    if (input.category) products = products.filter((p) => p.category === input.category!.toLowerCase());
    if (input.maxPriceUsd !== undefined) products = products.filter((p) => p.priceUsd <= input.maxPriceUsd!);
    if (input.minRating !== undefined) products = products.filter((p) => p.rating >= input.minRating!);
    if (input.size) products = products.filter((p) => !p.sizes.length || p.sizes.includes(input.size!));
    if (input.inStockOnly !== false) products = products.filter((p) => p.stock > 0);
    return { products: products.slice(0, input.limit ?? 8) };
  }

  async getProduct(productId: string): Promise<{ product: Product }> {
    const s = await this.#session("__search__");
    this.actionLog.push(`get_product:${productId}`);
    try {
      const detail = await s.shopper.openProduct(productId);
      return { product: toProduct(detail) };
    } catch (e) {
      if ((e as { category?: string }).category === "unexpected_navigation")
        throw new ShopperError("product_not_found", `No product ${productId} in storefront`);
      throw e;
    }
  }

  async compare(productIds: string[]) {
    const products: Product[] = [];
    for (const id of productIds) products.push((await this.getProduct(id)).product);
    const cheapest = [...products].sort((a, b) => a.priceUsd - b.priceUsd)[0]!;
    const best = [...products].sort((a, b) => b.rating - a.rating)[0]!;
    return { products, cheapestId: cheapest.id, highestRatedId: best.id };
  }

  async addToCart(sessionId: string, productId: string, quantity: number, size?: string): Promise<CartResult> {
    const s = await this.#session(sessionId);
    this.actionLog.push(`add_to_cart:${sessionId}:${productId}x${quantity}`);
    // Size/stock validation from the product page DOM before clicking.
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
    const added = await s.shopper.addToCart(productId, { quantity, size });
    return { cart: toCart(added.cart), verified: true, verification: `browser: ${added.verification}` };
  }

  async getCart(sessionId: string): Promise<CartResult> {
    const s = await this.#session(sessionId);
    this.actionLog.push(`get_cart:${sessionId}`);
    const items = await s.shopper.getCart();
    return { cart: toCart(items), verified: true, verification: "browser: cart re-read from cart page DOM" };
  }

  async removeFromCart(sessionId: string, productId: string): Promise<CartResult> {
    const s = await this.#session(sessionId);
    this.actionLog.push(`remove_from_cart:${sessionId}:${productId}`);
    const removed = await s.shopper.removeFromCart(productId);
    return { cart: toCart(removed.cart), verified: true, verification: `browser: ${removed.verification}` };
  }

  async prepareCheckout(sessionId: string): Promise<CheckoutResult> {
    const s = await this.#session(sessionId);
    this.actionLog.push(`prepare_checkout:${sessionId}`);
    const { cart } = await this.getCart(sessionId);
    if (!cart.items.length) throw new ShopperError("empty_cart", "Cart is empty, nothing to check out");
    const co = await s.shopper.prepareCheckout();
    return {
      cart, status: co.status,
      message: "Checkout prepared in browser. Stopping before payment; human approval required.",
    };
  }

  async close(): Promise<void> {
    for (const s of this.#sessions.values()) await s.context.close().catch(() => undefined);
    this.#sessions.clear();
    await this.#browser.close().catch(() => undefined);
    await this.#storefront?.close().catch(() => undefined);
  }
}
