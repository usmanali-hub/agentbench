/** Drift verdicts: drift and no-drift cases. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { compareDrift, driftToDict, verdict } from "../src/drift.ts";
import type { Run } from "../src/traces.ts";
import { makeRun, makeStep } from "./helpers.ts";

function healthy(n = 20): Run[] {
  return Array.from({ length: n }, (_, i) => makeRun(`t${i}`));
}

test("no drift when sets match", () => {
  const report = compareDrift(healthy(), healthy());
  assert.equal(report.drifted, false);
  assert.equal(verdict(report), "NO DRIFT");
  assert.deepEqual(report.reasons, []);
});

test("drift on success rate drop", () => {
  const next = [
    ...healthy(12),
    ...Array.from({ length: 8 }, (_, i) =>
      makeRun(`f${i}`, { actual: "wrong" }),
    ),
  ];
  const report = compareDrift(healthy(20), next);
  assert.equal(report.drifted, true);
  assert.ok(report.reasons.some((r) => r.includes("success rate dropped")));
});

test("small drop within threshold is not drift", () => {
  // 1 failure in 40 runs: 2.5pt success drop, 2.5pt mode shift. Both
  // sit under their thresholds, so no drift.
  const next = [...healthy(39), makeRun("f0", { actual: "wrong" })];
  assert.equal(compareDrift(healthy(40), next).drifted, false);
});

test("drift on failure mode shift without big success drop", () => {
  // Same success count, but failures change character: all become loops.
  const baseline = [
    ...healthy(18),
    makeRun("a", { actual: "wrong" }),
    makeRun("b", { actual: "wrong" }),
  ];
  const loopSteps = [makeStep(), makeStep(), makeStep()];
  const next = [
    ...healthy(18),
    makeRun("a", { steps: loopSteps, actual: "wrong" }),
    makeRun("b", { steps: loopSteps, actual: "wrong" }),
    makeRun("c", { steps: loopSteps, actual: "wrong" }),
  ];
  // new has 21 runs, 18 successes (85.7% vs 90%): drop 4.3pts, under 5pt
  // threshold; loop share 0% -> 14.3%, over the 10pt mode threshold.
  const report = compareDrift(baseline, next);
  assert.equal(report.drifted, true);
  assert.ok(report.reasons.some((r) => r.includes("'loop'")));
  assert.ok(!report.reasons.some((r) => r.includes("success rate dropped")));
});

test("cost jump is warning not drift", () => {
  const next = Array.from({ length: 10 }, (_, i) =>
    makeRun(`t${i}`, { cost: 0.05 }),
  );
  const report = compareDrift(healthy(10), next);
  assert.equal(report.drifted, false);
  assert.ok(
    report.warnings.some((w) => w.includes("cost per successful task")),
  );
});

test("custom thresholds", () => {
  const next = [
    ...healthy(16),
    ...Array.from({ length: 4 }, (_, i) =>
      makeRun(`f${i}`, { actual: "wrong" }),
    ),
  ];
  assert.equal(compareDrift(healthy(20), next, 0.1).drifted, true);
  assert.equal(compareDrift(healthy(20), next, 0.25, 0.5).drifted, false);
});

test("report dict shape", () => {
  const dict = driftToDict(compareDrift(healthy(5), healthy(5)));
  assert.equal(dict["verdict"], "NO DRIFT");
  assert.equal((dict["baseline"] as Record<string, unknown>)["runs"], 5);
  assert.equal(
    (dict["thresholds"] as Record<string, unknown>)["success_drop"],
    0.05,
  );
});
