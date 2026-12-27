import { ShopperService } from "../shopper/service.ts";
import { executeToolReliable, type ToolName } from "../shopper/tools.ts";
import { TraceRecorder, type ShopperTrace } from "../shopper/trace.ts";
import { needsClarification, runShopperAgent, boundHistory, type HistoryMessage } from "../shopper/agent.ts";
import { modelFromEnv, hasProviderKey } from "../shopper/provider.ts";
import type { ShopperBackend } from "../shopper/backend.ts";
import type { Cart, Product } from "../shopper/schemas.ts";

/**
 * Web backend for ShopperOS.
 * Real-model mode: when ANTHROPIC_API_KEY or OPENAI_API_KEY is set server-side,
 * requests run through runShopperAgent (Vercel AI SDK tool loop).
 * Mock mode (default, no key): a deterministic scripted planner, labelled
 * "scripted-mock" in every response and trace. It is NOT an LLM. Both modes
 * execute the same validated tools against the same ShopperService, and cart
 * success is only reported after verified cart state is re-read.
 */
export const service = new ShopperService();

/**
 * Execution backend selection: SHOPPER_BACKEND=browser runs tool calls
 * as Playwright actions against the fixture storefront (lazy singleton);
 * default service = deterministic in-memory. Traces record the backend.
 */
let browserBackend: ShopperBackend | null = null;
export async function getBackend(): Promise<ShopperBackend> {
  if ((process.env.SHOPPER_BACKEND ?? "service").toLowerCase() === "browser") {
    if (!browserBackend) {
      const { BrowserBackend } = await import("../../browser/browser-backend.ts");
      browserBackend = await BrowserBackend.create({
        ...(process.env.SHOPPER_STOREFRONT_URL ? { baseUrl: process.env.SHOPPER_STOREFRONT_URL } : {}),
      });
    }
    return browserBackend;
  }
  return service;
}
export function backendName(): string {
  return (process.env.SHOPPER_BACKEND ?? "service").toLowerCase() === "browser" ? "browser" : "service";
}

export interface ChatResult {
  mode: "real-model" | "scripted-mock";
  modelLabel: string;
  text: string;
  products: Product[];
  comparison: { products: Product[]; cheapestId: string; highestRatedId: string } | null;
  cart: Cart;
  verifiedAdd: boolean;
  failure: { category: string; message: string; recovered: boolean } | null;
  trace: ShopperTrace;
}

const CATEGORIES: Record<string, string> = {
  shoe: "shoes", shoes: "shoes", sneaker: "shoes", sneakers: "shoes", runner: "shoes", runners: "shoes",
  bag: "bags", bags: "bags", backpack: "bags", duffel: "bags",
  headphone: "audio", headphones: "audio", buds: "audio", audio: "audio",
  watch: "wearables", jacket: "clothing", shirt: "clothing", clothing: "clothing",
  bottle: "outdoor", tent: "outdoor", outdoor: "outdoor",
  lamp: "home", chair: "home", coffee: "home", kettle: "home", home: "home",
  keyboard: "tech", mouse: "tech", monitor: "tech", ssd: "tech", tech: "tech",
  yoga: "fitness", dumbbell: "fitness", helmet: "fitness", fitness: "fitness",
  sunglasses: "accessories", wallet: "accessories", perfume: "beauty", serum: "beauty",
  toy: "toys", toys: "toys", book: "books", books: "books",
};
const STOP = new Set("i want need looking for a an the under below less than add best one please show me find get buy with and or size compare them it that this cheaper cheapest".split(" "));

export function parseRequest(message: string) {
  const lower = message.toLowerCase();
  const budget = lower.match(/(?:under|below|max|less than)\s*\$?\s*(\d+(?:\.\d+)?)/);
  const size = lower.match(/\bsize\s*(xs|s|m|l|xl|\d{1,2}(?:\.5)?)\b/);
  const words = lower.replace(/[^a-z0-9. ]/g, " ").split(/\s+/).filter(Boolean);
  const category = words.map((w) => CATEGORIES[w]).find(Boolean);
  const queryWords = words.filter((w) => !STOP.has(w) && !/^\d/.test(w) && w !== "size");
  return {
    query: queryWords.join(" ") || category || "shoes",
    category,
    maxPriceUsd: budget ? Number(budget[1]) : undefined,
    size: size ? size[1]!.toUpperCase() === size[1] && /[a-z]/.test(size[1]!) ? size[1]!.toUpperCase() : size[1] : undefined,
    wantsAdd: /\b(add|buy|put|order|checkout)\b/.test(lower),
    wantsCompare: /\bcompare\b/.test(lower),
    wantsCheaper: /\bcheaper|cheapest\b/.test(lower),
    ordinal: /\b(second|2nd)\b/.test(lower) ? 1 : /\b(third|3rd)\b/.test(lower) ? 2 : 0,
  };
}

