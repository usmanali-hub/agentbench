# agentbench

![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue)
![License MIT](https://img.shields.io/badge/license-MIT-green)
![Dependencies none](https://img.shields.io/badge/dependencies-none-brightgreen)

**Score agent runs, catch drift before users do.**

**Demo page:** `docs/index.html` — static page, synthetic sample numbers, slider shows the drift threshold. Open the file in a browser, or enable GitHub Pages (Settings → Pages → main /docs) to serve it.

Demo testing hides regressions. An agent can sound right while tool calls, cost, and latency get worse. agentbench reads run traces from JSONL, scores them, and compares a new set against a baseline. It answers: how often does the agent succeed, how does it fail, and did the latest change make it worse.

**Proof on bundled samples:** success rate **97.5% → 72.5%** caught as DRIFT, tool accuracy 100.0% → 94.7%, p95 latency 3081 ms → 6573 ms, cost per success $0.0150 → $0.0205. 31 tests pass. Sample data is synthetic — no real users, no production traces. See Limits, and `examples/failure-case-format.md` for turning a real failure into a regression case.

```bash
git clone https://github.com/usmanali-hub/agentbench
cd agentbench
python -m agentbench drift examples/baseline.jsonl examples/drifted.jsonl
```

Real output:

```text
drift verdict: DRIFT

baseline: 40 runs, success 97.5%, tool accuracy 100.0%, p95 3081 ms
new:      40 runs, success 72.5%, tool accuracy 94.7%,  p95 6573 ms

failure modes (new): timeout 2, loop 3, wrong_tool 3, bad_args 2, wrong_answer 1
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
  -> traces.py   parse + validate, bad lines named and skipped
  -> metrics.py  success, tool accuracy, efficiency, latency, cost
  -> drift.py    failure classification + baseline comparison
  -> report.py   text / JSON / Markdown
  -> cli.py      score | drift | report, --fail-on-drift gates CI
```

Standard library only. No framework, no API key, runs in locked-down CI.

## What it does

- **Scores a run set**: task success rate, tool-call accuracy (correct tool and arguments vs expected), step efficiency (steps used vs optimal), p50/p95 latency, cost per successful task, and failure-mode counts.
- **Classifies failures**: every failed run gets one primary mode — `timeout`, `loop` (same tool+args 3+ times in a row), `wrong_tool`, `bad_args`, or `wrong_answer`.
- **Detects drift**: compares a new set against a baseline. Drift is flagged when the success rate drops more than 5 percentage points or any failure mode's share shifts more than 10 points. Cost-per-success, p95 latency, and tool-accuracy changes are reported as warnings.
- **Writes reports**: text, JSON, or Markdown output. `--fail-on-drift` exits 1, so CI can gate a deploy on it.

## Quickstart

No dependencies beyond Python 3.11+. From the repo root:

```bash
# Score one run file
python -m agentbench score examples/baseline.jsonl

# Compare a new set against a baseline
python -m agentbench drift examples/baseline.jsonl examples/drifted.jsonl

# Write a Markdown report
python -m agentbench report examples/drifted.jsonl --out report.md

# Machine-readable output, and a CI gate
python -m agentbench score examples/baseline.jsonl --json
python -m agentbench drift examples/baseline.jsonl examples/drifted.jsonl --fail-on-drift
```

Regenerate the sample data (deterministic, seeds 42 and 43):

```bash
python examples/generate_samples.py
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
- **Standard library only.** The tool runs anywhere Python does, including locked-down CI. pytest is the only dev dependency.
- **Bad lines never crash a score run.** Real trace files have partial writes. Errors are counted and named by line; valid runs still score.

## Browser flow checks (`browser/`)

Playwright checks against a local fixture shop: popup dismissal, session
state, cart verification, checkout stops before payment. Local fixture
only, no real store. See `browser/README.md`.

## Limits

- The bundled sample data is **synthetic**, generated by `examples/generate_samples.py` with fixed seeds. The numbers above prove the tool works; they say nothing about any real agent.
- Success is exact string match on `expected_outcome` vs `actual_outcome`. Fuzzy or LLM-judged outcomes need a judge upstream that writes the verdict into the trace.
- Tool-call accuracy needs expected tools/args in the trace. Without them the metric reports `n/a` rather than guessing.
- Loop detection only catches consecutive repeats of identical tool+args. Slower cycles (A→B→A→B) are not flagged yet.
- Drift thresholds are heuristics, not statistics. On small run sets, treat a DRIFT verdict as "look now", not proof. Larger sets make the same thresholds meaningful.

## Tests

```bash
python -m pytest
```

31 tests cover metrics math, percentile edges, failure classification priority, drift verdicts (drift, no-drift, mode-shift-only, warning-only), malformed input handling, and CLI exit codes. All pass.

## License

MIT. See [LICENSE](LICENSE).
