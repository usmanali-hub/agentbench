/** Metrics math and failure classification. */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  classifyFailure,
  failureShares,
  percentile,
  scoreRuns,
} from "../src/metrics.ts";
import { makeRun, makeStep } from "./helpers.ts";

test("percentile nearest rank", () => {
  const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  assert.equal(percentile(values, 50), 50);
  assert.equal(percentile(values, 95), 100);
  assert.equal(percentile(values, 10), 10);
  assert.equal(percentile([], 95), 0);
});

test("success rate and cost per success", () => {
  const card = scoreRuns([
    makeRun("t1", { cost: 0.02 }),
    makeRun("t2", { cost: 0.02 }),
    makeRun("t3", { actual: "wrong", cost: 0.02 }),
    makeRun("t4", { cost: 0.02 }),
  ]);
  assert.equal(card.runs, 4);
  assert.equal(card.successes, 3);
  assert.equal(card.taskSuccessRate, 0.75);
  assert.ok(Math.abs(card.totalCostUsd - 0.08) < 1e-9);
  assert.ok(Math.abs(card.costPerSuccessUsd! - 0.08 / 3) < 1e-9);
});

test("cost per success null when no success", () => {
  const card = scoreRuns([makeRun("t1", { actual: "wrong" })]);
  assert.equal(card.costPerSuccessUsd, null);
  assert.equal(card.taskSuccessRate, 0);
});

test("tool-call accuracy counts tool and args", () => {
  const run = makeRun("t1", {
    steps: [
      makeStep(),
      makeStep("other"),
      makeStep("search", { q: "y" }),
      makeStep("search", null, null, null),
    ],
  });
  const card = scoreRuns([run]);
  assert.equal(card.judgedSteps, 3);
  assert.equal(card.correctSteps, 1);
  assert.ok(Math.abs(card.toolCallAccuracy! - 1 / 3) < 1e-9);
});

test("tool-call accuracy null without expectations", () => {
  const run = makeRun("t1", { steps: [makeStep("search", null, null, null)] });
  assert.equal(scoreRuns([run]).toolCallAccuracy, null);
});

test("step efficiency capped at one", () => {
  const card = scoreRuns([
    makeRun("t1", { steps: [makeStep(), makeStep()], optimal: 2 }),
    makeRun("t2", {
      steps: [makeStep(), makeStep(), makeStep(), makeStep()],
      optimal: 2,
    }),
  ]);
  assert.equal(card.stepEfficiency, (1 + 0.5) / 2);
  assert.equal(card.meanSteps, 3);
});

test("latency percentiles from runs", () => {
  const runs = Array.from({ length: 10 }, (_, i) =>
    makeRun(`t${i + 1}`, { latency: (i + 1) * 100 }),
  );
  const card = scoreRuns(runs);
  assert.equal(card.latencyP50Ms, 500);
  assert.equal(card.latencyP95Ms, 1000);
});

test("failure classification priority", () => {
  assert.equal(classifyFailure(makeRun()), null);
  assert.equal(
    classifyFailure(makeRun("t1", { actual: "wrong", status: "timeout" })),
    "timeout",
  );
  assert.equal(
    classifyFailure(
      makeRun("t1", {
        steps: [makeStep(), makeStep(), makeStep()],
        actual: "wrong",
      }),
    ),
    "loop",
  );
  assert.equal(
    classifyFailure(
      makeRun("t1", { steps: [makeStep("x")], actual: "wrong" }),
    ),
    "wrong_tool",
  );
  assert.equal(
    classifyFailure(
      makeRun("t1", { steps: [makeStep("search", { q: "y" })], actual: "wrong" }),
    ),
    "bad_args",
  );
  assert.equal(classifyFailure(makeRun("t1", { actual: "wrong" })), "wrong_answer");
});

test("failure mode counts", () => {
  const card = scoreRuns([
    makeRun("t1"),
    makeRun("t2", { actual: "wrong" }),
    makeRun("t3", { actual: "wrong" }),
    makeRun("t4", { steps: [makeStep("x")], actual: "wrong" }),
  ]);
  assert.deepEqual(card.failureModes, { wrong_answer: 2, wrong_tool: 1 });
  const shares = failureShares(card);
  assert.equal(shares.wrong_answer, 0.5);
  assert.equal(shares.timeout, 0);
});

test("empty run list scores zeros", () => {
  const card = scoreRuns([]);
  assert.equal(card.runs, 0);
  assert.equal(card.taskSuccessRate, 0);
  assert.equal(card.toolCallAccuracy, null);
  assert.equal(card.costPerSuccessUsd, null);
});
