"""Drift verdicts: drift and no-drift cases."""

from agentbench.drift import compare_drift
from conftest import make_run, make_step


def healthy(n=20):
    return [make_run(f"t{i}") for i in range(n)]


def test_no_drift_when_sets_match():
    report = compare_drift(healthy(), healthy())
    assert report.drifted is False
    assert report.verdict == "NO DRIFT"
    assert report.reasons == []


def test_drift_on_success_rate_drop():
    new = healthy(12) + [make_run(f"f{i}", actual="wrong") for i in range(8)]
    report = compare_drift(healthy(20), new)
    assert report.drifted is True
    assert any("success rate dropped" in r for r in report.reasons)


def test_small_drop_within_threshold_is_not_drift():
    # 1 failure in 40 runs: 2.5pt success drop, 2.5pt mode shift. Both
    # sit under their thresholds, so no drift.
    new = healthy(39) + [make_run("f0", actual="wrong")]
    report = compare_drift(healthy(40), new)
    assert report.drifted is False


def test_drift_on_failure_mode_shift_without_big_success_drop():
    # Same success count, but failures change character: all become loops.
    baseline = healthy(18) + [make_run("a", actual="wrong"), make_run("b", actual="wrong")]
    loop_steps = [make_step()] * 3
    new = healthy(18) + [
        make_run("a", steps=loop_steps, actual="wrong"),
        make_run("b", steps=loop_steps, actual="wrong"),
        make_run("c", steps=loop_steps, actual="wrong"),
    ]
    # new has 21 runs, 18 successes (85.7% vs 90%): drop 4.3pts, under 5pt
    # threshold; loop share 0% -> 14.3%, over the 10pt mode threshold.
    report = compare_drift(baseline, new)
    assert report.drifted is True
    assert any("'loop'" in r for r in report.reasons)
    assert not any("success rate dropped" in r for r in report.reasons)


def test_cost_jump_is_warning_not_drift():
    baseline = healthy(10)
    new = [make_run(f"t{i}", cost=0.05) for i in range(10)]
    report = compare_drift(baseline, new)
    assert report.drifted is False
    assert any("cost per successful task" in w for w in report.warnings)


def test_custom_thresholds():
    new = healthy(16) + [make_run(f"f{i}", actual="wrong") for i in range(4)]
    strict = compare_drift(healthy(20), new, success_drop_threshold=0.10)
    assert strict.drifted is True  # 20pt drop over 10pt threshold
    loose = compare_drift(healthy(20), new, success_drop_threshold=0.25, mode_shift_threshold=0.50)
    assert loose.drifted is False


def test_report_dict_shape():
    report = compare_drift(healthy(5), healthy(5))
    d = report.as_dict()
    assert d["verdict"] == "NO DRIFT"
    assert d["baseline"]["runs"] == 5
    assert d["thresholds"]["success_drop"] == 0.05
