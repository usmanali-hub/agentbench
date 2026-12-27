/**
 * Load and validate agent run traces from JSONL files.
 *
 * One run per line. Required fields:
 *   task_id, steps, expected_outcome, actual_outcome,
 *   latency_ms, tokens, cost_usd
 * Optional fields:
 *   task, optimal_steps, status ("ok" default, or "timeout")
 * Each step: tool, args, and optional expected_tool / expected_args.
 */
import { readFileSync } from "node:fs";

export class TraceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TraceError";
  }
}

export type JsonObject = Record<string, unknown>;

export interface Step {
  tool: string;
  args: JsonObject;
  expectedTool: string | null;
  expectedArgs: JsonObject | null;
}

export interface Run {
  taskId: string;
  steps: Step[];
  expectedOutcome: string;
  actualOutcome: string;
  latencyMs: number;
  tokens: number;
  costUsd: number;
  task: string;
  optimalSteps: number | null;
  status: string;
}

export function toolCorrect(step: Step): boolean | null {
  if (step.expectedTool === null) return null;
  return step.tool === step.expectedTool;
}

/** Deep equality for JSON values, key order does not matter. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => jsonEqual(item, b[i]))
    );
  }
  if (typeof a === "object") {
    const aObj = a as JsonObject;
    const bObj = b as JsonObject;
    const aKeys = Object.keys(aObj);
    return (
      aKeys.length === Object.keys(bObj).length &&
      aKeys.every(
        (key) => Object.hasOwn(bObj, key) && jsonEqual(aObj[key], bObj[key]),
      )
    );
  }
  return false;
}

export function argsCorrect(step: Step): boolean | null {
  if (step.expectedArgs === null) return null;
  return jsonEqual(step.args, step.expectedArgs);
}

export function succeeded(run: Run): boolean {
  return run.status === "ok" && run.actualOutcome === run.expectedOutcome;
}

export function stepsUsed(run: Run): number {
  return run.steps.length;
}

export function optimal(run: Run): number {
  return run.optimalSteps ? run.optimalSteps : Math.max(1, run.steps.length);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStep(raw: unknown, lineNo: number, idx: number): Step {
  if (!isObject(raw)) {
    throw new TraceError(`line ${lineNo}: step ${idx} is not an object`);
  }
  const tool = raw["tool"];
  if (typeof tool !== "string" || !tool) {
    throw new TraceError(`line ${lineNo}: step ${idx} has no 'tool' string`);
  }
  const args = raw["args"] ?? {};
  if (!isObject(args)) {
    throw new TraceError(`line ${lineNo}: step ${idx} 'args' is not an object`);
  }
  const expectedArgs = raw["expected_args"] ?? null;
  if (expectedArgs !== null && !isObject(expectedArgs)) {
    throw new TraceError(
      `line ${lineNo}: step ${idx} 'expected_args' is not an object`,
    );
  }
  const expectedTool = raw["expected_tool"] ?? null;
  if (expectedTool !== null && typeof expectedTool !== "string") {
    throw new TraceError(
      `line ${lineNo}: step ${idx} 'expected_tool' is not a string`,
    );
  }
  return { tool, args, expectedTool, expectedArgs };
}

function toNumber(value: unknown, lineNo: number, field: string): number {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  if (!Number.isFinite(num)) {
    throw new TraceError(`line ${lineNo}: '${field}' is not a number`);
  }
  return num;
}

function toStringField(value: unknown, lineNo: number, field: string): string {
  if (typeof value !== "string") {
    throw new TraceError(`line ${lineNo}: '${field}' is not a string`);
  }
  return value;
}

/** Parse one decoded JSON object into a Run. Throws TraceError. */
export function parseRun(raw: unknown, lineNo = 0): Run {
  if (!isObject(raw)) {
    throw new TraceError(`line ${lineNo}: run is not a JSON object`);
  }
  for (const key of [
    "task_id",
    "steps",
    "expected_outcome",
    "actual_outcome",
    "latency_ms",
    "tokens",
    "cost_usd",
  ]) {
    if (!(key in raw)) {
      throw new TraceError(`line ${lineNo}: missing required field '${key}'`);
    }
  }
  if (!Array.isArray(raw["steps"])) {
    throw new TraceError(`line ${lineNo}: 'steps' is not a list`);
  }
  const steps = raw["steps"].map((s, i) => parseStep(s, lineNo, i));
  const latencyMs = toNumber(raw["latency_ms"], lineNo, "latency_ms");
  const tokens = Math.trunc(toNumber(raw["tokens"], lineNo, "tokens"));
  const costUsd = toNumber(raw["cost_usd"], lineNo, "cost_usd");
  if (latencyMs < 0 || tokens < 0 || costUsd < 0) {
    throw new TraceError(`line ${lineNo}: latency/tokens/cost must be >= 0`);
  }
  let optimalSteps: number | null = null;
  if (raw["optimal_steps"] != null) {
    optimalSteps = Math.trunc(
      toNumber(raw["optimal_steps"], lineNo, "optimal_steps"),
    );
    if (optimalSteps < 1) {
      throw new TraceError(`line ${lineNo}: 'optimal_steps' must be >= 1`);
    }
  }
  return {
    taskId: toStringField(raw["task_id"], lineNo, "task_id"),
    steps,
    expectedOutcome: toStringField(
      raw["expected_outcome"],
      lineNo,
      "expected_outcome",
    ),
    actualOutcome: toStringField(
      raw["actual_outcome"],
      lineNo,
      "actual_outcome",
    ),
    latencyMs,
    tokens,
    costUsd,
    task: typeof raw["task"] === "string" ? raw["task"] : "",
    optimalSteps,
    status: typeof raw["status"] === "string" ? raw["status"] : "ok",
  };
}

/**
 * Load runs from a JSONL file.
 * Blank lines are skipped. In strict mode the first bad line throws
 * TraceError; otherwise bad lines are collected in errors and valid
 * runs still load. A missing file throws the fs error (code ENOENT).
 */
export function loadRuns(
  path: string,
  strict = false,
): { runs: Run[]; errors: string[] } {
  const runs: Run[] = [];
  const errors: string[] = [];
  const text = readFileSync(path, "utf-8");
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const lineNo = index + 1;
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (exc) {
      const msg = `line ${lineNo}: invalid JSON (${(exc as Error).message})`;
      if (strict) throw new TraceError(msg);
      errors.push(msg);
      return;
    }
    try {
      runs.push(parseRun(raw, lineNo));
    } catch (exc) {
      if (strict) throw exc;
      errors.push((exc as Error).message);
    }
  });
  return { runs, errors };
}
