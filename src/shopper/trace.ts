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
  steps: TraceStep[];
  expected_outcome: string;
  actual_outcome: string;
  latency_ms: number;
  tokens: number;
  cost_usd: number;
  status: "ok" | "timeout" | "error" | "needs_clarification";
  failure_category?: string;
}

export class TraceRecorder {
  steps: TraceStep[] = [];
  #started = Date.now();
  taskId: string; task: string; modelProvider: string; model: string;
  constructor(taskId: string, task: string, modelProvider: string, model: string) {
    this.taskId = taskId; this.task = task;
    this.modelProvider = modelProvider; this.model = model;
  }
  record(step: TraceStep) { this.steps.push(step); }
  finish(opts: {
    expectedOutcome: string; actualOutcome: string; tokens?: number;
    costUsd?: number; status?: ShopperTrace["status"]; failureCategory?: string;
  }): ShopperTrace {
    return {
      schema_version: 2,
      task_id: this.taskId, task: this.task,
      agent_version: "shopperos-0.2.0", prompt_version: "shopper-prompt-v1",
      model_provider: this.modelProvider, model: this.model,
      steps: this.steps,
      expected_outcome: opts.expectedOutcome, actual_outcome: opts.actualOutcome,
      latency_ms: Date.now() - this.#started,
      tokens: opts.tokens ?? 0, cost_usd: opts.costUsd ?? 0,
      status: opts.status ?? "ok",
      ...(opts.failureCategory ? { failure_category: opts.failureCategory } : {}),
    };
  }
}
export const traceToJsonl = (t: ShopperTrace) => JSON.stringify(t) + "\n";
