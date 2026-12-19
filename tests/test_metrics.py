"""Metrics math and failure classification."""

from agentbench.metrics import classify_failure, percentile, score_runs
from conftest import make_run, make_step


def test_percentile_nearest_rank():
    values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    assert percentile(values, 50) == 50
    assert percentile(values, 95) == 100
    assert percentile(values, 10) == 10
    assert percentile([], 95) == 0.0


def test_success_rate_and_cost_per_success():
    runs = [
        make_run("t1", cost=0.02),
        make_run("t2", cost=0.02),
        make_run("t3", actual="wrong", cost=0.02),
        make_run("t4", cost=0.02),
    ]
    card = score_runs(runs)
    assert card.runs == 4
    assert card.successes == 3
    assert card.task_success_rate == 0.75
    assert card.total_cost_usd == 0.08
    assert abs(card.cost_per_success_usd - 0.08 / 3) < 1e-9


def test_cost_per_success_none_when_no_success():
    card = score_runs([make_run(actual="wrong")])
    assert card.cost_per_success_usd is None
    assert card.task_success_rate == 0.0


def test_tool_call_accuracy_counts_tool_and_args():
    good = make_step()
    wrong_tool = make_step(tool="other")
    bad_args = make_step(args={"q": "y"})
    unjudged = make_step(expected_tool=None, expected_args=None)
    run = make_run(steps=[good, wrong_tool, bad_args, unjudged])
    card = score_runs([run])
    assert card.judged_steps == 3
    assert card.correct_steps == 1
    assert abs(card.tool_call_accuracy - 1 / 3) < 1e-9


def test_tool_call_accuracy_none_without_expectations():
    run = make_run(steps=[make_step(expected_tool=None, expected_args=None)])
    assert score_runs([run]).tool_call_accuracy is None


def test_step_efficiency_capped_at_one():
    efficient = make_run("t1", steps=[make_step(), make_step()], optimal=2)
    wasteful = make_run("t2", steps=[make_step()] * 4, optimal=2)
    card = score_runs([efficient, wasteful])
    assert card.step_efficiency == (1.0 + 0.5) / 2
    assert card.mean_steps == 3.0


def test_latency_percentiles_from_runs():
    runs = [make_run(f"t{i}", latency=float(i * 100)) for i in range(1, 11)]
    card = score_runs(runs)
    assert card.latency_p50_ms == 500
    assert card.latency_p95_ms == 1000


def test_failure_classification_priority():
    assert classify_failure(make_run()) is None
    assert classify_failure(make_run(actual="wrong", status="timeout")) == "timeout"
    loop_steps = [make_step()] * 3
    assert classify_failure(make_run(steps=loop_steps, actual="wrong")) == "loop"
    assert classify_failure(make_run(steps=[make_step(tool="x")], actual="wrong")) == "wrong_tool"
    assert classify_failure(make_run(steps=[make_step(args={"q": "y"})], actual="wrong")) == "bad_args"
    assert classify_failure(make_run(actual="wrong")) == "wrong_answer"


def test_failure_mode_counts():
    runs = [
        make_run("t1"),
        make_run("t2", actual="wrong"),
        make_run("t3", actual="wrong"),
        make_run("t4", steps=[make_step(tool="x")], actual="wrong"),
    ]
    card = score_runs(runs)
    assert card.failure_modes == {"wrong_answer": 2, "wrong_tool": 1}
    shares = card.failure_shares()
    assert shares["wrong_answer"] == 0.5
    assert shares["timeout"] == 0.0


def test_empty_run_list_scores_zeros():
    card = score_runs([])
    assert card.runs == 0
    assert card.task_success_rate == 0.0
    assert card.tool_call_accuracy is None
    assert card.cost_per_success_usd is None
