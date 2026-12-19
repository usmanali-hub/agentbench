"""Trace loading and malformed input handling."""

import json

import pytest

from agentbench.traces import TraceError, load_runs, parse_run

VALID = {
    "task_id": "t1",
    "steps": [{"tool": "search", "args": {"q": "x"}, "expected_tool": "search", "expected_args": {"q": "x"}}],
    "expected_outcome": "done",
    "actual_outcome": "done",
    "latency_ms": 1200,
    "tokens": 800,
    "cost_usd": 0.01,
}


def write_jsonl(tmp_path, lines):
    path = tmp_path / "runs.jsonl"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def test_parse_valid_run():
    run = parse_run(dict(VALID), line_no=1)
    assert run.task_id == "t1"
    assert run.succeeded is True
    assert run.steps[0].tool_correct is True
    assert run.steps[0].args_correct is True


def test_missing_field_raises():
    bad = dict(VALID)
    del bad["cost_usd"]
    with pytest.raises(TraceError, match="cost_usd"):
        parse_run(bad, line_no=3)


def test_negative_cost_raises():
    with pytest.raises(TraceError):
        parse_run(dict(VALID, cost_usd=-1), line_no=1)


def test_step_without_tool_raises():
    bad = dict(VALID, steps=[{"args": {}}])
    with pytest.raises(TraceError, match="tool"):
        parse_run(bad, line_no=1)


def test_load_skips_bad_lines_and_reports_them(tmp_path):
    path = write_jsonl(tmp_path, [
        json.dumps(VALID),
        "{not json",
        json.dumps(dict(VALID, task_id="t2")),
        json.dumps({"task_id": "broken"}),
        "",
    ])
    runs, errors = load_runs(path)
    assert [r.task_id for r in runs] == ["t1", "t2"]
    assert len(errors) == 2
    assert "line 2" in errors[0]
    assert "line 4" in errors[1]


def test_load_strict_raises_on_first_bad_line(tmp_path):
    path = write_jsonl(tmp_path, [json.dumps(VALID), "{oops"])
    with pytest.raises(TraceError, match="line 2"):
        load_runs(path, strict=True)


def test_load_missing_file_raises(tmp_path):
    with pytest.raises(FileNotFoundError):
        load_runs(tmp_path / "nope.jsonl")


def test_timeout_status_fails_run():
    run = parse_run(dict(VALID, status="timeout", actual_outcome="done"), line_no=1)
    assert run.succeeded is False
