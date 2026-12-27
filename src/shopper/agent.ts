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
 * - Variants: quantities are tracked by productId + size. Adding
 *   size L cannot be verified by size M, multiple sizes verify
 *   independently, and a claimed size must bind to a net-added
 *   variant of that exact size.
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

  // Variant identity is productId + size: size L can never be
  // verified by an increase in size M, and multiple sizes of one
  // product are verified independently.
  const vKey = (pid: string, size?: string) => `${pid}\u0000${size ?? ""}`;
  const vPid = (key: string) => key.split("\u0000")[0]!;
  const vSize = (key: string) => key.split("\u0000")[1] ?? "";
  const qtyMap = (cart?: Cart) => {
    const m = new Map<string, number>();
    for (const i of cart?.items ?? []) {
      const k = vKey(i.productId, i.size);
      m.set(k, (m.get(k) ?? 0) + i.quantity);
    }
    return m;
  };
  // Expected final quantity per variant: initial, then replay only
  // successful mutations in order (remove clears every variant of
  // the product, matching backend remove semantics).
  const expected = qtyMap(opts.initialCart);
  const touchedProducts = new Set<string>();
  const netAdded = new Map<string, number>(); // variant key -> net qty
  let okAdds = 0;
  for (const s of opts.steps) {
    const pid = String((s.args as { productId?: string }).productId ?? "");
    if (!pid || !s.ok) continue;
    if (s.tool === "add_to_cart") {
      const q = Number((s.args as { quantity?: number }).quantity ?? 1);
      const size = (s.args as { size?: string }).size;
      const k = vKey(pid, size);
      expected.set(k, (expected.get(k) ?? 0) + q);
      netAdded.set(k, (netAdded.get(k) ?? 0) + q);
      touchedProducts.add(pid); okAdds++;
    }
    if (s.tool === "remove_from_cart") {
      const size = (s.args as { size?: string }).size;
      if (size !== undefined) {
        const k = vKey(pid, size);
        expected.set(k, 0);
        netAdded.set(k, 0);
      } else {
        for (const k of [...expected.keys()]) if (vPid(k) === pid) expected.set(k, 0);
        for (const k of [...netAdded.keys()]) if (vPid(k) === pid) netAdded.set(k, 0);
      }
      touchedProducts.add(pid);
    }
  }
  const finalQty = qtyMap(opts.cart);
  const exactVariant = (k: string) => (finalQty.get(k) ?? 0) === (expected.get(k) ?? 0);
  // Every variant of a touched product must match exactly, including
  // variants only present in the initial or final cart: an excessive
  // quantity in a different size fails, and a lost initial size fails.
  const exactFor = (pid: string) => {
    const keys = new Set([...expected.keys(), ...finalQty.keys()]
      .filter((k) => vPid(k) === pid));
    return [...keys].every(exactVariant);
  };
  const allTouchedExact = [...touchedProducts].every(exactFor);
  const anyNetAdded = [...netAdded.values()].some((q) => q > 0);
  const netAddedForProduct = (pid: string) =>
    [...netAdded.entries()].filter(([k]) => vPid(k) === pid)
      .reduce((sum, [, q]) => sum + q, 0);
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
    const mentionedIds: string[] = [];
    const mentionPos: Array<{ id: string; pos: number }> = [];
    for (const [id, name] of known) {
      const positions = [text.indexOf(name.toLowerCase()), text.indexOf(id.toLowerCase())]
        .filter((x) => x >= 0);
      if (!positions.length) continue;
      mentionedIds.push(id);
      for (const x of positions) mentionPos.push({ id, pos: x });
      // Named product must be net-added this run and every variant
      // of it exact in the final cart.
      if (netAddedForProduct(id) <= 0 || !exactFor(id))
        return { allowed: false, category: "hallucinated_success", verifiedAdd: false };
    }
    // EVERY claimed size must bind to a variant actually net-added
    // this run and exact in the final cart: adding size M never
    // verifies a size L claim, and claiming "size L and M" when only
    // L was added fails. Each claim binds to the nearest product
    // named before it (or the touched products when none is named).
    const sizeTok = "(?:xxl|xl|xs|[sml]|\\d+(?:\\.\\d+)?)(?![a-z0-9])";
    const sizeRe = new RegExp(
      `\\bsizes?\\s*[:#]?\\s*(${sizeTok})(?:\\s*(?:and|,|&|/)\\s*(${sizeTok}))?`, "gi");
    for (const m of opts.text.matchAll(sizeRe)) {
      const before = mentionPos.filter((x) => x.pos < m.index)
        .sort((a, b) => b.pos - a.pos)[0];
      const scope = before ? [before.id]
        : mentionedIds.length ? mentionedIds : [...touchedProducts];
      for (const claimedRaw of [m[1], m[2]]) {
        if (!claimedRaw) continue;
        const claimed = claimedRaw.toLowerCase();
        const bound = [...netAdded.entries()].some(([k, q]) =>
          q > 0 && scope.includes(vPid(k)) &&
          vSize(k).toLowerCase() === claimed && exactVariant(k));
        if (!bound)
          return { allowed: false, category: "hallucinated_success", verifiedAdd: false };
      }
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
