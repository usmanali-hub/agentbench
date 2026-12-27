/**
 * Score a set of agent runs.
 *
 * Metrics: task success rate, tool-call accuracy (correct tool AND args),
 * step efficiency, latency p50/p95 (nearest-rank), cost per success,
 * and primary failure-mode counts.
 *
 * Failure-mode priority (first match wins):
 *   timeout, loop (same tool+args 3+ times in a row), wrong_tool,
 *   bad_args, wrong_answer
 */
import {
  argsCorrect,
  jsonEqual,
  optimal,
  stepsUsed,
  succeeded,
  toolCorrect,
  type Run,
} from "./traces.ts";

export const FAILURE_MODES = [
  "timeout",
  "loop",
  "wrong_tool",
  "bad_args",
  "wrong_answer",
] as const;

export type FailureMode = (typeof FAILURE_MODES)[number];

export const LOOP_REPEAT_THRESHOLD = 3;

function hasLoop(run: Run): boolean {
  let streak = 1;
  for (let i = 1; i < run.steps.length; i++) {
    const prev = run.steps[i - 1]!;
    const cur = run.steps[i]!;
    if (cur.tool === prev.tool && jsonEqual(cur.args, prev.args)) {
      streak += 1;
      if (streak >= LOOP_REPEAT_THRESHOLD) return true;
    } else {
      streak = 1;
    }
  }
  return false;
}

/** Primary failure mode for a run, or null when the run succeeded. */
export function classifyFailure(run: Run): FailureMode | null {
  if (succeeded(run)) return null;
  if (run.status === "timeout") return "timeout";
  if (hasLoop(run)) return "loop";
  if (run.steps.some((step) => toolCorrect(step) === false)) {
    return "wrong_tool";
  }
  if (run.steps.some((step) => argsCorrect(step) === false)) {
    return "bad_args";
  }
  return "wrong_answer";
}

/** Nearest-rank percentile. pct in (0, 100]. Empty input -> 0. */
export function percentile(values: number[], pct: number): number {
  if (values.length === 0) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((pct / 100) * ordered.length));
  return ordered[rank - 1]!;
}

export interface Scorecard {
  runs: number;
  successes: number;
  taskSuccessRate: number;
  /** null when no step has expectations */
  toolCallAccuracy: number | null;
  judgedSteps: number;
  correctSteps: number;
  stepEfficiency: number;
  meanSteps: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  totalCostUsd: number;
  totalTokens: number;
  costPerSuccessUsd: number | null;
  failureModes: Partial<Record<FailureMode, number>>;
}

/** Share of all runs per failure mode (0 when no runs). */
export function failureShares(
  card: Scorecard,
): Record<FailureMode, number> {
  const shares = {} as Record<FailureMode, number>;
  for (const mode of FAILURE_MODES) {
    shares[mode] =
      card.runs === 0 ? 0 : (card.failureModes[mode] ?? 0) / card.runs;
  }
  return shares;
}

function round(value: number, places: number): number {
  return Number(value.toFixed(places));
}

/** JSON-ready scorecard, snake_case keys for stable machine output. */
export function scorecardToDict(card: Scorecard): Record<string, unknown> {
  return {
    runs: card.runs,
    successes: card.successes,
    task_success_rate: round(card.taskSuccessRate, 4),
    tool_call_accuracy:
      card.toolCallAccuracy === null
        ? null
        : round(card.toolCallAccuracy, 4),
    judged_steps: card.judgedSteps,
    correct_steps: card.correctSteps,
    step_efficiency: round(card.stepEfficiency, 4),
    mean_steps: round(card.meanSteps, 2),
    latency_p50_ms: round(card.latencyP50Ms, 1),
    latency_p95_ms: round(card.latencyP95Ms, 1),
    total_cost_usd: round(card.totalCostUsd, 4),
    total_tokens: card.totalTokens,
    cost_per_success_usd:
      card.costPerSuccessUsd === null
        ? null
        : round(card.costPerSuccessUsd, 4),
    failure_modes: { ...card.failureModes },
  };
}

/** Compute the scorecard for a list of runs. Empty list scores zeros. */
export function scoreRuns(runs: Run[]): Scorecard {
  const n = runs.length;
  const successes = runs.filter((r) => succeeded(r)).length;

  let judged = 0;
  let correct = 0;
  for (const run of runs) {
    for (const step of run.steps) {
      const tool = toolCorrect(step);
      const args = argsCorrect(step);
      if (tool === null && args === null) continue;
      judged += 1;
      if (tool !== false && args !== false) correct += 1;
    }
  }

  const efficiencies = runs.map((r) =>
    stepsUsed(r) ? Math.min(1, optimal(r) / stepsUsed(r)) : 0,
  );
  const latencies = runs.map((r) => r.latencyMs);
  const totalCost = runs.reduce((sum, r) => sum + r.costUsd, 0);

  const modes: Partial<Record<FailureMode, number>> = {};
  for (const run of runs) {
    const mode = classifyFailure(run);
    if (mode !== null) modes[mode] = (modes[mode] ?? 0) + 1;
  }

  return {
    runs: n,
    successes,
    taskSuccessRate: n ? successes / n : 0,
    toolCallAccuracy: judged ? correct / judged : null,
    judgedSteps: judged,
    correctSteps: correct,
    stepEfficiency: n
      ? efficiencies.reduce((a, b) => a + b, 0) / n
      : 0,
    meanSteps: n ? runs.reduce((sum, r) => sum + stepsUsed(r), 0) / n : 0,
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    totalCostUsd: totalCost,
    totalTokens: runs.reduce((sum, r) => sum + r.tokens, 0),
    costPerSuccessUsd: successes ? totalCost / successes : null,
    failureModes: modes,
  };
}