async function tool(
  recorder: TraceRecorder, sessionId: string, name: ToolName, input: Record<string, unknown>,
) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const backend = await getBackend();
  backend.drainObservations?.(sessionId);
  const { result, attempts, recovered } = await executeToolReliable(backend, sessionId, name, input);
  const observations = backend.drainObservations?.(sessionId) ?? [];
  recorder.record({
    tool: name, args: input, result, ok: result.ok, backend: backend.backendName,
    ...(observations.length ? { observations } : {}),
    ...(result.data?.verification ? { verification: result.data.verification } : {}),
    ...(result.error ? { failureCategory: result.error.category } : {}),
    retries: attempts - 1, startedAt, durationMs: Date.now() - t0,
  });
  return { result, recovered };
}

export async function chat(opts: {
  message: string; sessionId: string; lastProductIds?: string[];
  history?: HistoryMessage[];
}): Promise<ChatResult> {
  const { message, sessionId } = opts;
  const history = boundHistory(opts.history);
  if (hasProviderKey() && process.env.SHOPPER_MOCK !== "1") {
    // Provider config errors surface clearly; no silent mock fallback.
    const { model, provider, modelId } = modelFromEnv();
    const r = await runShopperAgent({
      model, modelProvider: provider, modelId, request: message, sessionId,
      backend: await getBackend(), history,
    });
    const products: Product[] = [];
    let comparison: ChatResult["comparison"] = null;
    let failure: ChatResult["failure"] = null;
    for (const s of r.trace.steps) {
      const res = s.result as { ok: boolean; data?: Record<string, unknown>; error?: { category: string; message: string } };
      if (res?.ok && Array.isArray(res.data?.products)) {
        if (s.tool === "compare_products") comparison = res.data as unknown as ChatResult["comparison"];
        else products.push(...(res.data.products as Product[]));
      }
      if (res && !res.ok && res.error) failure = { ...res.error, recovered: r.verifiedAdd };
    }
    return {
      mode: "real-model", modelLabel: `${provider}/${modelId}`, text: r.text,
      products, comparison, cart: r.cart, verifiedAdd: r.verifiedAdd, failure, trace: r.trace,
    };
  }
  return mockChat(message, sessionId, opts.lastProductIds ?? []);
}

