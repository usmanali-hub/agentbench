import type { Cart, Product } from "./schemas.ts";

/**
 * Execution backend behind the one tool registry.
 * - "service": deterministic in-memory ShopperService (unit tests, fast eval).
 * - "browser": Playwright against the local storefront fixture
 *   (browser/browser-backend.ts). Actions are real browser actions;
 *   success is verified from cart-page DOM state.
 * Agent tools and MCP tools call this interface only, so both surfaces
 * share business logic and the selected backend is explicit in traces.
 */
export interface SearchArgs {
  query: string; category?: string; maxPriceUsd?: number;
  minRating?: number; size?: string; inStockOnly?: boolean; limit?: number;
}
export interface CartResult { cart: Cart; verified: boolean; verification: string }
export interface CheckoutResult {
  cart: Cart; status: "approval_required"; message: string;
}
export interface ShopperBackend {
  readonly backendName: "service" | "browser";
  /** sessionId scopes every operation: browser search/inspection run in
   *  that session's isolated context, never a shared search context. */
  search(sessionId: string, input: SearchArgs): Promise<{ products: Product[] }> | { products: Product[] };
  getProduct(sessionId: string, productId: string): Promise<{ product: Product }> | { product: Product };
  compare(sessionId: string, productIds: string[]):
    Promise<{ products: Product[]; cheapestId: string; highestRatedId: string }> |
    { products: Product[]; cheapestId: string; highestRatedId: string };
  addToCart(sessionId: string, productId: string, quantity: number, size?: string, idempotencyKey?: string): Promise<CartResult>;
  getCart(sessionId: string): Promise<CartResult>;
  removeFromCart(sessionId: string, productId: string): Promise<CartResult>;
  prepareCheckout(sessionId: string): Promise<CheckoutResult>;
  /** Browser observations/recovery steps since last drain (browser backend). */
  drainObservations?(sessionId: string): Array<Record<string, unknown>>;
  close?(): Promise<void>;
}
