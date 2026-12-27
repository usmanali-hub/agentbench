# Real failure-case format

Sample traces in this repo are **synthetic**, a fixed bundled snapshot. This file shows the
format for turning one real production failure into a regression case. The
example below is illustrative, written by hand — it is not a real user trace.

## One case = one JSONL line

```json
{"task_id": "case-001", "task": "answer refund question", "optimal_steps": 2,
 "steps": [{"tool": "search_docs", "args": {"q": "refund policy"},
            "expected_tool": "search_docs", "expected_args": {"q": "refund policy"}},
           {"tool": "send_reply", "args": {"text": "Refunds take 3 days."},
            "expected_tool": "escalate_to_human", "expected_args": {"reason": "weak_evidence"}}],
 "expected_outcome": "escalated", "actual_outcome": "answered",
 "latency_ms": 4200, "tokens": 1800, "cost_usd": 0.021, "status": "failed"}
```

## Rules for adding a real case

1. Copy the failing run, strip names, emails, order ids, and message text.
2. Keep tool names, argument shape, and the expected tool/args — that is the test.
3. Keep a side note per case, one line: what broke, in plain words. (Example: retrieval returned an old policy doc; agent answered instead of escalating.)
4. Add the line to your regression JSONL and rerun:
   `npm run agentbench -- drift baseline.jsonl regression.jsonl --fail-on-drift`
5. A case only leaves the set when the product behaviour it tests is removed.

Every production bug becomes one line. The set grows where the agent breaks.
