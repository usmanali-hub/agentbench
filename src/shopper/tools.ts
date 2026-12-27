import { z } from "zod";
import type { ShopperService } from "./service.ts";
import {
  AddToCartInput, CartOutput, CheckoutOutput, CompareInput, CompareOutput,
  GetCartInput, GetProductInput, GetProductOutput, PrepareCheckoutInput,
  RemoveFromCartInput, SearchInput, SearchOutput, ShopperError,
} from "./schemas.ts";

/** One registry: AI SDK tools now, MCP registration Phase 3 reuses these schemas. */
export interface ToolDef<I, O> {
  description: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  run: (svc: ShopperService, sessionId: string, input: I) => Promise<O> | O;
}

export const TOOL_DEFS = {
  search_products: {
    description: "Search the catalog. Returns only real catalog products with price, rating, stock.",
    input: SearchInput, output: SearchOutput,
    run: (svc, _s, i) => ({ ok: true as const, data: svc.search(i) }),
  },
  get_product: {
    description: "Get one product by ID from the catalog.",
    input: GetProductInput, output: GetProductOutput,
    run: (svc, _s, i) => ({ ok: true as const, data: svc.getProduct(i.productId) }),
  },
  compare_products: {
    description: "Compare 2-5 products by catalog price and rating.",
    input: CompareInput, output: CompareOutput,
    run: (svc, _s, i) => ({ ok: true as const, data: svc.compare(i.productIds) }),
  },
  add_to_cart: {
    description: "Add to cart. Success only after cart state is re-read and product ID + quantity verified.",
    input: AddToCartInput, output: CartOutput,
    run: async (svc, s, i) => ({ ok: true as const, data: await svc.addToCart(s, i.productId, i.quantity, i.size) }),
  },
  get_cart: {
    description: "Read verified cart contents.",
    input: GetCartInput, output: CartOutput,
    run: async (svc, s) => ({ ok: true as const, data: await svc.getCart(s) }),
  },
  remove_from_cart: {
    description: "Remove a product, then verify it is absent from cart state.",
    input: RemoveFromCartInput, output: CartOutput,
    run: async (svc, s, i) => ({ ok: true as const, data: await svc.removeFromCart(s, i.productId) }),
  },
  prepare_checkout: {
    description: "Prepare checkout summary and stop before payment. Human approval required.",
    input: PrepareCheckoutInput, output: CheckoutOutput,
    run: async (svc, s) => ({ ok: true as const, data: await svc.prepareCheckout(s) }),
  },
} satisfies Record<string, ToolDef<any, any>>;

export type ToolName = keyof typeof TOOL_DEFS;

/** Execute with input+output validation; errors return structured, never throw to model loop. */
export async function executeTool(
  svc: ShopperService, sessionId: string, name: ToolName, rawInput: unknown,
): Promise<unknown> {
  const def = TOOL_DEFS[name] as ToolDef<unknown, unknown>;
  const parsed = def.input.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: { category: "invalid_input", message: parsed.error.issues.map((x) => x.message).join("; "), retryable: false } };
  }
  try {
    const out = await def.run(svc, sessionId, parsed.data);
    const checked = def.output.safeParse(out);
    if (!checked.success) {
      return { ok: false, error: { category: "invalid_output", message: "Tool output failed schema validation", retryable: false } };
    }
    return checked.data;
  } catch (e) {
    if (e instanceof ShopperError)
      return { ok: false, error: { category: e.category, message: e.message, retryable: e.retryable } };
    return { ok: false, error: { category: "tool_error", message: e instanceof Error ? e.message : String(e), retryable: false } };
  }
}
