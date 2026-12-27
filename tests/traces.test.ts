/** Trace loading and malformed input handling. */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  TraceError,
  argsCorrect,
  loadRuns,
  parseRun,
  succeeded,
  toolCorrect,
} from "../src/traces.ts";

const VALID = {
  task_id: "t1",
  steps: [
    {
      tool: "search",
      args: { q: "x" },
      expected_tool: "search",
      expected_args: { q: "x" },
    },
  ],
  expected_outcome: "done",
  actual_outcome: "done",
  latency_ms: 1200,
  tokens: 800,
  cost_usd: 0.01,
};

function writeJsonl(lines: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "agentbench-"));
  const path = join(dir, "runs.jsonl");
  writeFileSync(path, lines.join("\n") + "\n", "utf-8");
  return path;
}

test("parse valid run", () => {
  const run = parseRun({ ...VALID }, 1);
  assert.equal(run.taskId, "t1");
  assert.equal(succeeded(run), true);
  assert.equal(toolCorrect(run.steps[0]!), true);
  assert.equal(argsCorrect(run.steps[0]!), true);
});

test("missing field raises", () => {
  const bad: Record<string, unknown> = { ...VALID };
  delete bad["cost_usd"];
  assert.throws(() => parseRun(bad, 3), /cost_usd/);
});

test("negative cost raises", () => {
  assert.throws(() => parseRun({ ...VALID, cost_usd: -1 }, 1), TraceError);
});

test("step without tool raises", () => {
  assert.throws(
    () => parseRun({ ...VALID, steps: [{ args: {} }] }, 1),
    /tool/,
  );
});

test("load skips bad lines and reports them", () => {
  const path = writeJsonl([
    JSON.stringify(VALID),
    "{not json",
    JSON.stringify({ ...VALID, task_id: "t2" }),
    JSON.stringify({ task_id: "broken" }),
    "",
  ]);
  const { runs, errors } = loadRuns(path);
  assert.deepEqual(
    runs.map((r) => r.taskId),
    ["t1", "t2"],
  );
  assert.equal(errors.length, 2);
  assert.match(errors[0]!, /line 2/);
  assert.match(errors[1]!, /line 4/);
});

test("load strict raises on first bad line", () => {
  const path = writeJsonl([JSON.stringify(VALID), "{oops"]);
  assert.throws(() => loadRuns(path, true), /line 2/);
});

test("load missing file raises", () => {
  assert.throws(
    () => loadRuns(join(tmpdir(), "agentbench-nope.jsonl")),
    (exc: NodeJS.ErrnoException) => exc.code === "ENOENT",
  );
});

test("timeout status fails run", () => {
  const run = parseRun(
    { ...VALID, status: "timeout", actual_outcome: "done" },
    1,
  );
  assert.equal(succeeded(run), false);
});
