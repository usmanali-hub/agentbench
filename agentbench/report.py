"""Render scorecards and drift reports as text or Markdown."""

from __future__ import annotations

from .drift import DriftReport
from .metrics import FAILURE_MODES, Scorecard


def _fmt_pct(value: float | None) -> str:
    return "n/a" if value is None else f"{value:.1%}"


def _fmt_money(value: float | None) -> str:
    return "n/a" if value is None else f"${value:.4f}"


def scorecard_text(card: Scorecard, title: str = "agentbench score") -> str:
    lines = [
        title,
        "-" * len(title),
        f"runs                  {card.runs}",
        f"successes             {card.successes}",
        f"task success rate     {_fmt_pct(card.task_success_rate)}",
        f"tool-call accuracy    {_fmt_pct(card.tool_call_accuracy)}"
        f"  ({card.correct_steps}/{card.judged_steps} judged steps)",
        f"step efficiency       {card.step_efficiency:.3f}  (mean steps {card.mean_steps:.2f})",
        f"latency p50 / p95     {card.latency_p50_ms:.0f} ms / {card.latency_p95_ms:.0f} ms",
        f"total cost            ${card.total_cost_usd:.4f}  ({card.total_tokens} tokens)",
        f"cost per success      {_fmt_money(card.cost_per_success_usd)}",
        "failure modes:",
    ]
    if card.failure_modes:
        for mode in FAILURE_MODES:
            count = card.failure_modes.get(mode, 0)
            if count:
                share = count / card.runs if card.runs else 0.0
                lines.append(f"  {mode:<14} {count}  ({share:.1%} of runs)")
    else:
        lines.append("  none")
    return "\n".join(lines)


def drift_text(report: DriftReport) -> str:
    lines = [
        f"drift verdict: {report.verdict}",
        "",
        scorecard_text(report.baseline, "baseline"),
        "",
        scorecard_text(report.new, "new"),
        "",
    ]
    if report.reasons:
        lines.append("drift reasons:")
        lines += [f"  - {r}" for r in report.reasons]
    else:
        lines.append("drift reasons: none")
    if report.warnings:
        lines.append("warnings:")
        lines += [f"  - {w}" for w in report.warnings]
    return "\n".join(lines)


def scorecard_markdown(card: Scorecard, title: str = "agentbench report") -> str:
    rows = [
        ("Runs", str(card.runs)),
        ("Successes", str(card.successes)),
        ("Task success rate", _fmt_pct(card.task_success_rate)),
        ("Tool-call accuracy", f"{_fmt_pct(card.tool_call_accuracy)} ({card.correct_steps}/{card.judged_steps} judged steps)"),
        ("Step efficiency", f"{card.step_efficiency:.3f} (mean steps {card.mean_steps:.2f})"),
        ("Latency p50", f"{card.latency_p50_ms:.0f} ms"),
        ("Latency p95", f"{card.latency_p95_ms:.0f} ms"),
        ("Total cost", f"${card.total_cost_usd:.4f}"),
        ("Total tokens", str(card.total_tokens)),
        ("Cost per successful task", _fmt_money(card.cost_per_success_usd)),
    ]
    lines = [f"# {title}", "", "| Metric | Value |", "| --- | --- |"]
    lines += [f"| {name} | {value} |" for name, value in rows]
    lines += ["", "## Failure modes", "", "| Mode | Count | Share of runs |", "| --- | --- | --- |"]
    for mode in FAILURE_MODES:
        count = card.failure_modes.get(mode, 0)
        share = count / card.runs if card.runs else 0.0
        lines.append(f"| {mode} | {count} | {share:.1%} |")
    lines.append("")
    return "\n".join(lines)


def drift_markdown(report: DriftReport) -> str:
    lines = [f"# agentbench drift report", "", f"**Verdict: {report.verdict}**", ""]
    if report.reasons:
        lines.append("## Drift reasons")
        lines += [f"- {r}" for r in report.reasons]
        lines.append("")
    if report.warnings:
        lines.append("## Warnings")
        lines += [f"- {w}" for w in report.warnings]
        lines.append("")
    lines.append(scorecard_markdown(report.baseline, "Baseline"))
    lines.append(scorecard_markdown(report.new, "New"))
    return "\n".join(lines)
