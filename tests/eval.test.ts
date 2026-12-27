import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runBenchmark, computeMetrics, compareMetrics, wilson, type BenchTask } from "../src/eval/benchmark.ts";

const dataset = JSON.parse(readFileSync("eval/dataset.json", "utf-8")) as { tasks: BenchTask[] };

describe("shopper benchmark", () => {
  it("dataset covers required categories", () => {
    const cats = new Set(dataset.tasks.map((t) => t.category));
    for (const c of ["discovery", "filtering", "comparison", "selection", "cart", "multi-step", "recovery", "unavailable"])
      expect(cats.has(c)).toBe(true);
  });
  it("executes real traces, mock labelled, metrics computed", async () => {
    const results = await runBenchmark(dataset.tasks);
    expect(results).toHaveLength(dataset.tasks.length);
    expect(results[0]!.trace.model_provider).toBe("mock");
    const m = computeMetrics(results, dataset.tasks);
    expect(m.successRate).toBeGreaterThanOrEqual(0.9);
    expect(m.cartVerificationAccuracy).not.toBeNull();
    expect(m.recoveryN).toBe(2);
  });
  it("wilson CI and small-sample comparison honesty", async () => {
    expect(wilson(16, 16)[0]).toBeGreaterThan(0.7);
    const results = await runBenchmark(dataset.tasks);
    const m = computeMetrics(results, dataset.tasks);
    const cmp = compareMetrics(m, m);
    expect(cmp.statisticallyMeaningful).toBe(false);
    expect(cmp.note).toMatch(/no statistically meaningful/);
  });
});
