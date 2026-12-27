# ShopperOS demo

Reproducible end-to-end demonstration. Scripted-mock planner and fixture
catalog, labelled as such; no API key needed. Checkout stops before payment.

## Option A: command line (fastest proof)

```bash
npm ci --ignore-scripts
npm run demo:e2e
```

Actual output (2026-12-28):

```text
1. Agent: Found 2 in-stock options. Top pick: Velocity Runner, $89.99, rating 4.6,
   stock 14. Prices and stock come from the fixture catalog tool result.
   Added Velocity Runner size 10 and verified it in your cart.
   Mode: scripted-mock planner (not an LLM)
   Products: shoe-run-1 $89.99, shoe-run-3 $49.99
   Comparison cheapest/highest-rated: shoe-run-3 / shoe-run-1
   Verified cart: {"items":[{"productId":"shoe-run-1",...,"quantity":1,...}],"subtotalUsd":89.99}
2. Failure + recovery: Deliberate failure: Cloud Walker add was rejected
   (product_unavailable: Cloud Walker is out of stock). Cart was not claimed
   changed. Recovery: added in-stock alternative Trail Beast GTX size 10,
   $129.50, verified by re-reading cart state.
3. Trace written: demo-trace.jsonl (2 runs)
4. AgentBench score of demo traces: runs 2, successes 2
Demo OK.
```

Score the trace yourself: `npm run agentbench -- score demo-trace.jsonl`

## Option B: web UI

Screenshot captured during Phase 6 verification (UI with verified cart, failure banner, trace, eval dashboard); regenerate by running the UI and the two demo clicks above.

```bash
npm ci --ignore-scripts
npm run build && npm start   # http://localhost:3000
# or: npm run dev
```

1. Submit: "running shoes size 10 under $100, compare them and add the best one"
2. Products and comparison table come from catalog tool results only.
3. Cart panel shows the verified cart; "Prepare checkout" stops before payment.
4. Click **Run failure + recovery demo**: unavailable product is rejected,
   recovery adds a verified alternative, failure banner shows both.
5. Execution trace panel lists every tool call, verification string, retries.
6. AgentBench panel shows metrics from `eval/results/latest.json` (actual
   benchmark execution, scripted-mock, fixture catalog) vs preserved baseline.

Follow-ups work against previous results: "compare them", "add the second
one", "cheaper one".

Real-model mode: set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` (server-side
only) and restart; the same UI then runs the Vercel AI SDK agent loop.
`SHOPPER_MOCK=1` forces mock mode even with a key present.

## Option C: browser verification (Playwright)

```bash
npm run storefront          # local fixture store
npm run test:browser        # needs: npx playwright install chromium
```

Covers popup, unavailable, cart timeout, delayed response, wrong quantity,
expired session, unexpected navigation, disconnect — detection, recovery,
and verified cart DOM state. GitHub Actions runs this job on every push.

## Evaluation

```bash
npm run eval        # execute 16-task benchmark, write eval/results/
npm run eval:ci     # same, gated on eval/thresholds.json
```
