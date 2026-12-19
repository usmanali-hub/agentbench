# agentbench report

| Metric | Value |
| --- | --- |
| Runs | 40 |
| Successes | 29 |
| Task success rate | 72.5% |
| Tool-call accuracy | 94.7% (90/95 judged steps) |
| Step efficiency | 0.910 (mean steps 2.75) |
| Latency p50 | 3111 ms |
| Latency p95 | 6573 ms |
| Total cost | $0.5956 |
| Total tokens | 49637 |
| Cost per successful task | $0.0205 |

## Failure modes

| Mode | Count | Share of runs |
| --- | --- | --- |
| timeout | 2 | 5.0% |
| loop | 3 | 7.5% |
| wrong_tool | 3 | 7.5% |
| bad_args | 2 | 5.0% |
| wrong_answer | 1 | 2.5% |
