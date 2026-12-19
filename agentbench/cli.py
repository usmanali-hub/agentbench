"""Command line interface.

Usage:
    python -m agentbench score runs.jsonl [--json] [--strict]
    python -m agentbench drift baseline.jsonl new.jsonl [--json] [--fail-on-drift]
    python -m agentbench report runs.jsonl --out report.md
    python -m agentbench drift baseline.jsonl new.jsonl --out report.md
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .drift import compare_drift
from .metrics import score_runs
from .report import drift_markdown, drift_text, scorecard_markdown, scorecard_text
from .traces import TraceError, load_runs


def _load_or_exit(path: str, strict: bool):
    try:
        runs, errors = load_runs(path, strict=strict)
    except FileNotFoundError:
        print(f"error: file not found: {path}", file=sys.stderr)
        raise SystemExit(2)
    except TraceError as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(2)
    for err in errors:
        print(f"warning: skipped {err}", file=sys.stderr)
    if not runs:
        print(f"error: no valid runs in {path}", file=sys.stderr)
        raise SystemExit(2)
    return runs


def _cmd_score(args: argparse.Namespace) -> int:
    runs = _load_or_exit(args.runs, args.strict)
    card = score_runs(runs)
    if args.out:
        Path(args.out).write_text(scorecard_markdown(card), encoding="utf-8")
        print(f"wrote {args.out}")
    if args.json:
        print(json.dumps(card.as_dict(), indent=2))
    else:
        print(scorecard_text(card))
    return 0


def _cmd_drift(args: argparse.Namespace) -> int:
    baseline = _load_or_exit(args.baseline, args.strict)
    new = _load_or_exit(args.new, args.strict)
    report = compare_drift(
        baseline,
        new,
        success_drop_threshold=args.success_drop,
        mode_shift_threshold=args.mode_shift,
    )
    if args.out:
        Path(args.out).write_text(drift_markdown(report), encoding="utf-8")
        print(f"wrote {args.out}")
    if args.json:
        print(json.dumps(report.as_dict(), indent=2))
    else:
        print(drift_text(report))
    if args.fail_on_drift and report.drifted:
        return 1
    return 0


def _cmd_report(args: argparse.Namespace) -> int:
    runs = _load_or_exit(args.runs, args.strict)
    card = score_runs(runs)
    Path(args.out).write_text(scorecard_markdown(card), encoding="utf-8")
    print(f"wrote {args.out}")
    print(scorecard_text(card))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="agentbench",
        description="Score agent runs, catch drift before users do.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_score = sub.add_parser("score", help="score one JSONL run file")
    p_score.add_argument("runs", help="path to runs JSONL")
    p_score.add_argument("--json", action="store_true", help="print JSON instead of text")
    p_score.add_argument("--out", help="also write a Markdown report to this path")
    p_score.add_argument("--strict", action="store_true", help="fail on the first bad line")
    p_score.set_defaults(func=_cmd_score)

    p_drift = sub.add_parser("drift", help="compare a new run file against a baseline")
    p_drift.add_argument("baseline", help="path to baseline JSONL")
    p_drift.add_argument("new", help="path to new JSONL")
    p_drift.add_argument("--json", action="store_true", help="print JSON instead of text")
    p_drift.add_argument("--out", help="also write a Markdown report to this path")
    p_drift.add_argument("--strict", action="store_true", help="fail on the first bad line")
    p_drift.add_argument("--success-drop", type=float, default=0.05,
                         help="success-rate drop that counts as drift (default 0.05)")
    p_drift.add_argument("--mode-shift", type=float, default=0.10,
                         help="failure-mode share shift that counts as drift (default 0.10)")
    p_drift.add_argument("--fail-on-drift", action="store_true",
                         help="exit 1 when drift is detected (for CI gates)")
    p_drift.set_defaults(func=_cmd_drift)

    p_report = sub.add_parser("report", help="write a Markdown report for one run file")
    p_report.add_argument("runs", help="path to runs JSONL")
    p_report.add_argument("--out", required=True, help="Markdown output path")
    p_report.add_argument("--strict", action="store_true", help="fail on the first bad line")
    p_report.set_defaults(func=_cmd_report)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
