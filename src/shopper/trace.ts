export interface TraceStep {
  tool: string;
  args: Record<string, unknown>;
  result?: unknown;
  ok?: boolean;
  verification?: string;
  failureCategory?: string;
  retries: number;
  startedAt: string;
  durationMs: number;
  backend?: string;
  observations?: Array<Record<string, unknown>>;
}

/** Trace v2: superset of agentbench JSONL v1, old scorer still reads it. */
export interface ShopperTrace {
  schema_version: 2;
  task_id: string;
  task: string;
  agent_version: string;
  prompt_version: string;
  model_provider: string;
  model: string;
  execution_backend: string;
  steps: TraceStep[];
  expected_outcome: string;
  actual_outcome: string;
  latency_ms: number;
  tokens: number;
  input_tokens?: number;
  output_tokens?: number;
  cost_usd: number;
  cost_kind: "estimated" | "unavailable" | "mock_zero";
  status: "ok" | "timeout" | "error" | "needs_clarification";
  failure_category?: string;
}

export class TraceRecorder {
  steps: TraceStep[] = [];
  #started = Date.now();
  taskId: string; task: string; modelProvider: string; model: string;
  backend: string;
  constructor(taskId: string, task: string, modelProvider: string, model: string, backend = "service") {
    this.taskId = taskId; this.task = task;
    this.modelProvider = modelProvider; this.model = model; this.backend = backend;
  }
  record(step: TraceStep) { this.steps.push(step); }
  finish(opts: {
    expectedOutcome: string; actualOutcome: string; tokens?: number;
    inputTokens?: number; outputTokens?: number;
    costUsd?: number; costKind?: ShopperTrace["cost_kind"];
    status?: ShopperTrace["status"]; failureCategory?: string;
  }): ShopperTrace {
    return {
      schema_version: 2,
      task_id: this.taskId, task: this.task,
      agent_version: "shopperos-0.2.0", prompt_version: "shopper-prompt-v1",
      model_provider: this.modelProvider, model: this.model,
      execution_backend: this.backend,
      steps: this.steps,
      expected_outcome: opts.expectedOutcome, actual_outcome: opts.actualOutcome,
      latency_ms: Date.now() - this.#started,
      tokens: opts.tokens ?? 0,
      ...(opts.inputTokens !== undefined ? { input_tokens: opts.inputTokens } : {}),
      ...(opts.outputTokens !== undefined ? { output_tokens: opts.outputTokens } : {}),
      cost_usd: opts.costUsd ?? 0,
      cost_kind: opts.costKind ?? (this.modelProvider === "mock" ? "mock_zero" : "unavailable"),
      status: opts.status ?? "ok",
      ...(opts.failureCategory ? { failure_category: opts.failureCategory } : {}),
    };
  }
}
export const traceToJsonl = (t: ShopperTrace) => JSON.stringify(t) + "\n";
