# agentbench

**Agent evals that catch drift before release | Quality 97.5% → 72.5% flagged in CI | ShopperOS verified cart, never trust the agent claim**

By [Usman Ali](https://github.com/usmanali-hub) — Senior AI Engineer | Agents, RAG and evals in production · [Portfolio](https://usmanali-hub.github.io/Ai-portfolio/)

![TypeScript](https://img.shields.io/badge/typescript-5.x-blue)
![Node 22.18+](https://img.shields.io/badge/node-22.18%2B-green)
![License MIT](https://img.shields.io/badge/license-MIT-green)

**ShopperOS shopping agent + agentbench evaluation. Verified cart state, never trust the agent claim.**

**Static drift demo:** https://usmanali-hub.github.io/agentbench/ — synthetic sample numbers, slider shows the drift threshold. The full ShopperOS web UI runs locally / in Docker (below); it is not hosted on GitHub Pages because it needs the server API.

## ShopperOS web UI (Phase 6)

Next.js + Tailwind interface connected to the real backend: natural-language
requests, products and comparisons from catalog tool results only, follow-up
questions ("compare them", "add the second one"), verified cart, failure and
recovery banner, execution trace inspector, and an AgentBench dashboard fed
by `eval/results/latest.json` (actual benchmark execution). Checkout
preparation stops before payment. The catalog and storefront are fixtures,
labelled in the UI; this is not a live store.

```bash
npm ci --ignore-scripts
npm run build && npm start        # http://localhost:3000
npm run demo:e2e                  # reproducible CLI demo + trace + score
docker compose up --build         # same UI in Docker, health-checked
```

Modes: no API key = deterministic **scripted-mock planner (not an LLM)**,
labelled in UI and traces. Set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`
server-side for the real Vercel AI SDK agent loop (`SHOPPER_MOCK=1` forces
mock). Keys never reach the browser. See `docs/ARCHITECTURE.md` for system
design, MCP contracts, trace schema, evaluation methodology, reliability and
security boundaries, and `docs/DEMO.md` for the walkthrough.

Environment (`.env.example`): `SHOPPER_PROVIDER` (anthropic|openai),
`SHOPPER_MODEL`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `SHOPPER_MOCK`,
`SHOPPER_SESSION_ID`, `SHOPPER_TRACE_FILE`. Cart store is in-memory;
Postgres is an optional docker-compose profile, documented but not wired
(`CartRepository` in `src/shopper/service.ts` is the seam). Health check:
`GET /api/health`. Vercel: `vercel.json` included; set the same env vars in
the Vercel project (server-side) and deploy — no deployment is claimed here
unless verified live.

Demo testing hides regressions. An agent can sound right while tool calls, cost, and latency get worse. agentbench reads run traces from JSONL, scores them, and compares a new set against a baseline. It answers: how often does the agent succeed, how does it fail, and did the latest change make it worse.

**Proof on bundled samples:** success rate **97.5% → 72.5%** caught as DRIFT, tool accuracy 100.0% → 94.7%, p95 latency 3081 ms → 6573 ms, cost per success $0.0150 → $0.0205. 31 tests pass. Sample data is synthetic — no real users, no production traces. See Limits, and `examples/failure-case-format.md` for turning a real failure into a regression case.

```bash
git clone https://github.com/usmanali-hub/agentbench
cd agentbench
npm run agentbench -- drift examples/baseline.jsonl examples/drifted.jsonl
```

Real output:

```text
drift verdict: DRIFT

baseline
--------
runs                  40
successes             39
task success rate     97.5%
tool-call accuracy    100.0%  (95/95 judged steps)
step efficiency       0.940  (mean steps 2.58)
latency p50 / p95     2186 ms / 3081 ms
total cost            $0.5836  (48642 tokens)
cost per success      $0.0150
failure modes:
  wrong_answer   1  (2.5% of runs)

new
---
runs                  40
successes             29
task success rate     72.5%
tool-call accuracy    94.7%  (90/95 judged steps)
step efficiency       0.910  (mean steps 2.75)
latency p50 / p95     3111 ms / 6573 ms
total cost            $0.5956  (49637 tokens)
cost per success      $0.0205
failure modes:
  timeout        2  (5.0% of runs)
  loop           3  (7.5% of runs)
  wrong_tool     3  (7.5% of runs)
  bad_args       2  (5.0% of runs)
  wrong_answer   1  (2.5% of runs)

drift reasons:
  - success rate dropped 25.0% (97.5% -> 72.5%), over the 5% threshold
warnings:
  - cost per successful task changed +37.2% ($0.0150 -> $0.0205)
  - p95 latency changed +113.3% (3081 ms -> 6573 ms)
  - tool-call accuracy dropped 5.3% (100.0% -> 94.7%)
```

## Architecture

```text
JSONL traces
  -> src/traces.ts   parse + validate, bad lines named and skipped
  -> src/metrics.ts  success, tool accuracy, efficiency, latency, cost
  -> src/drift.ts    failure classification + baseline comparison
  -> src/report.ts   text / JSON / Markdown
  -> src/cli.ts      score | drift | report, --fail-on-drift gates CI
```

TypeScript on Node 22.18+. Eval core has no runtime dependencies; ShopperOS uses Vercel AI SDK + Zod. No API key needed for mock demo/tests.

## What it does

- **Scores a run set**: task success rate, tool-call accuracy (correct tool and arguments vs expected), step efficiency (steps used vs optimal), p50/p95 latency, cost per successful task, and failure-mode counts.
- **Classifies failures**: every failed run gets one primary mode — `timeout`, `loop` (same tool+args 3+ times in a row), `wrong_tool`, `bad_args`, or `wrong_answer`.
- **Detects drift**: compares a new set against a baseline. Drift is flagged when the success rate drops more than 5 percentage points or any failure mode's share shifts more than 10 points. Cost-per-success, p95 latency, and tool-accuracy changes are reported as warnings.
- **Writes reports**: text, JSON, or Markdown output. `--fail-on-drift` exits 1, so CI can gate a deploy on it.

## Quickstart

Node 22.18 or newer. From the repo root, no install needed for the CLI or tests:

```bash
# Score one run file
npm run agentbench -- score examples/baseline.jsonl

# Compare a new set against a baseline
npm run agentbench -- drift examples/baseline.jsonl examples/drifted.jsonl

# Write a Markdown report
npm run agentbench -- report examples/drifted.jsonl --out report.md

# Machine-readable output, and a CI gate
npm run agentbench -- score examples/baseline.jsonl --json
npm run agentbench -- drift examples/baseline.jsonl examples/drifted.jsonl --fail-on-drift

# Tests and typecheck (typecheck needs dev dependencies: npm install)
npm test
npm run typecheck
```

Generate new synthetic sample data (deterministic seeds 42 and 43; regenerated sets differ from the bundled snapshot):

```bash
npm run generate-samples -- --out-dir /tmp/agentbench-samples
```

## Trace format

One run per line:

```json
{"task_id": "t001", "task": "book a flight to Denver", "optimal_steps": 3,
 "steps": [{"tool": "search_flights", "args": {"to": "DEN"},
            "expected_tool": "search_flights", "expected_args": {"to": "DEN"}}],
 "expected_outcome": "booked:DEN", "actual_outcome": "booked:DEN",
 "latency_ms": 2400, "tokens": 1500, "cost_usd": 0.018, "status": "ok"}
```

Required: `task_id`, `steps`, `expected_outcome`, `actual_outcome`, `latency_ms`, `tokens`, `cost_usd`. Optional: `task`, `optimal_steps`, `status` (`"ok"` or `"timeout"`), and per-step `expected_tool` / `expected_args`. Steps without expectations are skipped by the accuracy metric, so partial ground truth still works. Malformed lines are reported with line numbers and skipped; `--strict` fails on the first bad line.

## Results on the sample data

Real output from running the CLI on the bundled samples (40 runs each, synthetic data — see Limits):

| Metric | Baseline | Drifted |
| --- | --- | --- |
| Task success rate | 97.5% (39/40) | 72.5% (29/40) |
| Tool-call accuracy | 100.0% (95/95 steps) | 94.7% (90/95 steps) |
| Step efficiency | 0.940 | 0.910 |
| Latency p50 / p95 | 2186 ms / 3081 ms | 3111 ms / 6573 ms |
| Total cost | $0.5836 | $0.5956 |
| Cost per successful task | $0.0150 | $0.0205 |

Failure modes in the drifted set: timeout 2, loop 3, wrong_tool 3, bad_args 2, wrong_answer 1. The baseline had one failure (wrong_answer).

Drift verdict on baseline vs drifted: **DRIFT** — success rate dropped 25.0 points (97.5% → 72.5%), over the 5-point threshold. Warnings fired too: cost per success +37.2%, p95 latency +113.3%, tool-call accuracy −5.3 points. No single failure-mode share crossed the 10-point shift threshold (largest: loop 0% → 7.5%), so the verdict rests on the success-rate drop. That is the honest read: the regression is broad, not one broken tool.

## Failure modes it catches

- **timeout** — run status is `timeout`; the agent ran out of time or budget.
- **loop** — the same tool with the same arguments repeats 3+ times in a row; classic stuck-agent signature.
- **wrong_tool** — a step called a different tool than the expected one; routing or tool-selection regression.
- **bad_args** — right tool, wrong arguments; schema drift or sloppy extraction.
- **wrong_answer** — tools all looked right but the outcome was wrong; reasoning or grounding failure. This is the bucket that needs human review first.

## Design decisions

- **Primary-mode classification with fixed priority** (timeout > loop > wrong_tool > bad_args > wrong_answer). One mode per failed run keeps shares comparable across sets, which is what makes drift detection on the mode mix meaningful.
- **Nearest-rank percentiles** for p50/p95: simple, deterministic, and honest on small samples where interpolation invents precision.
- **Thresholds are absolute percentage points, not relative.** A drop from 97.5% to 92.5% and a drop from 60% to 55% both matter the same way to users. Both thresholds are CLI flags (`--success-drop`, `--mode-shift`).
- **Warnings do not flip the verdict.** Cost and latency regressions matter, but conflating them with quality drift makes the gate noisy. They are reported next to the verdict instead.
- **Eval core dependency-free.** ShopperOS adds `ai`, provider packages, `zod`.
- **Bad lines never crash a score run.** Real trace files have partial writes. Errors are counted and named by line; valid runs still score.

## Browser flow checks (`browser/`)

Playwright checks in TypeScript against a local fixture shop: popup dismissal, session state, cart verification, checkout stops before payment. Local fixture only, no real store. See `browser/README.md`.

## Limits

- The bundled sample data is **synthetic**, a fixed snapshot. The numbers above prove the tool works; they say nothing about any real agent. `examples/generate-samples.ts` makes new synthetic sets with its own seeded PRNG, so regenerated samples differ from the bundled snapshot.
- Success is exact string match on `expected_outcome` vs `actual_outcome`. Fuzzy or LLM-judged outcomes need a judge upstream that writes the verdict into the trace.
- Tool-call accuracy needs expected tools/args in the trace. Without them the metric reports `n/a` rather than guessing.
- Loop detection only catches consecutive repeats of identical tool+args. Slower cycles (A→B→A→B) are not flagged yet.
- Drift thresholds are heuristics, not statistics. On small run sets, treat a DRIFT verdict as "look now", not proof. Larger sets make the same thresholds meaningful.

## Tests

```bash
npm test
```

31 tests cover metrics math, percentile edges, failure classification priority, drift verdicts (drift, no-drift, mode-shift-only, warning-only), malformed input handling, and CLI exit codes. All pass.

## License

MIT. See [LICENSE](LICENSE).


## ShopperOS (Phase 2)

Working shopping agent on Vercel AI SDK. Deterministic fixture catalog (36 products, labelled fixture, not a real store), in-memory cart behind a repository interface, structured tools with Zod input/output validation: `search_products`, `get_product`, `compare_products`, `add_to_cart`, `get_cart`, `remove_from_cart`, `prepare_checkout` (stops before payment, approval required).

Central rule in code: `add_to_cart` succeeds only after cart state is re-read and product ID + quantity verified. A model claim of "added" without verified state is corrected and flagged `hallucinated_success` in the trace. Loop guard blocks repeated identical calls; max steps bounded; missing shoe size asks a clarifying question before any tool call.

```bash
npm ci
npm run shopper-demo          # mock model, no key, prints verified cart + trace JSONL
npm run test:shopper          # Vitest, deterministic mock model
npm run lint && npm run typecheck
# Real model (env key only, never committed):
SHOPPER_PROVIDER=anthropic ANTHROPIC_API_KEY=... npm run shopper-demo -- --real "running shoes size 10 under $100"
# Score the emitted trace with agentbench:
npm run agentbench -- score trace.jsonl
```

Trace v2 (`src/shopper/trace.ts`) is a superset of the agentbench JSONL format: agent/prompt version, model provider+model, per-step args/result/verification/failure category/duration, outcome = verified cart state. Old scorer reads it unchanged.

Architecture: `src/shopper/catalog.ts` fixture catalog, `service.ts` service layer (MCP/Playwright reuse it in Phase 3), `tools.ts` one tool registry + validation, `agent.ts` AI SDK tool loop + guards, `provider.ts` env-configured Anthropic/OpenAI, `trace.ts` trace v2.

Limits Phase 2: fixture catalog, in-memory cart (no Postgres yet), no MCP server, no browser storefront, no frontend, no real payment. Those are Phases 3-6.

## ShopperOS Phase 3: MCP + Playwright storefront

**MCP server** (official TypeScript SDK, stdio) exposes the same 7 tools
through the exact same service layer as the AI SDK agent — one
implementation, two surfaces. Strict Zod input/output schemas declared to
clients, structured `isError` category errors, annotations
(read-only/destructive hints), and an AgentBench trace-v2 record per call.

```bash
npm run mcp                 # stdio MCP server (logs to stderr)
SHOPPER_TRACE_FILE=trace.jsonl npm run mcp
npm run agentbench -- score trace.jsonl
```

**Playwright storefront**: `browser/storefront.ts` is a real local HTTP
store (cookie session, server-side cart, idempotent add) seeded from the
fixture catalog. `browser/shopper-browser.ts` drives it with Playwright:
search, product detail, add-to-cart, cart verification by product ID +
quantity from the cart page DOM, session persistence via `storageState`,
popup handling, unexpected-navigation detection, screenshot + JSON log
artifacts on failure. Checkout stops before payment.

Failure modes are injected by the fixture (`?fail=popup|unavailable|
cart-timeout|delayed|wrong-qty|session-expired|unexpected-nav`) and the
worker must detect and recover: dismiss popup, re-login and re-read cart
before retrying, correct wrong quantity via the cart page, poll cart
state on timeout instead of blind re-adding. Success is only ever
verified browser state. This is a local fixture, not production testing
on live ecommerce sites.

```bash
npm run storefront          # http://127.0.0.1:4173 (PORT env to change)
npm run test:shopper        # Vitest: agent + MCP + storefront HTTP
npx playwright install chromium && npm run test:browser
```

Limits Phase 3: fixture catalog/storefront, in-memory carts, one MCP cart
session per server process, no frontend, no real payment, no live-store
claim. Evaluation depth is Phase 4.

## ShopperOS Phase 4: evaluation

Fixed benchmark `eval/dataset.json` (shopper-benchmark-v1, 16 tasks: discovery, filtering, comparison, selection, cart, multi-step, recovery, unavailable, clarification). `npm run eval` executes actual ShopperOS runs (scripted mock model, labelled mock in traces; tools/catalog/cart verification real), writes traces to `eval/results/traces.jsonl` and report to `eval/results/report.md`. Metrics: task success with Wilson 95% CI, product selection, tool execution success, tool selection accuracy, tool argument accuracy, argument validity, cart verification, recovery, unnecessary/repeated calls, p50/p95 latency, cost (mock = $0, real-model cost not measured). `eval/baseline.json` + comparison with CI-overlap honesty: no significance claimed on small samples. `npm run eval:ci` enforces `eval/thresholds.json` hard thresholds, latency as warning.

Security note (2026-12-28): fresh-clone execution-risk check reviewed. Root package has no lifecycle scripts; only lockfile install script is optional darwin-only fsevents. No child_process in src/browser/examples/tests. Env keys read only in provider.ts/mcp-server.ts. Local runs used `npm ci --ignore-scripts` with API keys unset. Remaining risk: dependency supply chain (mitigated by lockfile integrity + ignore-scripts), real-model runs send prompts to provider when keys configured.

## ShopperOS Phase 5: reliability

Root causes from Phase 4 traces: all failures were permanent
(product_unavailable x2, missing_size, product_not_found) and the
`retryable` flag was never acted on; identical mutating calls were
allowed twice (duplicate add could double-add); model/API failure
crashed the agent; no tool timeout or idempotency.

Implemented (`src/shopper/reliability.ts`): failure classification
(transient vs permanent), bounded retries (max 3) with capped
exponential backoff, tool timeouts (`tool_timeout`), loop guard
(identical reads max 2, identical mutation after success blocked as
`duplicate_operation`), safe fallback stating verified cart truth.
`add_to_cart` accepts an idempotency key (auto-generated per logical
call in reliable execution, reused across retries): replay returns
the verified cart without double-adding; same key with a different
payload is rejected. Mutations are never blind-retried: retry needs
idempotency or a cart state check proving the effect did not already
happen. Model failure mid-task reports `partial:cart:...`, never
success. Browser disconnect is classified `browser_disconnected`
with no success claim. Agent and MCP both run through
`executeToolReliable`; trace steps record retry counts.

Tests: `tests/reliability.test.ts` (16 tests: classification,
backoff, recovery exhaustion, blind-retry refusal, state-check stop,
idempotent replay, duplicate rejection, transient recovery exactly
once, invalid ID no-retry, delayed tool timeout, loop guard,
duplicate add blocked, model failure fallback, partial completion,
hallucinated success, browser disconnect classification) plus a
Playwright disconnect spec. Session expiry, popup, wrong quantity,
unexpected navigation, delayed response and cart timeout recovery
remain covered by the Phase 3 browser specs.

Benchmark before/after (same dataset, baseline preserved): success
16/16 both, delta 0.0pp, Wilson 95% CI 80.6-100% both, recovery
100% (n=2) both, tool accuracy 84% both, cart verification 80%
both, cost $0 mock both. No improvement claimed: sample too small,
CIs overlap. Reliability gains are in failure paths the benchmark
does not exercise, proven by the reliability tests above, not by
benchmark delta. Limits: fixture catalog/storefront, in-memory
idempotency store (per process), scripted mock model, real-model
latency/cost not measured.

## Final engineering corrections (v0.7.0)

**Execution backends.** Agent and MCP tools run behind one
`ShopperBackend` interface (`src/shopper/backend.ts`):
`SHOPPER_BACKEND=service` (default) is the deterministic in-memory
service for unit tests/fast eval; `SHOPPER_BACKEND=browser` executes
the same tool calls as real Playwright actions against the fixture
storefront (`browser/browser-backend.ts`, isolated browser context per
session, cart verified from cart-page DOM, browser observations and
recovery steps recorded in trace steps). Every operation, including
search and product inspection, runs in the caller's own session
context (serialized per session, concurrent across sessions; no shared
search session), and observations are attributed to that session in
traces. Browser `add_to_cart` enforces its idempotency key: intent and
exact expected quantity are recorded before the click, a same-key
retry re-reads the browser cart and never clicks again if the quantity
already landed (timeout-after-click included), and a new key is a new
operation. Integration proof:
`browser/tests/agent-browser.spec.ts` (agent + MCP tool calls reach
Playwright; trace `execution_backend: "browser"`).

```bash
SHOPPER_BACKEND=browser npm run build && SHOPPER_BACKEND=browser npm start
SHOPPER_BACKEND=browser npm run mcp
npx playwright install chromium && npm run test:browser
```

**Claim guard.** Model success text is allowed only when the final
re-read cart exactly matches the initial cart plus successful
additions/removals: exact quantity (excessive quantity fails, not
>=), and a product named in the response must be the product actually
added and verified (claiming product B when only A landed fails).
Checkout claims require a successful `prepare_checkout` and an exact
final cart. No-tool claims, add-then-remove, wrong/excessive quantity,
wrong named product, pre-existing-cart confusion, multi-product
mismatch, and failed operations are corrected and flagged
`hallucinated_success` (`verifyFinalClaim` regression tests).

**Evaluation names are literal.** Tool execution success (calls that
ran ok) is distinct from tool selection accuracy (actual sequence vs
`expectedTools`), tool argument accuracy (vs `expectedArgs`), and
product selection (all tasks with acceptable IDs in the denominator,
failed/missing selections counted). The scripted-mock benchmark is a
deterministic tool-execution benchmark, not proof of autonomous LLM
decision-making. `npm run eval:real` runs the same dataset with a
configured real provider (script ignored, separate `*-real` result
files) and errors clearly when no key is set; it never substitutes
mock results.

**Conversation + provider.** The UI sends bounded history (last 12
messages) to the real agent; follow-ups keep product references.
Provider is inferred from the configured key when `SHOPPER_PROVIDER`
is unset (OpenAI-only selects OpenAI); explicit provider with a
missing key, both keys without a choice, and unknown providers are
clear configuration errors, never silent mock fallback.

**Session security (local/demo).** Cart sessions are server-issued
signed HttpOnly cookies; client-supplied session IDs are never
trusted, so guessing an ID cannot reach another cart. Per-session
rate limit (30/min) and model budget (60/day) are env-tunable
(`SHOPPER_RATE_LIMIT_PER_MIN`, `SHOPPER_MODEL_REQUESTS_PER_DAY`,
`SESSION_SECRET`). This is demo-grade ownership, not production
authentication: a public deployment still needs real auth, a shared
rate limiter, and persistent carts. API keys stay server-side.

**Trace cost.** Traces record provider-reported input/output tokens,
execution backend, and `cost_kind`: `estimated` only for models with
a list price in `provider.ts`, `unavailable` otherwise, `mock_zero`
for mock. No fabricated cost or latency.

Limits unchanged: fixture catalog/storefront (not live merchants), no
real purchasing, in-memory carts, real-model benchmark not measured
until `eval:real` is run with a key, GitHub Pages demo is static and
does not imply a live backend.
