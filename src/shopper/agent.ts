import { generateText, stepCountIs, tool, type LanguageModel, type ModelMessage } from "ai";
import { ShopperService } from "./service.ts";
import type { ShopperBackend } from "./backend.ts";
import { estimateCostUsd } from "./provider.ts";
import { TOOL_DEFS, executeToolReliable, type ToolName } from "./tools.ts";
import { LoopGuard, fallbackText } from "./reliability.ts";
import { TraceRecorder, type ShopperTrace } from "./trace.ts";
import type { Cart } from "./schemas.ts";
import { Catalog } from "./catalog.ts";

export const SYSTEM_PROMPT = `You are ShopperOS, a shopping agent.
Rules: use tools for every product fact. Never invent price, stock, rating, or availability.
Recommend only from search results, cite price/rating from tool data.
Ask a clarifying question when size or budget is missing and needed.
Never claim an item was added unless add_to_cart returned ok with verified cart state.
Prepare checkout only; stop before payment.`;

export function needsClarification(request: string): string | null {
  const r = request.toLowerCase();
  if (/\b(shoe|shoes|sneaker|sneakers|runner|runners)\b/.test(r) &&
      !/\b(size\s*)?(6|7|8|9|10|11|12|13)(\.5)?\b/.test(r)) {
    return "What shoe size do you need?";
  }
  return null;
}

export interface AgentResult {
  text: string;
  trace: ShopperTrace;
  cart: Cart;
  /** True only if final cart state verifies the claimed add/checkout. */
  verifiedAdd: boolean;
}

export interface HistoryMessage { role: "user" | "assistant"; content: string }