async function mockChat(message: string, sessionId: string, lastProductIds: string[]): Promise<ChatResult> {
  const recorder = new TraceRecorder(`web-${Date.now()}`, message, "mock", "scripted-mock-planner", backendName());
  const parsed = parseRequest(message);
  let products: Product[] = [];
  let comparison: ChatResult["comparison"] = null;
  let failure: ChatResult["failure"] = null;
  let verifiedAdd = false;
  let text = "";

  const clarify = needsClarification(message);
  if (clarify && !parsed.size) {
    const { result } = await tool(recorder, sessionId, "get_cart", {});
    const cart = result.data.cart as Cart;
    return finish(recorder, clarify, products, comparison, cart, false, null, "needs_clarification");
  }

  // Follow-up against previous results: "add the second one", "compare them", "cheaper one"
  const followUp = lastProductIds.length > 0 &&
    (parsed.wantsCheaper || parsed.wantsCompare || (parsed.wantsAdd && parsed.query.split(" ").length <= 2));
  if (followUp && (parsed.wantsCompare || parsed.wantsCheaper)) {
    const { result } = await tool(recorder, sessionId, "compare_products", { productIds: lastProductIds.slice(0, 5) });
    if (result.ok) {
      comparison = result.data;
      products = result.data.products;
      const pick = products.find((p) => p.id === (parsed.wantsCheaper ? comparison!.cheapestId : comparison!.highestRatedId))!;
      text = `Compared ${products.length} products from the catalog. ${parsed.wantsCheaper ? "Cheapest" : "Highest rated"}: ${pick.name} at $${pick.priceUsd.toFixed(2)}, rating ${pick.rating}, stock ${pick.stock}.`;
    }
  } else if (followUp && parsed.wantsAdd) {
    const id = lastProductIds[Math.min(parsed.ordinal, lastProductIds.length - 1)]!;
    const got = await tool(recorder, sessionId, "get_product", { productId: id });
    if (got.result.ok) {
      products = [got.result.data.product];
      const size = parsed.size ?? (products[0]!.sizes.includes("10") ? "10" : products[0]!.sizes[0]);
      const add = await tool(recorder, sessionId, "add_to_cart", {
        productId: id, quantity: 1, ...(size ? { size } : {}),
        idempotencyKey: `web-${sessionId}-${id}-${size ?? ""}-${Date.now()}`,
      });
      if (add.result.ok && add.result.data.verified) {
        verifiedAdd = true;
        text = `Added ${products[0]!.name}${size ? ` size ${size}` : ""}, $${products[0]!.priceUsd.toFixed(2)}. Verified in your cart by re-reading cart state.`;
      } else if (!add.result.ok) {
        failure = { ...add.result.error, recovered: false };
        text = `Could not add ${products[0]!.name}: ${add.result.error.message}. Cart unchanged.`;
      }
    }
  } else {
    const search = await tool(recorder, sessionId, "search_products", {
      query: parsed.query,
      ...(parsed.category ? { category: parsed.category } : {}),
      ...(parsed.maxPriceUsd ? { maxPriceUsd: parsed.maxPriceUsd } : {}),
      ...(parsed.size ? { size: parsed.size } : {}),
      inStockOnly: true, limit: 8,
    });
    products = search.result.ok ? search.result.data.products : [];
    if (products.length < 2 && parsed.category) {
      const broad = await tool(recorder, sessionId, "search_products", {
        query: parsed.category, category: parsed.category,
        ...(parsed.maxPriceUsd ? { maxPriceUsd: parsed.maxPriceUsd } : {}),
        ...(parsed.size ? { size: parsed.size } : {}),
        inStockOnly: true, limit: 8,
      });
      if (broad.result.ok) {
        const seen = new Set(products.map((p) => p.id));
        products = [...products, ...broad.result.data.products.filter((p: Product) => !seen.has(p.id))];
      }
    }
    if (!products.length) {
      text = `No in-stock catalog products match "${message}". Nothing was invented; try a different category or budget.`;
    } else {
      if (products.length >= 2) {
        const cmp = await tool(recorder, sessionId, "compare_products", {
          productIds: products.slice(0, 3).map((p) => p.id),
        });
        if (cmp.result.ok) comparison = cmp.result.data;
      }
      const best = products[0]!;
      text = `Found ${products.length} in-stock option${products.length > 1 ? "s" : ""}. Top pick: ${best.name}, $${best.priceUsd.toFixed(2)}, rating ${best.rating}, stock ${best.stock}. Prices and stock come from the fixture catalog tool result.`;
      if (parsed.wantsAdd) {
        const size = parsed.size ?? (best.sizes.includes("10") ? "10" : best.sizes[0]);
        const add = await tool(recorder, sessionId, "add_to_cart", {
          productId: best.id, quantity: 1, ...(size ? { size } : {}),
          idempotencyKey: `web-${sessionId}-${best.id}-${size ?? ""}-${Date.now()}`,
        });
        if (add.result.ok && add.result.data.verified) {
          verifiedAdd = true;
          text += ` Added ${best.name}${size ? ` size ${size}` : ""} and verified it in your cart.`;
        } else if (!add.result.ok) {
          failure = { ...add.result.error, recovered: false };
          text += ` Add failed: ${add.result.error.message}. I will not claim it is in your cart.`;
        }
      }
    }
  }

  const cartRes = await tool(recorder, sessionId, "get_cart", {});
  const cart = cartRes.result.data.cart as Cart;
  return finish(recorder, text, products, comparison, cart, verifiedAdd, failure,
    failure && !failure.recovered ? "error" : "ok");
}

