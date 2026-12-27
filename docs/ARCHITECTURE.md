# ShopperOS architecture

Central principle: **never trust the agent's claim that an action succeeded.
Verify the actual application or browser state.** A cart mutation is success
only after cart state is re-read and product ID + quantity match.

## System

```text
Browser UI (Next.js + Tailwind, app/page.tsx)
  -> API routes (app/api/{chat,cart,eval,health,demo})  [server only, Zod-validated]
    -> src/web/planner.ts
       real-model mode: runShopperAgent (Vercel AI SDK tool loop)
       mock mode: deterministic scripted planner, labelled "scripted-mock (not an LLM)"
    -> src/shopper/tools.ts   one tool registry, input+output Zod validation
    -> src/shopper/reliability.ts  bounded retry, backoff, idempotency, loop guard
    -> src/shopper/service.ts ShopperService (single business-logic implementation)
    -> src/shopper/catalog.ts deterministic fixture catalog (36 products, labelled fixture)
    -> CartRepository (in-memory today; interface ready for Postgres)

MCP clients -> src/mcp-server.ts (official TS MCP SDK, stdio)
  -> same tool registry -> same ShopperService. No duplicated logic.

Playwright -> browser/storefront.ts (local HTTP fixture store, cookie session,
  server cart, deliberate failure modes) -> browser/shopper-browser.ts
  verifies cart DOM by product ID + quantity after every action.

Every execution -> trace v2 JSONL (src/shopper/trace.ts)
  -> AgentBench scorer (src/traces.ts, src/metrics.ts, src/drift.ts)
  -> benchmark (eval/dataset.json, src/eval/benchmark.ts, eval/results/)
```

## Agent execution lifecycle

1. Request arrives; missing shoe size returns a clarifying question, cart untouched.
2. Model (or scripted planner) calls tools. Every tool input and output is
   Zod-validated; invalid input returns a structured `invalid_input` error.
3. Transient failures retry with capped exponential backoff (max 3 attempts).
   `add_to_cart` carries an idempotency key reused across retries, so a retry
   after a timeout replays the verified result instead of double-adding.
   Other mutations re-check cart state before any retry. Permanent failures
   (unavailable, not found, missing size) are never retried.
4. LoopGuard blocks identical repeated reads and duplicate mutations.
5. After a mutation, cart state is re-read and verified. Mismatch is
   `verification_failed`, never success. A model claim of "added" without
   verified state is corrected and flagged `hallucinated_success`.
6. Model/API failure returns a safe fallback stating verified cart truth;
   partial completion is reported as `partial:cart:...`, never success.
7. Checkout preparation returns `approval_required` and stops before payment.
   No payment code exists in this repo.

## MCP tool contracts

`npm run mcp` starts a stdio MCP server (official TypeScript SDK) exposing
exactly seven tools, sharing schemas and service logic with the agent:

| Tool | Input | Output / errors |
|---|---|---|
| `search_products` | query, category?, maxPriceUsd?, minRating?, size?, inStockOnly, limit | products[] from fixture catalog |
| `get_product` | productId | product, or `product_not_found` |
| `compare_products` | productIds[2..5] | products, cheapestId, highestRatedId |
| `add_to_cart` | productId, quantity, size?, idempotencyKey? | verified cart, or `product_unavailable` / `missing_size` / `insufficient_stock` / `verification_failed` |
| `get_cart` | — | cart re-read from repository, verified flag |
| `remove_from_cart` | productId | verified absence, or `not_in_cart` |
| `prepare_checkout` | — | `approval_required`, stops before payment; `empty_cart` if empty |

Errors are structured (`isError` with category/message/retryable), never raw
exceptions. `SHOPPER_TRACE_FILE=trace.jsonl npm run mcp` appends one trace-v2
line per call.

## Trace schema (v2)

