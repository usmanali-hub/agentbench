import { MockLanguageModelV4 } from "ai/test";
import { runShopperAgent } from "../shopper/agent.ts";
import { TOOL_DEFS, type ToolName } from "../shopper/tools.ts";
import type { ShopperTrace } from "../shopper/trace.ts";
import { modelFromEnv } from "../shopper/provider.ts";

export interface BenchTask {
  id: string; category: string; request: string;
  script: Array<{ tool?: string; input?: object; text?: string }>;
  expected: {
    cart: Record<string, number>; acceptableProductIds: string[];
    expectedTools: string[]; optimalSteps: number; outcome: string;
    /** Expected argument values per expected tool position (subset match). */
    expectedArgs?: Array<Record<string, unknown> | null>;
    expectFailureCategory?: string; recovery?: boolean;
  };
}
export interface TaskResult {
  taskId: string; category: string; success: boolean;
  failureCategory?: string; trace: ShopperTrace;
  cart: Record<string, number>; selectedProductIds: string[];
  recoveryAttempted: boolean; recoverySucceeded: boolean;
}

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
export function scriptedMockModel(task: BenchTask) {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const s = task.script[Math.min(i++, task.script.length - 1)]!;
      return {
        content: s.tool
          ? [{ type: "tool-call" as const, toolCallId: `c${i}`, toolName: s.tool, input: JSON.stringify(s.input ?? {}) }]
          : [{ type: "text" as const, text: s.text ?? "done" }],
        finishReason: { unified: s.tool ? "tool-calls" as const : "stop" as const, raw: undefined },
        usage, warnings: [],
      };
    },
  });
}


/** Variant-aware cart identity: "productId|size" (plain id when no
 *  size). Wrong size fails even when aggregate quantity matches.
 *  Expected cart keys in the dataset use the same form. */
export function cartVariantMap(items: Array<{ productId: string; size?: string; quantity: number }>) {
  const cart: Record<string, number> = {};
  for (const item of items) {
    const key = item.size ? `${item.productId}|${item.size}` : item.productId;
    cart[key] = (cart[key] ?? 0) + item.quantity;
  }
  return cart;
}
export function cartMatchesExpected(
  items: Array<{ productId: string; size?: string; quantity: number }>,
  expected: Record<string, number>) {
  return JSON.stringify(Object.entries(cartVariantMap(items)).sort()) ===
    JSON.stringify(Object.entries(expected).sort());
}

export async function runBenchmark(tasks: BenchTask[], agentVersion = "shopperos-0.2.0"): Promise<TaskResult[]> {
  const results: TaskResult[] = [];
  for (const task of tasks) {
    const r = await runShopperAgent({
      model: scriptedMockModel(task), request: task.request,
      taskId: task.id, sessionId: `bench-${task.id}`,
      expectedOutcome: task.expected.outcome,
      modelProvider: "mock", modelId: "scripted-mock (not a real model)",
    });
    const cart = cartVariantMap(r.cart.items);
    const cartOk = cartMatchesExpected(r.cart.items, task.expected.cart);
    const outcomeOk = r.trace.actual_outcome === task.expected.outcome ||
      (task.expected.outcome === "needs_clarification" && r.trace.status === "needs_clarification");
    const failureOk = !task.expected.expectFailureCategory ||
      r.trace.steps.some((s) => s.failureCategory === task.expected.expectFailureCategory);
    const selected = [...new Set(r.trace.steps.flatMap((s) => {
      const ids: string[] = [];
      if (s.tool === "add_to_cart") ids.push(String((s.args as { productId?: string }).productId));
      const data = (s.result as { data?: { products?: Array<{ id: string }>; product?: { id: string } } })?.data;
      if (data?.products) ids.push(...data.products.map((x) => x.id));
      if (data?.product) ids.push(data.product.id);
      return ids;
    }))];
    const hadFailure = r.trace.steps.some((s) => !s.ok);
    results.push({
      taskId: task.id, category: task.category,
      success: cartOk && outcomeOk && failureOk,
      ...(cartOk && outcomeOk && failureOk ? {} : { failureCategory: r.trace.failure_category ?? "assertion_failed" }),
      trace: { ...r.trace, agent_version: agentVersion },
      cart, selectedProductIds: selected,
      recoveryAttempted: Boolean(task.expected.recovery) && hadFailure,
      recoverySucceeded: Boolean(task.expected.recovery) && hadFailure && cartOk && outcomeOk,
    });
  }
  return results;
}