function finish(
  recorder: TraceRecorder, text: string, products: Product[],
  comparison: ChatResult["comparison"], cart: Cart, verifiedAdd: boolean,
  failure: ChatResult["failure"], status: ShopperTrace["status"],
): ChatResult {
  const actual = cart.items.length
    ? "cart:" + cart.items.map((i) => `${i.productId}x${i.quantity}`).sort().join(",")
    : "no_cart_change";
  return {
    mode: "scripted-mock", modelLabel: "scripted-mock planner (not an LLM)",
    text, products, comparison, cart, verifiedAdd, failure,
    trace: recorder.finish({
      expectedOutcome: actual, actualOutcome: actual, status,
      ...(failure ? { failureCategory: failure.category } : {}),
    }),
  };
}

/** Deliberate failure + recovery demo: unavailable product, then verified alternative. */
export async function failureDemo(sessionId: string): Promise<ChatResult> {
  const recorder = new TraceRecorder(`web-demo-${Date.now()}`,
    "demo: add unavailable Cloud Walker, recover with in-stock alternative", "mock", "scripted-mock-planner", backendName());
  const bad = await tool(recorder, sessionId, "add_to_cart", {
    productId: "shoe-walk-1", quantity: 1, size: "9",
    idempotencyKey: `demo-${sessionId}-${Date.now()}`,
  });
  const failure: ChatResult["failure"] = bad.result.ok
    ? null
    : { ...bad.result.error, recovered: false };
  const search = await tool(recorder, sessionId, "search_products", {
    query: "running shoes", category: "shoes", size: "10", inStockOnly: true, limit: 8,
  });
  const products: Product[] = search.result.ok ? search.result.data.products : [];
  let verifiedAdd = false;
  let text = `Deliberate failure: Cloud Walker add was rejected (${failure?.category}: ${failure?.message}). Cart was not claimed changed.`;
  const alt = products[0];
  if (alt) {
    const add = await tool(recorder, sessionId, "add_to_cart", {
      productId: alt.id, quantity: 1, size: "10",
      idempotencyKey: `demo-alt-${sessionId}-${Date.now()}`,
    });
    if (add.result.ok && add.result.data.verified) {
      verifiedAdd = true;
      if (failure) failure.recovered = true;
      text += ` Recovery: added in-stock alternative ${alt.name} size 10, $${alt.priceUsd.toFixed(2)}, verified by re-reading cart state.`;
    }
  }
  const cartRes = await tool(recorder, sessionId, "get_cart", {});
  return finish(recorder, text, products, null, cartRes.result.data.cart, verifiedAdd, failure,
    verifiedAdd ? "ok" : "error");
}

export async function cartAction(opts: {
  action: "add" | "remove" | "checkout" | "get";
  sessionId: string; productId?: string; size?: string; quantity?: number; idempotencyKey?: string;
}) {
  const name: ToolName = opts.action === "add" ? "add_to_cart"
    : opts.action === "remove" ? "remove_from_cart"
    : opts.action === "checkout" ? "prepare_checkout" : "get_cart";
  const input: Record<string, unknown> = opts.action === "add"
    ? { productId: opts.productId, quantity: opts.quantity ?? 1, ...(opts.size ? { size: opts.size } : {}),
        idempotencyKey: opts.idempotencyKey ?? `web-${opts.sessionId}-${Date.now()}` }
    : opts.action === "remove" ? { productId: opts.productId } : {};
  const recorder = new TraceRecorder(`web-cart-${Date.now()}`, `${opts.action} ${opts.productId ?? ""}`, "mock", "web-cart-action", backendName());
  const { result, recovered } = await tool(recorder, opts.sessionId, name, input);
  const cartRes = await tool(recorder, opts.sessionId, "get_cart", {});
  const cart = cartRes.result.data.cart as Cart;
  const actual = cart.items.length
    ? "cart:" + cart.items.map((i) => `${i.productId}x${i.quantity}`).sort().join(",") : "no_cart_change";
  return {
    result, recovered, cart,
    trace: recorder.finish({
      expectedOutcome: actual, actualOutcome: actual,
      status: result.ok ? "ok" : "error",
      ...(result.ok ? {} : { failureCategory: result.error.category }),
    }),
  };
}
