import { generateText, stepCountIs, tool, type LanguageModel } from "ai";
import { ShopperService } from "./service.ts";
import { TOOL_DEFS, executeTool, type ToolName } from "./tools.ts";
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
  verifiedAdd: boolean;
}

export async function runShopperAgent(opts: {
  model: LanguageModel;
  modelProvider?: string;
  modelId?: string;
  request: string;
  sessionId?: string;
  service?: ShopperService;
  expectedOutcome?: string;
  maxSteps?: number;
  taskId?: string;
}): Promise<AgentResult> {
  const svc = opts.service ?? new ShopperService();
  const sessionId = opts.sessionId ?? "default";
  const recorder = new TraceRecorder(
    opts.taskId ?? `task-${Date.now()}`, opts.request,
    opts.modelProvider ?? "unknown", opts.modelId ?? "unknown",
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

  const callCounts = new Map<string, number>();
  let verifiedAdd = false;
  const tools = Object.fromEntries(
    (Object.keys(TOOL_DEFS) as ToolName[]).map((name) => [
      name,
      tool({
        description: TOOL_DEFS[name].description,
        inputSchema: TOOL_DEFS[name].input as never,
        execute: async (input: Record<string, unknown>) => {
          const startedAt = new Date().toISOString();
          const t0 = Date.now();
          const key = `${name}:${JSON.stringify(input)}`;
          const count = (callCounts.get(key) ?? 0) + 1;
          callCounts.set(key, count);
          let result: unknown;
          if (count > 2) {
            result = { ok: false, error: { category: "loop_detected", message: `Repeated identical call to ${name} blocked`, retryable: false } };
          } else {
            result = await executeTool(svc, sessionId, name, input);
          }
          const r = result as { ok: boolean; data?: { verified?: boolean; verification?: string }; error?: { category: string } };
          if (name === "add_to_cart" && r.ok && r.data?.verified) verifiedAdd = true;
          recorder.record({
            tool: name, args: input, result, ok: r.ok,
            ...(r.data?.verification ? { verification: r.data.verification } : {}),
            ...(r.error ? { failureCategory: r.error.category } : {}),
            retries: 0, startedAt, durationMs: Date.now() - t0,
          });
          return result;
        },
      }),
    ]),
  );

  const result = await generateText({
    model: opts.model,
    system: SYSTEM_PROMPT,
    prompt: opts.request,
    tools,
    stopWhen: stepCountIs(opts.maxSteps ?? 8),
  });

  let text = result.text;
  let failureCategory: string | undefined;
  // Hallucinated-success guard: claim without verified state is corrected, flagged.
  if (/\b(added|in your cart)\b/i.test(text) && !verifiedAdd &&
      recorder.steps.some((s) => s.tool === "add_to_cart")) {
    text = "I could not verify that item in your cart, so I will not claim it was added.";
    failureCategory = "hallucinated_success";
  }
  const { cart } = await svc.getCart(sessionId);
  const actualOutcome = cart.items.length
    ? "cart:" + cart.items.map((i) => `${i.productId}x${i.quantity}`).sort().join(",")
    : "no_cart_change";
  const usage = result.usage;
  return {
    text, cart, verifiedAdd,
    trace: recorder.finish({
      expectedOutcome: opts.expectedOutcome ?? actualOutcome,
      actualOutcome,
      tokens: usage?.totalTokens ?? 0,
      status: failureCategory ? "error" : "ok",
      ...(failureCategory ? { failureCategory } : {}),
    }),
  };
}
