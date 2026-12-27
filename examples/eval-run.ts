import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { runBenchmark, runBenchmarkRealModel, computeMetrics, compareMetrics, type BenchTask, type Metrics } from "../src/eval/benchmark.ts";

const dataset = JSON.parse(readFileSync("eval/dataset.json", "utf-8")) as { dataset_version: string; tasks: BenchTask[] };
const thresholds = JSON.parse(readFileSync("eval/thresholds.json", "utf-8")) as {
  hard: { minSuccessRate: number; minCartVerificationAccuracy: number };
  warn: { maxP95LatencyMs: number };
};
const realMode = process.argv.includes("--real");
const results = realMode ? await runBenchmarkRealModel(dataset.tasks) : await runBenchmark(dataset.tasks);
const metrics = computeMetrics(results, dataset.tasks);
mkdirSync("eval/results", { recursive: true });
writeFileSync(realMode ? "eval/results/traces-real.jsonl" : "eval/results/traces.jsonl", results.map((r) => JSON.stringify(r.trace)).join("\n") + "\n");
let comparison = null;
if (existsSync("eval/baseline.json")) {
  const baseline = JSON.parse(readFileSync("eval/baseline.json", "utf-8")) as Metrics;
  comparison = compareMetrics(baseline, metrics);
}
const report = {
  datasetVersion: dataset.dataset_version,
  model: realMode ? `${results[0]?.trace.model_provider}/${results[0]?.trace.model}` : "scripted-mock (not a real model)",
  agentVersion: "shopperos-0.2.0", executedAt: new Date().toISOString(),
  metrics, comparison,
  tasks: results.map((r) => ({ taskId: r.taskId, category: r.category, success: r.success, cart: r.cart, failureCategory: r.failureCategory ?? null })),
};
writeFileSync(realMode ? "eval/results/latest-real.json" : "eval/results/latest.json", JSON.stringify(report, null, 2) + "\n");
const md = `# ShopperOS evaluation report\n\nDataset ${dataset.dataset_version}, agent shopperos-0.2.0, ${realMode ? "real model (provider configured)" : "scripted-mock (not a real model); deterministic tool-execution benchmark, not autonomous LLM decision-making"}. Traces: eval/results/${realMode ? "traces-real" : "traces"}.jsonl.\n\n- Tasks: ${metrics.tasks}, successes: ${metrics.successes}, success rate ${(metrics.successRate * 100).toFixed(1)}% (95% CI ${(metrics.successRateCI95[0] * 100).toFixed(1)}-${(metrics.successRateCI95[1] * 100).toFixed(1)}%)\n- Product selection: ${metrics.productSelectionRate === null ? "n/a" : (metrics.productSelectionRate * 100).toFixed(1) + "%"} (n=${metrics.productSelectionN})\n- Tool execution success: ${metrics.toolExecutionSuccessRate === null ? "n/a" : (metrics.toolExecutionSuccessRate * 100).toFixed(1) + "%"} (${metrics.toolCalls} calls); tool selection accuracy ${metrics.toolSelectionAccuracy === null ? "n/a" : (metrics.toolSelectionAccuracy * 100).toFixed(1) + "%"} (${metrics.toolSelectionPositions} positions); tool argument accuracy ${metrics.toolArgumentAccuracy === null ? "n/a" : (metrics.toolArgumentAccuracy * 100).toFixed(1) + "%"} (${metrics.toolArgumentPositions} positions); argument validity ${metrics.argumentValidity === null ? "n/a" : (metrics.argumentValidity * 100).toFixed(1) + "%"}\n- Cart verification accuracy: ${metrics.cartVerificationAccuracy === null ? "n/a" : (metrics.cartVerificationAccuracy * 100).toFixed(1) + "%"} (${metrics.cartChecks} checks)\n- Recovery success: ${metrics.recoverySuccessRate === null ? "n/a" : (metrics.recoverySuccessRate * 100).toFixed(1) + "%"} (n=${metrics.recoveryN})\n- Unnecessary calls: ${metrics.unnecessaryToolCalls}, repeated calls: ${metrics.repeatedToolCalls}\n- Latency p50 ${metrics.p50LatencyMs}ms p95 ${metrics.p95LatencyMs}ms (local mock, not model latency)\n- Cost: $${metrics.avgCostPerTaskUsd}/task. ${metrics.costNote}.\n- Failures: ${JSON.stringify(metrics.failureBreakdown)}\n${comparison ? `\nBaseline comparison: success delta ${(comparison.successRateDelta * 100).toFixed(1)}pp, p95 delta ${comparison.p95LatencyDeltaMs}ms. ${comparison.note}\n` : ""}`;
writeFileSync(realMode ? "eval/results/report-real.md" : "eval/results/report.md", md);
console.log(md);
if (process.argv.includes("--ci")) {
  const hardFail: string[] = [];
  if (metrics.successRate < thresholds.hard.minSuccessRate) hardFail.push(`successRate ${metrics.successRate} < ${thresholds.hard.minSuccessRate}`);
  if ((metrics.cartVerificationAccuracy ?? 0) < thresholds.hard.minCartVerificationAccuracy) hardFail.push("cart verification below threshold");
  if (metrics.p95LatencyMs > thresholds.warn.maxP95LatencyMs) console.warn(`WARNING p95 ${metrics.p95LatencyMs}ms > ${thresholds.warn.maxP95LatencyMs}ms`);
  if (hardFail.length) { console.error("EVAL HARD FAIL:", hardFail.join("; ")); process.exit(1); }
  console.log("EVAL CI PASS");
}
