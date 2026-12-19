"""Load and validate agent run traces from JSONL files.

One run per line. Required fields:
    task_id          str   unique id of the task
    steps            list  of step objects (see Step)
    expected_outcome str   what a correct run produces
    actual_outcome   str   what the agent actually produced
    latency_ms       number wall-clock latency of the run
    tokens           int   total tokens used
    cost_usd         number total cost of the run

Optional fields:
    task             str   human-readable task description
    optimal_steps    int   steps a perfect run needs (default: len(steps))
    status           str   "ok" (default) or "timeout"

Each step object:
    tool           str   tool the agent called
    args           dict  arguments the agent passed
    expected_tool  str   tool a correct run calls (optional)
    expected_args  dict  arguments a correct run passes (optional)
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path


class TraceError(ValueError):
    """Raised when a trace line cannot be parsed into a valid Run."""


@dataclass
class Step:
    tool: str
    args: dict = field(default_factory=dict)
    expected_tool: str | None = None
    expected_args: dict | None = None

    @property
    def tool_correct(self) -> bool | None:
        """True/False when an expected tool is known, else None."""
        if self.expected_tool is None:
            return None
        return self.tool == self.expected_tool

    @property
    def args_correct(self) -> bool | None:
        """True/False when expected args are known, else None."""
        if self.expected_args is None:
            return None
        return self.args == self.expected_args


@dataclass
class Run:
    task_id: str
    steps: list[Step]
    expected_outcome: str
    actual_outcome: str
    latency_ms: float
    tokens: int
    cost_usd: float
    task: str = ""
    optimal_steps: int | None = None
    status: str = "ok"

    @property
    def succeeded(self) -> bool:
        return self.status == "ok" and self.actual_outcome == self.expected_outcome

    @property
    def steps_used(self) -> int:
        return len(self.steps)

    @property
    def optimal(self) -> int:
        return self.optimal_steps if self.optimal_steps else max(1, len(self.steps))


def _parse_step(raw: object, line_no: int, idx: int) -> Step:
    if not isinstance(raw, dict):
        raise TraceError(f"line {line_no}: step {idx} is not an object")
    tool = raw.get("tool")
    if not isinstance(tool, str) or not tool:
        raise TraceError(f"line {line_no}: step {idx} has no 'tool' string")
    args = raw.get("args", {})
    if not isinstance(args, dict):
        raise TraceError(f"line {line_no}: step {idx} 'args' is not an object")
    expected_args = raw.get("expected_args")
    if expected_args is not None and not isinstance(expected_args, dict):
        raise TraceError(f"line {line_no}: step {idx} 'expected_args' is not an object")
    return Step(
        tool=tool,
        args=args,
        expected_tool=raw.get("expected_tool"),
        expected_args=expected_args,
    )


def parse_run(raw: object, line_no: int = 0) -> Run:
    """Parse one decoded JSON object into a Run. Raises TraceError."""
    if not isinstance(raw, dict):
        raise TraceError(f"line {line_no}: run is not a JSON object")
    for key in ("task_id", "steps", "expected_outcome", "actual_outcome",
                "latency_ms", "tokens", "cost_usd"):
        if key not in raw:
            raise TraceError(f"line {line_no}: missing required field '{key}'")
    if not isinstance(raw["steps"], list):
        raise TraceError(f"line {line_no}: 'steps' is not a list")
    steps = [_parse_step(s, line_no, i) for i, s in enumerate(raw["steps"])]
    try:
        latency = float(raw["latency_ms"])
        tokens = int(raw["tokens"])
        cost = float(raw["cost_usd"])
    except (TypeError, ValueError) as exc:
        raise TraceError(f"line {line_no}: numeric field is not a number ({exc})") from exc
    if latency < 0 or tokens < 0 or cost < 0:
        raise TraceError(f"line {line_no}: latency/tokens/cost must be >= 0")
    optimal = raw.get("optimal_steps")
    if optimal is not None:
        try:
            optimal = int(optimal)
        except (TypeError, ValueError) as exc:
            raise TraceError(f"line {line_no}: 'optimal_steps' is not an int") from exc
        if optimal < 1:
            raise TraceError(f"line {line_no}: 'optimal_steps' must be >= 1")
    return Run(
        task_id=str(raw["task_id"]),
        steps=steps,
        expected_outcome=str(raw["expected_outcome"]),
        actual_outcome=str(raw["actual_outcome"]),
        latency_ms=latency,
        tokens=tokens,
        cost_usd=cost,
        task=str(raw.get("task", "")),
        optimal_steps=optimal,
        status=str(raw.get("status", "ok")),
    )


def load_runs(path: str | Path, strict: bool = False) -> tuple[list[Run], list[str]]:
    """Load runs from a JSONL file.

    Returns (runs, errors). Blank lines are skipped. In strict mode the
    first bad line raises TraceError; otherwise bad lines are collected
    in errors and valid runs still load.
    """
    runs: list[Run] = []
    errors: list[str] = []
    text = Path(path).read_text(encoding="utf-8")
    for line_no, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            raw = json.loads(line)
        except json.JSONDecodeError as exc:
            msg = f"line {line_no}: invalid JSON ({exc.msg})"
            if strict:
                raise TraceError(msg) from exc
            errors.append(msg)
            continue
        try:
            runs.append(parse_run(raw, line_no))
        except TraceError as exc:
            if strict:
                raise
            errors.append(str(exc))
    return runs, errors
