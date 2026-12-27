/** CLI end-to-end: score, drift, report, exit codes. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { main, type CliIo } from "../src/cli.ts";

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
  latency_ms: 1000,
  tokens: 500,
  cost_usd: 0.01,
};

function capture(): { io: CliIo; out: () => string } {
  const chunks: string[] = [];
  return {
    io: { out: (t) => chunks.push(t), err: () => {} },
    out: () => chunks.join("\n"),
  };
}

function write(name: string, runs: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "agentbench-"));
  const path = join(dir, name);
  writeFileSync(
    path,
    runs.map((r) => JSON.stringify(r)).join("\n") + "\n",
    "utf-8",
  );
  return path;
}

test("score command", () => {
  const path = write("runs.jsonl", [
    VALID,
    { ...VALID, task_id: "t2", actual_outcome: "wrong" },
  ]);
  const { io, out } = capture();
  assert.equal(main(["score", path], io), 0);
  assert.ok(out().includes("task success rate     50.0%"));
});

test("score json", () => {
  const path = write("runs.jsonl", [VALID]);
  const { io, out } = capture();
  assert.equal(main(["score", path, "--json"], io), 0);
  const data = JSON.parse(out()) as Record<string, unknown>;
  assert.equal(data["task_success_rate"], 1);
  assert.equal(data["runs"], 1);
});

test("drift command and fail flag", () => {
  const base = write(
    "base.jsonl",
    Array.from({ length: 10 }, (_, i) => ({ ...VALID, task_id: `b${i}` })),
  );
  const next = write(
    "new.jsonl",
    Array.from({ length: 10 }, (_, i) => ({
      ...VALID,
      task_id: `n${i}`,
      actual_outcome: "wrong",
    })),
  );
  const first = capture();
  assert.equal(main(["drift", base, next], first.io), 0);
  assert.ok(first.out().includes("DRIFT"));
  const second = capture();
  assert.equal(main(["drift", base, next, "--fail-on-drift"], second.io), 1);
});

test("report command writes markdown", () => {
  const path = write("runs.jsonl", [VALID]);
  const dir = mkdtempSync(join(tmpdir(), "agentbench-"));
  const out = join(dir, "report.md");
  const { io } = capture();
  assert.equal(main(["report", path, "--out", out], io), 0);
  const text = readFileSync(out, "utf-8");
  assert.ok(text.includes("| Task success rate | 100.0% |"));
  assert.ok(text.includes("## Failure modes"));
});

test("missing file exits 2", () => {
  const { io } = capture();
  assert.equal(main(["score", join(tmpdir(), "agentbench-nope.jsonl")], io), 2);
});

test("all bad lines exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentbench-"));
  const path = join(dir, "bad.jsonl");
  writeFileSync(path, "{nope\n{still nope\n", "utf-8");
  const { io } = capture();
  assert.equal(main(["score", path], io), 2);
});