One JSON object per execution, superset of AgentBench JSONL v1 so the old
scorer reads it: `schema_version`, `task_id`, `task`, `agent_version`,
`prompt_version`, `model_provider`, `model`, `steps[]` (tool, args, result,
ok, verification, failureCategory, retries, startedAt, durationMs),
`expected_outcome`, `actual_outcome`, `latency_ms`, `tokens`, `cost_usd`,
`status`, `failure_category`.

## Evaluation methodology

`eval/dataset.json` is a fixed, version-controlled 16-task benchmark
(discovery, filtering, comparison, selection, cart, multi-step, unavailable,
recovery, incorrect product, clarification, checkout) with independent
expected assertions. `npm run eval` executes actual ShopperOS runs with a
scripted mock model, labelled as such in every trace and report; it does not
present synthetic traces as real-model executions. Metrics: task success
(Wilson 95% CI), product selection, tool execution success, tool selection accuracy, tool argument accuracy, argument validity,
cart verification accuracy, recovery success, unnecessary/repeated calls,
p50/p95 latency, cost per task and per success ($0 mock by construction;
real-model cost not measured). Baseline (`eval/baseline.json`) is preserved;
comparison reports deltas with sample sizes and refuses significance claims
when CIs overlap. `npm run eval:ci` gates on `eval/thresholds.json`
(configurable; hard failures vs warnings separated).

## Reliability and recovery

Failure classification transient vs permanent; bounded retries; capped
backoff 50→100→200 ms; tool timeout; idempotent add; state check before
mutating retry; loop guard; safe fallback with verified cart truth; browser
disconnect classified `browser_disconnected` with screenshot + JSON log
artifacts. Playwright storefront failure modes (`?fail=`): popup, unavailable,
cart-timeout, delayed, wrong-qty, session-expired, unexpected-nav — each
tested for detection, recovery, and verified final state in CI.

## Security boundaries

- API keys are server-side environment variables only; never sent to the
  browser, never committed. `.env.example` contains placeholders only.
- All API route inputs are Zod-validated with size limits.
- No payment credentials, no order submission, no real store integration.
- Install route used in development: `npm ci --ignore-scripts`. Root
  package.json has no lifecycle scripts; the only lockfile install script is
  optional darwin-only `fsevents`. Remaining risk: dependency supply chain
  (mitigated by lockfile integrity + ignore-scripts) and, in real-model mode,
  prompts are sent to the configured provider.
- Fixture catalog/storefront data is labelled everywhere it appears.

## Known limitations

- Fixture catalog and local storefront; not live ecommerce, no real users.
- Cart and idempotency stores are in-memory per process; restart loses them.
  Postgres is documented in docker-compose as an optional profile but is
  **not wired** — `CartRepository` is the seam where it would plug in.
- Benchmark model is a scripted mock; real-model quality, latency, and cost
  are not measured. n=16 is small; CIs are wide by design.
- Browser tests run in GitHub Actions; local run needs
  `npx playwright install chromium`.
- One MCP cart session per server process.

## Corrections v0.7.0

- Backends: `ShopperBackend` interface; service (in-memory) vs browser
  (Playwright fixture storefront, per-session browser contexts, DOM
  cart verification, observations in traces). Agent and MCP share it.
- Final-state claim guard: success text checked against final re-read
  cart product+quantity / verified checkout preparation.
- Metrics: execution success, selection accuracy (vs expectedTools),
  argument accuracy (vs expectedArgs), product selection with full
  denominator. Mock benchmark = deterministic tool-execution benchmark.
  `eval:real` requires a provider key, separate result files.
- History: bounded last-12 messages into the real agent prompt.
- Provider: inferred from key; config errors explicit.
- Sessions: signed HttpOnly cookie ownership, client IDs untrusted,
  per-session rate limit + model budget. Local/demo only; production
  needs real auth, shared limiter, persistent carts.
- Traces: execution_backend, input/output tokens, cost_kind
  estimated|unavailable|mock_zero.
