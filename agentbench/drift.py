"""Compare a new run set against a baseline and flag drift.

Drift is flagged when either:
    - task success rate drops by more than `success_drop_threshold`
      (absolute, default 0.05 = 5 percentage points), or
    - any failure mode's share of runs shifts by more than
      `mode_shift_threshold` (absolute, default 0.10).

Cost-per-success and p95 latency changes are reported as warnings.
They inform the verdict text but do not flip it on their own.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .metrics import Scorecard, score_runs
from .traces import Run


@dataclass
class DriftReport:
    baseline: Scorecard
    new: Scorecard
    drifted: bool
    reasons: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    success_drop_threshold: float = 0.05
    mode_shift_threshold: float = 0.10

    @property
    def verdict(self) -> str:
        return "DRIFT" if self.drifted else "NO DRIFT"

    def as_dict(self) -> dict:
        return {
            "verdict": self.verdict,
            "drifted": self.drifted,
            "reasons": list(self.reasons),
            "warnings": list(self.warnings),
            "baseline": self.baseline.as_dict(),
            "new": self.new.as_dict(),
            "thresholds": {
                "success_drop": self.success_drop_threshold,
                "mode_shift": self.mode_shift_threshold,
            },
        }


def compare_drift(
    baseline_runs: list[Run],
    new_runs: list[Run],
    success_drop_threshold: float = 0.05,
    mode_shift_threshold: float = 0.10,
) -> DriftReport:
    """Score both sets and decide whether the new set drifted."""
    base = score_runs(baseline_runs)
    new = score_runs(new_runs)
    reasons: list[str] = []
    warnings: list[str] = []

    drop = base.task_success_rate - new.task_success_rate
    if drop > success_drop_threshold:
        reasons.append(
            f"success rate dropped {drop:.1%} "
            f"({base.task_success_rate:.1%} -> {new.task_success_rate:.1%}), "
            f"over the {success_drop_threshold:.0%} threshold"
        )

    base_shares = base.failure_shares()
    new_shares = new.failure_shares()
    for mode in sorted(base_shares):
        shift = new_shares[mode] - base_shares[mode]
        if abs(shift) > mode_shift_threshold:
            direction = "rose" if shift > 0 else "fell"
            reasons.append(
                f"failure mode '{mode}' share {direction} {abs(shift):.1%} "
                f"({base_shares[mode]:.1%} -> {new_shares[mode]:.1%})"
            )

    if base.cost_per_success_usd and new.cost_per_success_usd:
        change = (new.cost_per_success_usd - base.cost_per_success_usd) / base.cost_per_success_usd
        if abs(change) > 0.20:
            warnings.append(
                f"cost per successful task changed {change:+.1%} "
                f"(${base.cost_per_success_usd:.4f} -> ${new.cost_per_success_usd:.4f})"
            )
    if base.latency_p95_ms > 0:
        change = (new.latency_p95_ms - base.latency_p95_ms) / base.latency_p95_ms
        if abs(change) > 0.25:
            warnings.append(
                f"p95 latency changed {change:+.1%} "
                f"({base.latency_p95_ms:.0f} ms -> {new.latency_p95_ms:.0f} ms)"
            )
    if base.tool_call_accuracy is not None and new.tool_call_accuracy is not None:
        drop_acc = base.tool_call_accuracy - new.tool_call_accuracy
        if drop_acc > 0.05:
            warnings.append(
                f"tool-call accuracy dropped {drop_acc:.1%} "
                f"({base.tool_call_accuracy:.1%} -> {new.tool_call_accuracy:.1%})"
            )

    return DriftReport(
        baseline=base,
        new=new,
        drifted=bool(reasons),
        reasons=reasons,
        warnings=warnings,
        success_drop_threshold=success_drop_threshold,
        mode_shift_threshold=mode_shift_threshold,
    )
