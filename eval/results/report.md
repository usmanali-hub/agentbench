# ShopperOS evaluation report

Dataset shopper-benchmark-v1, agent shopperos-0.2.0, scripted-mock (not a real model); deterministic tool-execution benchmark, not autonomous LLM decision-making. Traces: eval/results/traces.jsonl.

- Tasks: 16, successes: 16, success rate 100.0% (95% CI 80.6-100.0%)
- Product selection: 92.3% (n=13)
- Tool execution success: 84.0% (25 calls); tool selection accuracy 100.0% (25 positions); tool argument accuracy 100.0% (22 positions); argument validity 100.0%
- Cart verification accuracy: 80.0% (15 checks)
- Recovery success: 100.0% (n=2)
- Unnecessary calls: 0, repeated calls: 0
- Latency p50 6ms p95 41ms (local mock, not model latency)
- Cost: $0/task. mock model, cost 0 by construction; real-model cost not measured.
- Failures: {"product_unavailable":2,"missing_size":1,"product_not_found":1}

Baseline comparison: success delta 0.0pp, p95 delta 3ms. Sample too small / CIs overlap: no statistically meaningful improvement claimed.