/**
 * Real-model evaluation: same dataset/assertions, script ignored, model
 * decides tools. Requires configured provider key; throws ProviderConfigError
 * when absent. Never substitutes mock results.
 */
export async function runBenchmarkRealModel(
  tasks: BenchTask[], env: Record<string, string | undefined> = process.env,
  /** Test injection only; production callers omit it and a configured
   *  provider key is required (no key = ProviderConfigError, no mock). */
  injected?: { model: ReturnType<typeof modelFromEnv>["model"]; provider: string; modelId: string },
): Promise<TaskResult[]> {
  const { model, provider, modelId } = injected ?? modelFromEnv(env);
  const results: TaskResult[] = [];
  for (const task of tasks) {
    const r = await runShopperAgent({
      model, request: task.request, taskId: task.id,
      sessionId: `bench-real-${task.id}`, expectedOutcome: task.expected.outcome,
      modelProvider: provider, modelId,
    });
    const cart = cartVariantMap(r.cart.items);
    const cartOk = cartMatchesExpected(r.cart.items, task.expected.cart);
    const outcomeOk = r.trace.actual_outcome === task.expected.outcome ||
      (task.expected.outcome === "needs_clarification" && r.trace.status === "needs_clarification");
    // Same assertion as scripted mode: an expected failure category
    // must actually occur in the trace for the task to succeed.
    const failureOk = !task.expected.expectFailureCategory ||
      r.trace.steps.some((x) => x.failureCategory === task.expected.expectFailureCategory);
    const selected = [...new Set(r.trace.steps.flatMap((x) => {
      const ids: string[] = [];
      if (x.tool === "add_to_cart") ids.push(String((x.args as { productId?: string }).productId));
      const data = (x.result as { data?: { products?: Array<{ id: string }>; product?: { id: string } } })?.data;
      if (data?.products) ids.push(...data.products.map((y) => y.id));
      if (data?.product) ids.push(data.product.id);
      return ids;
    }))];
    const hadFailure = r.trace.steps.some((x) => !x.ok);
    results.push({
      taskId: task.id, category: task.category, success: cartOk && outcomeOk && failureOk,
      ...(cartOk && outcomeOk && failureOk ? {} : { failureCategory: r.trace.failure_category ?? "assertion_failed" }),
      trace: r.trace, cart, selectedProductIds: selected,
      recoveryAttempted: Boolean(task.expected.recovery) && hadFailure,
      recoverySucceeded: Boolean(task.expected.recovery) && hadFailure && cartOk && outcomeOk,
    });
  }
  return results;
}

export function wilson(successes: number, n: number, z = 1.96): [number, number] {
  if (!n) return [0, 0];
  const p = successes / n, d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}
const pctile = (xs: number[], q: number) =>
  xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]! : 0;

/**
 * Metric definitions (names are literal):
 * - toolExecutionSuccessRate: tool calls that executed ok / all calls.
 *   This is NOT selection accuracy.
 * - toolSelectionAccuracy: actual tool sequence positions matching
 *   expectedTools / max(actual, expected) positions, per task summed.
 * - toolArgumentAccuracy: positions with expectedArgs where every
 *   expected key equals actual arg / positions with expectedArgs
 *   (missing call counts wrong). argumentValidity = schema-valid share.
 * - productSelectionRate: tasks with acceptableProductIds where the
 *   final cart products are all acceptable and non-empty when a cart
 *   was expected / ALL such tasks (failed/missing selection counts).
 * Scripted-mock benchmark: deterministic tool-execution benchmark, not
 * proof of autonomous LLM decision-making.
 */
