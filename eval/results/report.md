# ShopperOS evaluation report

Dataset shopper-benchmark-v1, agent shopperos-0.2.0, model scripted-mock (not a real model). Traces: eval/results/traces.jsonl (actual executions, mock labelled).

- Tasks: 16, successes: 16, success rate 100.0% (95% CI 80.6-100.0%)
- Product selection: 100.0% (n=9)
- Tool-call accuracy: 84.0% (25 calls), argument validity 100.0%
- Cart verification accuracy: 80.0% (15 checks)
- Recovery success: 100.0% (n=2)
- Unnecessary calls: 0, repeated calls: 0
- Latency p50 4ms p95 35ms (local mock, not model latency)
- Cost: $0/task. mock model, cost 0 by construction; real-model cost not measured.
- Failures: {"product_unavailable":2,"missing_size":1,"product_not_found":1}

Baseline comparison: success delta 0.0pp, p95 delta -3ms. Sample too small / CIs overlap: no statistically meaningful improvement claimed.
