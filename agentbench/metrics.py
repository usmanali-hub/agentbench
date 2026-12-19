"""Score a set of agent runs.

Metrics:
    task_success_rate     fraction of runs whose outcome matches expected
    tool_call_accuracy    fraction of judged steps with correct tool AND args
    step_efficiency       mean(optimal_steps / steps_used), capped at 1.0
    latency p50 / p95     nearest-rank percentiles of run latency
    cost_per_success      total cost / successful runs (None if no success)
    failure_modes         primary failure mode per failed run:
                          timeout, loop, wrong_tool, bad_args, wrong_answer

Failure-mode priority (first match wins):
    timeout      status == "timeout"
    loop         same tool+args called 3+ times in a row
    wrong_tool   a step called a tool other than the expected tool
    bad_args     tool was right but arguments differed from expected
    wrong_answer outcome differed with no tool/args error found
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from .traces import Run

FAILURE_MODES = ("timeout", "loop", "wrong_tool", "bad_args", "wrong_answer")
LOOP_REPEAT_THRESHOLD = 3


def _has_loop(run: Run) -> bool:
    """True when the same tool+args repeats LOOP_REPEAT_THRESHOLD times in a row."""
    streak = 1
    for prev, cur in zip(run.steps, run.steps[1:]):
        if cur.tool == prev.tool and cur.args == prev.args:
            streak += 1
            if streak >= LOOP_REPEAT_THRESHOLD:
                return True
        else:
            streak = 1
    return False


def classify_failure(run: Run) -> str | None:
    """Primary failure mode for a run, or None when the run succeeded."""
    if run.succeeded:
        return None
    if run.status == "timeout":
        return "timeout"
    if _has_loop(run):
        return "loop"
    if any(step.tool_correct is False for step in run.steps):
        return "wrong_tool"
    if any(step.args_correct is False for step in run.steps):
        return "bad_args"
    return "wrong_answer"


def percentile(values: list[float], pct: float) -> float:
    """Nearest-rank percentile. pct in (0, 100]. Empty input -> 0.0."""
    if not values:
        return 0.0
    ordered = sorted(values)
    rank = max(1, math.ceil(pct / 100.0 * len(ordered)))
    return ordered[rank - 1]


@dataclass
class Scorecard:
    runs: int
    successes: int
    task_success_rate: float
    tool_call_accuracy: float | None  # None when no step has expectations
    judged_steps: int
    correct_steps: int
    step_efficiency: float
    mean_steps: float
    latency_p50_ms: float
    latency_p95_ms: float
    total_cost_usd: float
    total_tokens: int
    cost_per_success_usd: float | None
    failure_modes: dict[str, int] = field(default_factory=dict)

    def failure_shares(self) -> dict[str, float]:
        """Share of all runs per failure mode (0.0 when no runs)."""
        if self.runs == 0:
            return {mode: 0.0 for mode in FAILURE_MODES}
        return {mode: self.failure_modes.get(mode, 0) / self.runs for mode in FAILURE_MODES}

    def as_dict(self) -> dict:
        return {
            "runs": self.runs,
            "successes": self.successes,
            "task_success_rate": round(self.task_success_rate, 4),
            "tool_call_accuracy": (
                round(self.tool_call_accuracy, 4) if self.tool_call_accuracy is not None else None
            ),
            "judged_steps": self.judged_steps,
            "correct_steps": self.correct_steps,
            "step_efficiency": round(self.step_efficiency, 4),
            "mean_steps": round(self.mean_steps, 2),
            "latency_p50_ms": round(self.latency_p50_ms, 1),
            "latency_p95_ms": round(self.latency_p95_ms, 1),
            "total_cost_usd": round(self.total_cost_usd, 4),
            "total_tokens": self.total_tokens,
            "cost_per_success_usd": (
                round(self.cost_per_success_usd, 4) if self.cost_per_success_usd is not None else None
            ),
            "failure_modes": dict(self.failure_modes),
        }


def score_runs(runs: list[Run]) -> Scorecard:
    """Compute the scorecard for a list of runs. Empty list scores zeros."""
    n = len(runs)
    successes = sum(1 for r in runs if r.succeeded)

    judged = 0
    correct = 0
    for run in runs:
        for step in run.steps:
            if step.tool_correct is None and step.args_correct is None:
                continue
            judged += 1
            tool_ok = step.tool_correct is not False
            args_ok = step.args_correct is not False
            if tool_ok and args_ok:
                correct += 1

    efficiencies = [
        min(1.0, r.optimal / r.steps_used) if r.steps_used else 0.0 for r in runs
    ]
    latencies = [r.latency_ms for r in runs]
    total_cost = sum(r.cost_usd for r in runs)

    modes: dict[str, int] = {}
    for run in runs:
        mode = classify_failure(run)
        if mode is not None:
            modes[mode] = modes.get(mode, 0) + 1

    return Scorecard(
        runs=n,
        successes=successes,
        task_success_rate=(successes / n) if n else 0.0,
        tool_call_accuracy=(correct / judged) if judged else None,
        judged_steps=judged,
        correct_steps=correct,
        step_efficiency=(sum(efficiencies) / n) if n else 0.0,
        mean_steps=(sum(r.steps_used for r in runs) / n) if n else 0.0,
        latency_p50_ms=percentile(latencies, 50),
        latency_p95_ms=percentile(latencies, 95),
        total_cost_usd=total_cost,
        total_tokens=sum(r.tokens for r in runs),
        cost_per_success_usd=(total_cost / successes) if successes else None,
        failure_modes=modes,
    )
