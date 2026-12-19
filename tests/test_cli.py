"""CLI end-to-end: score, drift, report, exit codes."""

import json

import pytest

from agentbench.cli import main

VALID = {
    "task_id": "t1",
    "steps": [{"tool": "search", "args": {"q": "x"}, "expected_tool": "search", "expected_args": {"q": "x"}}],
    "expected_outcome": "done",
    "actual_outcome": "done",
    "latency_ms": 1000,
    "tokens": 500,
    "cost_usd": 0.01,
}


def write(tmp_path, name, runs):
    path = tmp_path / name
    path.write_text("\n".join(json.dumps(r) for r in runs) + "\n", encoding="utf-8")
    return str(path)


def test_score_command(tmp_path, capsys):
    path = write(tmp_path, "runs.jsonl", [VALID, dict(VALID, task_id="t2", actual_outcome="wrong")])
    assert main(["score", path]) == 0
    out = capsys.readouterr().out
    assert "task success rate     50.0%" in out


def test_score_json(tmp_path, capsys):
    path = write(tmp_path, "runs.jsonl", [VALID])
    assert main(["score", path, "--json"]) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["task_success_rate"] == 1.0
    assert data["runs"] == 1


def test_drift_command_and_fail_flag(tmp_path, capsys):
    base = write(tmp_path, "base.jsonl", [dict(VALID, task_id=f"b{i}") for i in range(10)])
    new = write(tmp_path, "new.jsonl", [dict(VALID, task_id=f"n{i}", actual_outcome="wrong") for i in range(10)])
    assert main(["drift", base, new]) == 0
    assert "DRIFT" in capsys.readouterr().out
    assert main(["drift", base, new, "--fail-on-drift"]) == 1


def test_report_command_writes_markdown(tmp_path):
    path = write(tmp_path, "runs.jsonl", [VALID])
    out = tmp_path / "report.md"
    assert main(["report", path, "--out", str(out)]) == 0
    text = out.read_text(encoding="utf-8")
    assert "| Task success rate | 100.0% |" in text
    assert "## Failure modes" in text


def test_missing_file_exits_2(tmp_path):
    with pytest.raises(SystemExit) as exc:
        main(["score", str(tmp_path / "nope.jsonl")])
    assert exc.value.code == 2


def test_all_bad_lines_exits_2(tmp_path):
    path = tmp_path / "bad.jsonl"
    path.write_text("{nope\n{still nope\n", encoding="utf-8")
    with pytest.raises(SystemExit) as exc:
        main(["score", str(path)])
    assert exc.value.code == 2