/** Bounded conversation context: last 12 messages, 2000 chars each. */
export function boundHistory(history: HistoryMessage[] | undefined): HistoryMessage[] {
  return (history ?? [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
}

/**
 * Final-state claim guard. A success claim in model text is allowed
 * only when the FINAL cart (re-read after the run) exactly matches
 * the state implied by the initial cart plus successful additions and
 * removals during the run:
 * - Exact quantity, not >=: excessive quantity fails.
 * - Product identity: a product named in the response must be one
 *   that was actually added (net of removals) and verified in the
 *   final cart. Claiming product B when only A was verified fails.
 * - Pre-existing cart quantities are accounted for: initial x1 plus
 *   a successful add of x1 requires final x2 exactly.
 * - Multiple products: every touched product must match exactly.
 * - Checkout claims require a successful prepare_checkout AND a
 *   final cart exactly matching the expected state, non-empty.
 * Historical tool success alone is never proof of final state.
 */
export function verifyFinalClaim(opts: {
  text: string;
  cart: Cart;
  /** Cart before the run; defaults to empty. */
  initialCart?: Cart;
  steps: Array<{ tool: string; args: Record<string, unknown>; ok?: boolean; result?: unknown }>;
  /** Products the guard can recognize by name in the response.
   *  Defaults to names found in step results and cart items. */
  knownProducts?: Array<{ id: string; name: string }>;
}): { allowed: boolean; category?: string; verifiedAdd: boolean } {
  const claimsAdd = /\b(added|in your cart|put .* in .* cart)\b/i.test(opts.text);
  const claimsCheckout = /\b(checkout (is )?prepared|prepared (the )?checkout|ready to check ?out)\b/i.test(opts.text);

  const qtyMap = (cart?: Cart) => {
    const m = new Map<string, number>();
    for (const i of cart?.items ?? []) m.set(i.productId, (m.get(i.productId) ?? 0) + i.quantity);
    return m;
  };
  // Expected final quantity per product: initial, then replay only
  // successful mutations in order (remove clears the product).
  const expected = qtyMap(opts.initialCart);
  const touched = new Set<string>();
  const netAdded = new Map<string, number>();
  let okAdds = 0;
  for (const s of opts.steps) {
    const pid = String((s.args as { productId?: string }).productId ?? "");
    if (!pid || !s.ok) continue;
    if (s.tool === "add_to_cart") {
      const q = Number((s.args as { quantity?: number }).quantity ?? 1);
      expected.set(pid, (expected.get(pid) ?? 0) + q);
      netAdded.set(pid, (netAdded.get(pid) ?? 0) + q);
      touched.add(pid); okAdds++;
    }
    if (s.tool === "remove_from_cart") {
      expected.set(pid, 0);
      netAdded.set(pid, 0);
      touched.add(pid);
    }
  }
  const finalQty = qtyMap(opts.cart);
  const exactFor = (pid: string) => (finalQty.get(pid) ?? 0) === (expected.get(pid) ?? 0);
  const allTouchedExact = [...touched].every(exactFor);
  const anyNetAdded = [...netAdded.values()].some((q) => q > 0);
  const verifiedAdd = okAdds > 0 && anyNetAdded && allTouchedExact;

  if (claimsAdd) {
    if (!verifiedAdd)
      return { allowed: false, category: "hallucinated_success", verifiedAdd: false };
    // Bind the product named in the response to the verified cart.
    const known = new Map<string, string>(); // id -> name
    for (const p of opts.knownProducts ?? []) known.set(p.id, p.name);
    for (const i of [...(opts.initialCart?.items ?? []), ...opts.cart.items])
      if (i.name) known.set(i.productId, i.name);
    const harvest = (v: unknown): void => {
      if (!v || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      if (typeof o.id === "string" && typeof o.name === "string") known.set(o.id, o.name);
      if (typeof o.productId === "string" && typeof o.name === "string") known.set(o.productId, o.name);
      for (const val of Object.values(o)) harvest(val);
    };
    for (const s of opts.steps) harvest(s.result);
    const text = opts.text.toLowerCase();
    for (const [id, name] of known) {
      const mentioned = text.includes(name.toLowerCase()) || text.includes(id.toLowerCase());
      if (!mentioned) continue;
      // Named product must be net-added this run and exact in final cart.
      if ((netAdded.get(id) ?? 0) <= 0 || !exactFor(id))
        return { allowed: false, category: "hallucinated_success", verifiedAdd: false };
    }
  }
  if (claimsCheckout) {
    const prepared = opts.steps.some((s) => s.tool === "prepare_checkout" && s.ok);
    const finalMatchesExpected = opts.cart.items.length > 0 &&
      [...expected.entries()].every(([pid, q]) => (finalQty.get(pid) ?? 0) === q) &&
      [...finalQty.keys()].every((pid) => expected.has(pid));
    if (!prepared || !finalMatchesExpected)
      return { allowed: false, category: "hallucinated_success", verifiedAdd };
  }
  return { allowed: true, verifiedAdd };
}

export async function runShopperAgent(opts: {
  model: LanguageModel;
  modelProvider?: string;
  modelId?: string;
  request: string;
  sessionId?: string;
  service?: ShopperService;
  /** Execution backend; defaults to service. Browser = Playwright. */
  backend?: ShopperBackend;
  /** Prior turns, bounded before entering the model prompt. */
  history?: HistoryMessage[];
  expectedOutcome?: string;
  maxSteps?: number;
  taskId?: string;
}): Promise<AgentResult> {
  const svc: ShopperBackend = opts.backend ?? opts.service ?? new ShopperService();
  const sessionId = opts.sessionId ?? "default";
  const recorder = new TraceRecorder(
    opts.taskId ?? `task-${Date.now()}`, opts.request,
    opts.modelProvider ?? "unknown", opts.modelId ?? "unknown", svc.backendName,
  );
  const clarify = needsClarification(opts.request);
  if (clarify) {
    const { cart } = await svc.getCart(sessionId);
    return {
      text: clarify, cart, verifiedAdd: false,
      trace: recorder.finish({
        expectedOutcome: opts.expectedOutcome ?? "needs_clarification",
        actualOutcome: "needs_clarification", status: "needs_clarification",
      }),
    };
  }

  const guard = new LoopGuard();
  let verifiedAdd = false;
  const { cart: initialCart } = await svc.getCart(sessionId);
  svc.drainObservations?.(sessionId);
  const tools = Object.fromEntries(
    (Object.keys(TOOL_DEFS) as ToolName[]).map((name) => [
      name,
      tool({
        description: TOOL_DEFS[name].description,
        inputSchema: TOOL_DEFS[name].input as never,
        execute: async (input: Record<string, unknown>) => {
          const startedAt = new Date().toISOString();
          const t0 = Date.now();
          let result: unknown;
          let attempts = 1;
          const verdict = guard.check(name, input);
          if (!verdict.allowed) {
            result = { ok: false, error: { category: verdict.category, message: `Repeated/duplicate call to ${name} blocked`, retryable: false } };
          } else {
            const reliable = await executeToolReliable(svc, sessionId, name, input);
            result = reliable.result; attempts = reliable.attempts;
            if ((result as { ok: boolean }).ok) guard.recordSuccess(name, input);
          }
          const r = result as { ok: boolean; data?: { verified?: boolean; verification?: string }; error?: { category: string } };
          if (name === "add_to_cart" && r.ok && r.data?.verified) verifiedAdd = true;
          const observations = svc.drainObservations?.(sessionId) ?? [];
          recorder.record({
            tool: name, args: input, result, ok: r.ok, backend: svc.backendName,
            ...(observations.length ? { observations } : {}),
            ...(r.data?.verification ? { verification: r.data.verification } : {}),
            ...(r.error ? { failureCategory: r.error.category } : {}),
            retries: attempts - 1, startedAt, durationMs: Date.now() - t0,
          });
          return result;
        },
      }),
    ]),
  );

  let result;
  try {
    const history = boundHistory(opts.history);
    const messages: ModelMessage[] = [
      ...history.map((m) => ({ role: m.role, content: m.content }) as ModelMessage),
      { role: "user", content: opts.request },
    ];
    result = await generateText({
      model: opts.model,
      system: SYSTEM_PROMPT,
      messages,
      tools,
      stopWhen: stepCountIs(opts.maxSteps ?? 8),
    });
  } catch {
    // Model/API failure: safe fallback with verified cart truth.
    // Partial completion is reported as partial, never as success.
    const { cart } = await svc.getCart(sessionId);
    const summary = cart.items.length
      ? cart.items.map((i) => `${i.productId}x${i.quantity}`).join(", ")
      : "empty";
    const actualOutcome = cart.items.length
      ? "partial:cart:" + cart.items.map((i) => `${i.productId}x${i.quantity}`).sort().join(",")
      : "no_cart_change";
    return {
      text: fallbackText("model_error", summary), cart, verifiedAdd,
      trace: recorder.finish({
        expectedOutcome: opts.expectedOutcome ?? actualOutcome,
        actualOutcome, status: "error", failureCategory: "model_error",
      }),
    };
  }

  let text = result.text;
  let failureCategory: string | undefined;
  const { cart } = await svc.getCart(sessionId);
  // Final-state guard: re-read cart decides, not historical tool success.
  const verdict = verifyFinalClaim({
    text, cart, initialCart, steps: recorder.steps,
    knownProducts: new Catalog().all().map((p) => ({ id: p.id, name: p.name })),
  });
  verifiedAdd = verdict.verifiedAdd;
  if (!verdict.allowed) {
    text = "I could not verify that in your final cart state, so I will not claim it succeeded. " +
      (cart.items.length
        ? `Verified cart: ${cart.items.map((i) => `${i.productId}x${i.quantity}`).join(", ")}.`
        : "Verified cart is empty.");
    failureCategory = verdict.category;
  }
  const actualOutcome = cart.items.length
    ? "cart:" + cart.items.map((i) => `${i.productId}x${i.quantity}`).sort().join(",")
    : "no_cart_change";
  const usage = result.usage;
  const inputTokens = usage?.inputTokens;
  const outputTokens = usage?.outputTokens;
  const cost = estimateCostUsd(opts.modelProvider ?? "", opts.modelId ?? "", inputTokens, outputTokens);
  return {
    text, cart, verifiedAdd,
    trace: recorder.finish({
      expectedOutcome: opts.expectedOutcome ?? actualOutcome,
      actualOutcome,
      tokens: usage?.totalTokens ?? 0,
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      costUsd: cost.costUsd, costKind: cost.costKind,
      status: failureCategory ? "error" : "ok",
      ...(failureCategory ? { failureCategory } : {}),
    }),
  };
}
