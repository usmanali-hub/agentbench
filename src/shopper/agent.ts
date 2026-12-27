import { generateText, stepCountIs, tool, type LanguageModel, type ModelMessage } from "ai";
import { ShopperService } from "./service.ts";
import type { ShopperBackend } from "./backend.ts";
import { estimateCostUsd } from "./provider.ts";
import { TOOL_DEFS, executeToolReliable, type ToolName } from "./tools.ts";
import { LoopGuard, fallbackText } from "./reliability.ts";
import { TraceRecorder, type ShopperTrace } from "./trace.ts";
import type { Cart } from "./schemas.ts";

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
 * Final-state claim guard. A success claim in model text is allowed only
 * when the FINAL cart (re-read after the run) contains the exact product
 * and quantity the claim/tool calls imply, or checkout was prepared and
 * the final cart is non-empty. Historical tool success is not proof:
 * add-then-remove, wrong quantity, failed op, and no-tool claims fail.
 */
export function verifyFinalClaim(opts: {
  text: string;
  cart: Cart;
  steps: Array<{ tool: string; args: Record<string, unknown>; ok?: boolean }>;
}): { allowed: boolean; category?: string; verifiedAdd: boolean } {
  const claimsAdd = /\b(added|in your cart|put .* in .* cart)\b/i.test(opts.text);
  const claimsCheckout = /\b(checkout (is )?prepared|prepared (the )?checkout|ready to check ?out)\b/i.test(opts.text);
  const adds = opts.steps.filter((s) => s.tool === "add_to_cart");
  const okAdds = adds.filter((s) => s.ok);
  // Net expected quantity per product from successful adds minus removes.
  const net = new Map<string, number>();
  for (const s of opts.steps) {
    const pid = String((s.args as { productId?: string }).productId ?? "");
    if (!pid || !s.ok) continue;
    if (s.tool === "add_to_cart") net.set(pid, (net.get(pid) ?? 0) + Number((s.args as { quantity?: number }).quantity ?? 1));
    if (s.tool === "remove_from_cart") net.set(pid, 0);
  }
  const finalQty = (pid: string) => opts.cart.items
    .filter((i) => i.productId === pid).reduce((sum, i) => sum + i.quantity, 0);
  const positiveNet = [...net.entries()].filter(([, q]) => q > 0);
  const verifiedAdd = okAdds.length > 0 && positiveNet.length > 0 &&
    positiveNet.every(([pid, q]) => finalQty(pid) >= q);
  if (claimsAdd && !verifiedAdd)
    return { allowed: false, category: "hallucinated_success", verifiedAdd: false };
  if (claimsCheckout) {
    const prepared = opts.steps.some((s) => s.tool === "prepare_checkout" && s.ok);
    if (!prepared || opts.cart.items.length === 0)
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
  const verdict = verifyFinalClaim({ text, cart, steps: recorder.steps });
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