export function computeMetrics(results: TaskResult[], tasks: BenchTask[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const n = results.length, successes = results.filter((r) => r.success).length;
  let toolCalls = 0, toolOk = 0, argValid = 0, cartChecks = 0, cartVerified = 0;
  let unnecessary = 0, loops = 0;
  let selectionPositions = 0, selectionCorrect = 0;
  let argPositions = 0, argCorrect = 0;
  const failures: Record<string, number> = {};
  for (const r of results) {
    const task = byId.get(r.taskId)!;
    unnecessary += Math.max(0, r.trace.steps.length - task.expected.optimalSteps);
    const expected = task.expected.expectedTools;
    const positions = Math.max(r.trace.steps.length, expected.length);
    selectionPositions += positions;
    for (let i = 0; i < positions; i++)
      if (r.trace.steps[i]?.tool === expected[i]) selectionCorrect++;
    (task.expected.expectedArgs ?? []).forEach((exp, i) => {
      if (!exp) return;
      argPositions++;
      const actual = r.trace.steps[i]?.args ?? {};
      if (Object.entries(exp).every(([k, v]) => JSON.stringify(actual[k]) === JSON.stringify(v)))
        argCorrect++;
    });
    const seen = new Map<string, number>();
    for (const s of r.trace.steps) {
      toolCalls++;
      if (s.ok) toolOk++;
      const def = TOOL_DEFS[s.tool as ToolName];
      if (def && def.input.safeParse(s.args).success) argValid++;
      if (s.tool === "add_to_cart" || s.tool === "get_cart" || s.tool === "remove_from_cart") {
        cartChecks++;
        if (s.ok && s.verification) cartVerified++;
      }
      const key = `${s.tool}:${JSON.stringify(s.args)}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
      if (seen.get(key)! > 1) loops++;
      if (s.failureCategory) failures[s.failureCategory] = (failures[s.failureCategory] ?? 0) + 1;
    }
    if (!r.success && r.failureCategory) failures[r.failureCategory] = (failures[r.failureCategory] ?? 0) + 1;
  }
  const selectionTasks = results.filter((r) => byId.get(r.taskId)!.expected.acceptableProductIds.length);
  const selectionOk = selectionTasks.filter((r) => {
    const task = byId.get(r.taskId)!;
    const cartIds = [...new Set(Object.keys(r.cart).map((k) => k.split("|")[0]!))];
    if (Object.keys(task.expected.cart).length && !cartIds.length) return false;
    const judged = Object.keys(task.expected.cart).length ? cartIds : r.selectedProductIds;
    return judged.length > 0 && judged.every((id) => task.expected.acceptableProductIds.includes(id));
  }).length;
  const recovery = results.filter((r) => r.recoveryAttempted);
  const latencies = results.map((r) => r.trace.latency_ms);
  const totalCost = results.reduce((s, r) => s + r.trace.cost_usd, 0);
  return {
    benchmarkKind: "deterministic scripted-mock tool-execution benchmark (not autonomous LLM decision-making)",
    tasks: n, successes, successRate: n ? successes / n : 0,
    successRateCI95: wilson(successes, n),
    productSelectionRate: selectionTasks.length ? selectionOk / selectionTasks.length : null,
    productSelectionN: selectionTasks.length,
    toolExecutionSuccessRate: toolCalls ? toolOk / toolCalls : null, toolCalls,
    toolSelectionAccuracy: selectionPositions ? selectionCorrect / selectionPositions : null,
    toolSelectionPositions: selectionPositions,
    toolArgumentAccuracy: argPositions ? argCorrect / argPositions : null,
    toolArgumentPositions: argPositions,
    argumentValidity: toolCalls ? argValid / toolCalls : null,
    cartVerificationAccuracy: cartChecks ? cartVerified / cartChecks : null, cartChecks,
    recoverySuccessRate: recovery.length ? recovery.filter((r) => r.recoverySucceeded).length / recovery.length : null,
    recoveryN: recovery.length,
    unnecessaryToolCalls: unnecessary, repeatedToolCalls: loops,
    p50LatencyMs: pctile(latencies, 0.5), p95LatencyMs: pctile(latencies, 0.95),
    avgCostPerTaskUsd: n ? totalCost / n : 0,
    costPerSuccessfulTaskUsd: successes ? totalCost / successes : null,
    costNote: "mock model, cost 0 by construction; real-model cost not measured",
    failureBreakdown: failures,
  };
}
export type Metrics = ReturnType<typeof computeMetrics>;

export function compareMetrics(baseline: Metrics, current: Metrics) {
  const ciOverlap = baseline.successRateCI95[0] <= current.successRateCI95[1] &&
    current.successRateCI95[0] <= baseline.successRateCI95[1];
  return {
    baselineTasks: baseline.tasks, currentTasks: current.tasks,
    successRateDelta: current.successRate - baseline.successRate,
    baselineCI95: baseline.successRateCI95, currentCI95: current.successRateCI95,
    statisticallyMeaningful: !ciOverlap && baseline.tasks >= 30 && current.tasks >= 30,
    note: ciOverlap || baseline.tasks < 30
      ? "Sample too small / CIs overlap: no statistically meaningful improvement claimed."
      : "CIs do not overlap.",
    p95LatencyDeltaMs: current.p95LatencyMs - baseline.p95LatencyMs,
    avgCostDeltaUsd: current.avgCostPerTaskUsd - baseline.avgCostPerTaskUsd,
    failureBreakdownBaseline: baseline.failureBreakdown,
    failureBreakdownCurrent: current.failureBreakdown,
  };
}
