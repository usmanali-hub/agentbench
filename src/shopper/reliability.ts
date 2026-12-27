/**
 * Reliability primitives (Phase 5).
 *
 * Root causes from Phase 4 traces: every failure was non-retryable
 * (product_unavailable x2, missing_size, product_not_found) and the
 * `retryable` flag was never acted on; identical mutating calls were
 * allowed twice (duplicate add could double-add); a model/API failure
 * crashed the agent with no fallback; no tool timeout, no idempotency.
 *
 * Rules enforced here:
 * - Bounded retries only, exponential backoff with cap.
 * - Retry only categories classified retryable. Never blind-retry a
 *   non-idempotent mutation: caller must supply a state check that
 *   proves the effect did not already happen (or an idempotency key
 *   the service deduplicates) before a mutating retry runs.
 * - Loop protection: identical read calls bounded, identical mutating
 *   call after success blocked as duplicate.
 */
export const RETRYABLE_CATEGORIES = new Set([
  "verification_failed", "cart_timeout", "session_expired",
  "unexpected_navigation", "browser_disconnected", "tool_timeout",
  "model_error", "tool_error", "wrong_quantity", "popup_blocked",
]);
export const NON_RETRYABLE_CATEGORIES = new Set([
  "product_unavailable", "product_not_found", "missing_size",
  "invalid_size", "invalid_input", "invalid_output",
  "insufficient_stock", "not_in_cart", "empty_cart", "loop_detected",
  "duplicate_operation", "hallucinated_success",
]);

export function classifyFailure(category: string): { retryable: boolean; kind: string } {
  if (RETRYABLE_CATEGORIES.has(category)) return { retryable: true, kind: "transient" };
  if (NON_RETRYABLE_CATEGORIES.has(category)) return { retryable: false, kind: "permanent" };
  return { retryable: false, kind: "unknown" };
}

export interface RetryPolicy {
  maxAttempts: number;      // total attempts including first, >=1
  baseDelayMs: number;
  maxDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
}
export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 50, maxDelayMs: 1000 };

export function backoffDelayMs(attempt: number, policy: RetryPolicy = DEFAULT_RETRY): number {
  return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** attempt);
}
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface ToolOutcome {
  ok: boolean;
  error?: { category: string; message: string; retryable: boolean };
  [k: string]: unknown;
}

/**
 * Run an operation with bounded retry. `beforeRetry` is the state
 * check: return a verified outcome to stop (effect already applied),
 * or null to allow the retry. For mutating ops without idempotency
 * the caller MUST pass beforeRetry; this function refuses to retry a
 * mutation blind.
 */
export async function withRetry<T extends ToolOutcome>(
  op: () => Promise<T>,
  opts: {
    policy?: RetryPolicy;
    mutating?: boolean;
    idempotent?: boolean;
    beforeRetry?: (last: T, attempt: number) => Promise<T | null>;
  } = {},
): Promise<{ result: T; attempts: number; recovered: boolean }> {
  const policy = opts.policy ?? DEFAULT_RETRY;
  const sleep = policy.sleep ?? realSleep;
  let result = await op();
  let attempts = 1;
  while (!result.ok && attempts < policy.maxAttempts) {
    const category = result.error?.category ?? "tool_error";
    if (!classifyFailure(category).retryable && !result.error?.retryable) break;
    if (opts.mutating && !opts.idempotent && !opts.beforeRetry) break; // never blind-retry mutation
    if (opts.beforeRetry) {
      const already = await opts.beforeRetry(result, attempts);
      if (already) return { result: already, attempts, recovered: true };
    }
    await sleep(backoffDelayMs(attempts - 1, policy));
    result = await op();
    attempts++;
  }
  return { result, attempts, recovered: result.ok && attempts > 1 };
}

/** Timeout wrapper: delayed tool becomes classified tool_timeout. */
export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(`tool timed out after ${ms}ms`) as Error & { category: string };
      e.category = "tool_timeout";
      reject(e);
    }, ms);
  });
  try { return await Promise.race([p, timeout]); }
  finally { clearTimeout(timer); }
}

/**
 * Loop / duplicate guard. Identical read call: max 2 executions.
 * Identical mutating call after a success: blocked (duplicate would
 * double-apply). Different args are never blocked.
 */
export class LoopGuard {
  #counts = new Map<string, number>();
  #mutatingSucceeded = new Set<string>();
  static MUTATING = new Set(["add_to_cart", "remove_from_cart", "prepare_checkout"]);
  check(tool: string, input: unknown): { allowed: boolean; category?: string } {
    const key = `${tool}:${JSON.stringify(input)}`;
    if (LoopGuard.MUTATING.has(tool) && this.#mutatingSucceeded.has(key))
      return { allowed: false, category: "duplicate_operation" };
    const count = (this.#counts.get(key) ?? 0) + 1;
    this.#counts.set(key, count);
    if (count > 2) return { allowed: false, category: "loop_detected" };
    return { allowed: true };
  }
  recordSuccess(tool: string, input: unknown) {
    if (LoopGuard.MUTATING.has(tool))
      this.#mutatingSucceeded.add(`${tool}:${JSON.stringify(input)}`);
  }
}

/** Safe fallback text: states verified cart truth, never claims success. */
export function fallbackText(category: string, cartSummary: string): string {
  return `Something failed (${category}) and I could not finish that step. ` +
    `Verified cart state: ${cartSummary}. No payment was submitted.`;
}
