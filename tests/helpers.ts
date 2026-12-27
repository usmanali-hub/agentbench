/** Shared builders for tests. */
import type { JsonObject, Run, Step } from "../src/traces.ts";

const DEFAULT = Symbol("default");

export function makeStep(
  tool = "search",
  args: JsonObject | null = null,
  expectedTool: string | null = "search",
  expectedArgs: JsonObject | null | typeof DEFAULT = DEFAULT,
): Step {
  return {
    tool,
    args: args ?? { q: "x" },
    expectedTool,
    expectedArgs: expectedArgs === DEFAULT ? { q: "x" } : expectedArgs,
  };
}

export interface RunOverrides {
  steps?: Step[];
  expected?: string;
  actual?: string;
  latency?: number;
  tokens?: number;
  cost?: number;
  optimal?: number | null;
  status?: string;
}

export function makeRun(taskId = "t1", over: RunOverrides = {}): Run {
  return {
    taskId,
    steps: over.steps ?? [makeStep()],
    expectedOutcome: over.expected ?? "done",
    actualOutcome: over.actual ?? "done",
    latencyMs: over.latency ?? 1000,
    tokens: over.tokens ?? 500,
    costUsd: over.cost ?? 0.01,
    task: "",
    optimalSteps: over.optimal ?? null,
    status: over.status ?? "ok",
  };
}
