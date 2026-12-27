import { z } from "zod";
import type { ShopperBackend } from "./backend.ts";
import { withTimeout } from "./reliability.ts";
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
  run: (svc: ShopperBackend, sessionId: string, input: I) => Promise<O> | O;
}

export const TOOL_DEFS = {
  search_products: {
    description: "Search the catalog. Returns only real catalog products with price, rating, stock.",
    input: SearchInput, output: SearchOutput,
    run: async (svc, s, i) => ({ ok: true as const, data: await svc.search(s, i) }),
  },
  get_product: {
    description: "Get one product by ID from the catalog.",
    input: GetProductInput, output: GetProductOutput,
    run: async (svc, s, i) => ({ ok: true as const, data: await svc.getProduct(s, i.productId) }),
  },
  compare_products: {
    description: "Compare 2-5 products by catalog price and rating.",
    input: CompareInput, output: CompareOutput,
    run: async (svc, s, i) => ({ ok: true as const, data: await svc.compare(s, i.productIds) }),
  },
  add_to_cart: {
    description: "Add to cart. Success only after cart state is re-read and product ID + quantity verified.",
    input: AddToCartInput, output: CartOutput,
    run: async (svc, s, i) => ({ ok: true as const, data: await svc.addToCart(s, i.productId, i.quantity, i.size, i.idempotencyKey) }),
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
  svc: ShopperBackend, sessionId: string, name: ToolName, rawInput: unknown,
  opts: { timeoutMs?: number } = {},
): Promise<unknown> {
  const def = TOOL_DEFS[name] as ToolDef<unknown, unknown>;
  const parsed = def.input.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: { category: "invalid_input", message: parsed.error.issues.map((x) => x.message).join("; "), retryable: false } };
  }
  try {
    const out = await withTimeout(Promise.resolve(def.run(svc, sessionId, parsed.data)), opts.timeoutMs ?? 10000);
    const checked = def.output.safeParse(out);
    if (!checked.success) {
      return { ok: false, error: { category: "invalid_output", message: "Tool output failed schema validation", retryable: false } };
    }
    return checked.data;
  } catch (e) {
    if (e instanceof ShopperError)
      return { ok: false, error: { category: e.category, message: e.message, retryable: e.retryable } };
    const cat = (e as { category?: string })?.category;
    if (cat && cat !== "tool_error")
      return { ok: false, error: { category: cat, message: e instanceof Error ? e.message : String(e),
        retryable: Boolean((e as { retryable?: boolean }).retryable) } };
    if (cat === "tool_timeout")
      return { ok: false, error: { category: cat, message: (e as Error).message, retryable: true } };
    return { ok: false, error: { category: "tool_error", message: e instanceof Error ? e.message : String(e), retryable: true } };
  }
}

import { withRetry, LoopGuard, type RetryPolicy } from "./reliability.ts";

/**
 * Reliable execution: bounded retry with backoff for transient
 * categories only. add_to_cart gets an idempotency key (generated if
 * caller omitted) reused across retries, so a retry after a timeout
 * replays the verified result instead of double-adding. Other
 * mutations retry only after a cart state check.
 */
export async function executeToolReliable(
  svc: ShopperBackend, sessionId: string, name: ToolName, rawInput: unknown,
  opts: { policy?: RetryPolicy; timeoutMs?: number } = {},
): Promise<{ result: any; attempts: number; recovered: boolean }> {
  let input = rawInput;
  if (name === "add_to_cart" && input && typeof input === "object" &&
      !(input as { idempotencyKey?: string }).idempotencyKey) {
    input = { ...(input as object), idempotencyKey: `auto-${crypto.randomUUID()}` };
  }
  const mutating = LoopGuard.MUTATING.has(name);
  return withRetry(
    async () => (await executeTool(svc, sessionId, name, input, { timeoutMs: opts.timeoutMs })) as any,
    {
      policy: opts.policy, mutating,
      idempotent: name === "add_to_cart",
      beforeRetry: mutating && name !== "add_to_cart"
        ? async () => {
            // State check before retrying remove/checkout: if product
            // already absent, remove already applied; report verified.
            if (name === "remove_from_cart") {
              const pid = (input as { productId?: string })?.productId;
              const { cart } = await svc.getCart(sessionId);
              if (pid && !cart.items.some((i) => i.productId === pid))
                return { ok: true, data: { cart, verified: true, verification: `state check: ${pid} already absent, no blind retry` } };
            }
            return null;
          }
        : undefined,
    },
  );
}
