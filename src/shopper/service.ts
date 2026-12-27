import { Catalog } from "./catalog.ts";
import {
  ShopperError, type Cart, type CartItem,
} from "./schemas.ts";

/** Cart storage behind an interface: in-memory now, Postgres Phase 6, browser Phase 3. */
export interface CartRepository {
  get(sessionId: string): Promise<CartItem[]>;
  put(sessionId: string, items: CartItem[]): Promise<void>;
}
export class InMemoryCartRepository implements CartRepository {
  #store = new Map<string, CartItem[]>();
  async get(sessionId: string): Promise<CartItem[]> {
    return structuredClone(this.#store.get(sessionId) ?? []);
  }
  async put(sessionId: string, items: CartItem[]): Promise<void> {
    this.#store.set(sessionId, structuredClone(items));
  }
}

function toCart(items: CartItem[]): Cart {
  return {
    items,
    subtotalUsd: Math.round(items.reduce((s, i) => s + i.unitPriceUsd * i.quantity, 0) * 100) / 100,
    itemCount: items.reduce((s, i) => s + i.quantity, 0),
  };
}

/**
 * Service layer: one implementation, agent tools now, MCP + Playwright later.
 * Central rule: a cart mutation is success only after re-reading cart state
 * and verifying product ID + quantity. The caller's claim is never evidence.
 */
export class ShopperService {
  catalog: Catalog; carts: CartRepository;
  constructor(catalog = new Catalog(), carts: CartRepository = new InMemoryCartRepository()) {
    this.catalog = catalog; this.carts = carts;
  }

  search(input: Parameters<Catalog["search"]>[0]) {
    return { products: this.catalog.search(input) };
  }
  getProduct(productId: string) {
    const product = this.catalog.get(productId);
    if (!product) throw new ShopperError("product_not_found", `No product ${productId} in catalog`);
    return { product };
  }
  compare(productIds: string[]) {
    const products = productIds.map((id) => this.getProduct(id).product);
    const cheapest = [...products].sort((a, b) => a.priceUsd - b.priceUsd)[0]!;
    const best = [...products].sort((a, b) => b.rating - a.rating)[0]!;
    return { products, cheapestId: cheapest.id, highestRatedId: best.id };
  }
  async getCart(sessionId: string) {
    return { cart: toCart(await this.carts.get(sessionId)), verified: true, verification: "cart re-read from repository" };
  }
  async addToCart(sessionId: string, productId: string, quantity: number, size?: string) {
    const { product } = this.getProduct(productId);
    if (product.stock <= 0) throw new ShopperError("product_unavailable", `${product.name} is out of stock`);
    if (quantity > product.stock) throw new ShopperError("insufficient_stock", `Only ${product.stock} in stock`);
    if (product.sizes.length && !size) throw new ShopperError("missing_size", `${product.name} needs a size: ${product.sizes.join(", ")}`);
    if (size && product.sizes.length && !product.sizes.includes(size))
      throw new ShopperError("invalid_size", `Size ${size} not available for ${product.name}`);
    const before = await this.carts.get(sessionId);
    const priorQty = before.filter((i) => i.productId === productId && i.size === size)
      .reduce((s, i) => s + i.quantity, 0);
    const items = structuredClone(before);
    const existing = items.find((i) => i.productId === productId && i.size === size);
    if (existing) existing.quantity += quantity;
    else items.push({ productId, name: product.name, quantity, unitPriceUsd: product.priceUsd, ...(size ? { size } : {}) });
    await this.carts.put(sessionId, items);
    // Verify actual state, never trust the write.
    const after = await this.carts.get(sessionId);
    const verifiedQty = after.filter((i) => i.productId === productId && i.size === size)
      .reduce((s, i) => s + i.quantity, 0);
    if (verifiedQty !== priorQty + quantity) {
      throw new ShopperError("verification_failed",
        `Cart verification failed for ${productId}: expected qty ${priorQty + quantity}, found ${verifiedQty}`, true);
    }
    return { cart: toCart(after), verified: true, verification: `cart re-read: ${productId} qty ${verifiedQty}` };
  }
  async removeFromCart(sessionId: string, productId: string) {
    const before = await this.carts.get(sessionId);
    if (!before.some((i) => i.productId === productId))
      throw new ShopperError("not_in_cart", `${productId} is not in the cart`);
    await this.carts.put(sessionId, before.filter((i) => i.productId !== productId));
    const after = await this.carts.get(sessionId);
    if (after.some((i) => i.productId === productId))
      throw new ShopperError("verification_failed", `Cart verification failed: ${productId} still present`, true);
    return { cart: toCart(after), verified: true, verification: `cart re-read: ${productId} absent` };
  }
  async prepareCheckout(sessionId: string) {
    const { cart } = await this.getCart(sessionId);
    if (!cart.items.length) throw new ShopperError("empty_cart", "Cart is empty, nothing to check out");
    return {
      cart, status: "approval_required" as const,
      message: "Checkout prepared. Stopping before payment; human approval required.",
    };
  }
}
