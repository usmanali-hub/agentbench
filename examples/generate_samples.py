"""Generate deterministic synthetic sample traces.

Writes baseline.jsonl (a healthy agent) and drifted.jsonl (the same
agent after a regression: more wrong tools and loops, higher latency).
The data is synthetic. It exists so the CLI and tests have realistic
input with known ground truth.

Usage:
    python examples/generate_samples.py [--out-dir examples] [--runs 40]
"""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

TASKS = [
    ("book a flight to Denver", [("search_flights", {"to": "DEN"}), ("pick_flight", {"index": 0}), ("book", {"seat": "aisle"})], "booked:DEN"),
    ("summarize the Q3 report", [("fetch_doc", {"id": "q3"}), ("summarize", {"style": "short"})], "summary:q3"),
    ("pay invoice 1042", [("fetch_invoice", {"id": 1042}), ("verify_total", {"id": 1042}), ("pay", {"id": 1042})], "paid:1042"),
    ("email the team the agenda", [("draft", {"topic": "agenda"}), ("send_email", {"to": "team"})], "sent:agenda"),
    ("find the cheapest hotel in Austin", [("search_hotels", {"city": "AUS"}), ("compare", {"by": "price"}), ("pick_hotel", {"index": 0})], "hotel:AUS"),
    ("update the CRM contact", [("find_contact", {"name": "Reyes"}), ("update", {"field": "phone"})], "updated:Reyes"),
    ("schedule a dentist visit", [("check_calendar", {"week": "next"}), ("book_slot", {"day": "Tue"})], "booked:dentist"),
    ("translate the welcome note", [("fetch_text", {"id": "welcome"}), ("translate", {"to": "es"})], "translated:welcome"),
]

WRONG_TOOLS = ["web_search", "calculator", "open_browser", "read_file"]

BASELINE_PROFILE = {
    "success": 0.90, "wrong_tool": 0.02, "bad_args": 0.04,
    "wrong_answer": 0.03, "timeout": 0.01, "loop": 0.00,
}
DRIFTED_PROFILE = {
    "success": 0.60, "wrong_tool": 0.15, "bad_args": 0.07,
    "wrong_answer": 0.05, "timeout": 0.03, "loop": 0.10,
}


def _pick_failure(rng: random.Random, profile: dict) -> str:
    roll = rng.random()
    acc = 0.0
    for mode in ("success", "wrong_tool", "bad_args", "wrong_answer", "timeout", "loop"):
        acc += profile[mode]
        if roll < acc:
            return mode
    return "success"


def make_run(rng: random.Random, idx: int, profile: dict, latency_scale: float) -> dict:
    task, plan, expected = TASKS[idx % len(TASKS)]
    mode = _pick_failure(rng, profile)
    steps = [
        {"tool": tool, "args": dict(args), "expected_tool": tool, "expected_args": dict(args)}
        for tool, args in plan
    ]
    actual = expected
    status = "ok"

    if mode == "wrong_tool" and steps:
        i = rng.randrange(len(steps))
        steps[i] = dict(steps[i], tool=rng.choice(WRONG_TOOLS))
        actual = "wrong:" + expected
    elif mode == "bad_args" and steps:
        i = rng.randrange(len(steps))
        bad = dict(steps[i]["args"])
        key = next(iter(bad), "q")
        bad[key] = "WRONG"
        steps[i] = dict(steps[i], args=bad)
        actual = "wrong:" + expected
    elif mode == "loop" and steps:
        repeat = {"tool": steps[0]["tool"], "args": dict(steps[0]["args"])}
        steps = steps[:1] + [dict(repeat) for _ in range(3)] + steps[1:]
        actual = "loop:" + expected
    elif mode == "timeout":
        status = "timeout"
        actual = "timeout"
    elif mode == "wrong_answer":
        actual = "wrong:" + expected

    # Occasionally the agent takes a harmless extra step (unjudged).
    if rng.random() < 0.20:
        steps.append({"tool": "log_note", "args": {"text": "done"}})

    latency = int((700 * len(steps) + rng.randint(0, 900)) * latency_scale)
    if status == "timeout":
        latency = int(30000 * latency_scale)
    tokens = 350 * len(steps) + rng.randint(0, 600)
    cost = round(tokens * 0.000012, 4)

    return {
        "task_id": f"t{idx + 1:03d}",
        "task": task,
        "optimal_steps": len(plan),
        "steps": steps,
        "expected_outcome": expected,
        "actual_outcome": actual,
        "latency_ms": latency,
        "tokens": tokens,
        "cost_usd": cost,
        "status": status,
    }


def write_set(path: Path, runs: int, seed: int, profile: dict, latency_scale: float) -> None:
    rng = random.Random(seed)
    lines = [json.dumps(make_run(rng, i, profile, latency_scale)) for i in range(runs)]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {path} ({runs} runs, seed {seed})")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", default=str(Path(__file__).parent))
    parser.add_argument("--runs", type=int, default=40)
    args = parser.parse_args()
    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    write_set(out / "baseline.jsonl", args.runs, seed=42, profile=BASELINE_PROFILE, latency_scale=1.0)
    write_set(out / "drifted.jsonl", args.runs, seed=43, profile=DRIFTED_PROFILE, latency_scale=1.35)


if __name__ == "__main__":
    main()
