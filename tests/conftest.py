"""Shared builders for tests."""

from agentbench.traces import Run, Step


_DEFAULT = object()


def make_step(tool="search", args=None, expected_tool="search", expected_args=_DEFAULT):
    args = {"q": "x"} if args is None else args
    if expected_args is _DEFAULT:
        expected_args = {"q": "x"}
    return Step(tool=tool, args=args, expected_tool=expected_tool, expected_args=expected_args)


def make_run(
    task_id="t1",
    steps=None,
    expected="done",
    actual="done",
    latency=1000.0,
    tokens=500,
    cost=0.01,
    optimal=None,
    status="ok",
):
    return Run(
        task_id=task_id,
        steps=[make_step()] if steps is None else steps,
        expected_outcome=expected,
        actual_outcome=actual,
        latency_ms=latency,
        tokens=tokens,
        cost_usd=cost,
        optimal_steps=optimal,
        status=status,
    )
