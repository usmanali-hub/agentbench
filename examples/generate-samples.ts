/**
 * Generate deterministic synthetic sample traces.
 *
 * Writes baseline.jsonl (a healthy agent) and drifted.jsonl (the same
 * agent after a regression: more wrong tools and loops, higher latency).
 * The data is synthetic. It exists so the CLI and tests have realistic
 * input with known ground truth.
 *
 * Note: the bundled baseline/drifted files are a fixed snapshot. This
 * TypeScript generator uses its own seeded PRNG, so regenerated samples
 * will not be byte-identical to the bundled snapshot.
 *
 * Usage:
 *   npm run generate-samples -- [--out-dir examples] [--runs 40]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Args = Record<string, string | number>;
type Step = {
  tool: string;
  args: Args;
  expected_tool?: string;
  expected_args?: Args;
};

const TASKS: Array<[string, Array<[string, Args]>, string]> = [
  ["book a flight to Denver", [["search_flights", { to: "DEN" }], ["pick_flight", { index: 0 }], ["book", { seat: "aisle" }]], "booked:DEN"],
  ["summarize the Q3 report", [["fetch_doc", { id: "q3" }], ["summarize", { style: "short" }]], "summary:q3"],
  ["pay invoice 1042", [["fetch_invoice", { id: 1042 }], ["verify_total", { id: 1042 }], ["pay", { id: 1042 }]], "paid:1042"],
  ["email the team the agenda", [["draft", { topic: "agenda" }], ["send_email", { to: "team" }]], "sent:agenda"],
  ["find the cheapest hotel in Austin", [["search_hotels", { city: "AUS" }], ["compare", { by: "price" }], ["pick_hotel", { index: 0 }]], "hotel:AUS"],
  ["update the CRM contact", [["find_contact", { name: "Reyes" }], ["update", { field: "phone" }]], "updated:Reyes"],
  ["schedule a dentist visit", [["check_calendar", { week: "next" }], ["book_slot", { day: "Tue" }]], "booked:dentist"],
  ["translate the welcome note", [["fetch_text", { id: "welcome" }], ["translate", { to: "es" }]], "translated:welcome"],
];

const WRONG_TOOLS = ["web_search", "calculator", "open_browser", "read_file"];

type Profile = Record<string, number>;
const BASELINE_PROFILE: Profile = {
  success: 0.9, wrong_tool: 0.02, bad_args: 0.04,
  wrong_answer: 0.03, timeout: 0.01, loop: 0.0,
};
const DRIFTED_PROFILE: Profile = {
  success: 0.6, wrong_tool: 0.15, bad_args: 0.07,
  wrong_answer: 0.05, timeout: 0.03, loop: 0.1,
};

/** mulberry32: small deterministic PRNG, same seed same samples. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickFailure(rand: () => number, profile: Profile): string {
  const roll = rand();
  let acc = 0;
  for (const mode of ["success", "wrong_tool", "bad_args", "wrong_answer", "timeout", "loop"]) {
    acc += profile[mode]!;
    if (roll < acc) return mode;
  }
  return "success";
}

function makeRun(rand: () => number, idx: number, profile: Profile, latencyScale: number) {
  const [task, plan, expected] = TASKS[idx % TASKS.length]!;
  const mode = pickFailure(rand, profile);
  let steps: Step[] = plan.map(([tool, args]) => ({
    tool,
    args: { ...args },
    expected_tool: tool,
    expected_args: { ...args },
  }));
  let actual = expected;
  let status = "ok";

  if (mode === "wrong_tool" && steps.length > 0) {
    const i = Math.floor(rand() * steps.length);
    steps[i] = { ...steps[i]!, tool: WRONG_TOOLS[Math.floor(rand() * WRONG_TOOLS.length)]! };
    actual = "wrong:" + expected;
  } else if (mode === "bad_args" && steps.length > 0) {
    const i = Math.floor(rand() * steps.length);
    const bad = { ...steps[i]!.args };
    bad[Object.keys(bad)[0] ?? "q"] = "WRONG";
    steps[i] = { ...steps[i]!, args: bad };
    actual = "wrong:" + expected;
  } else if (mode === "loop" && steps.length > 0) {
    const repeat: Step = { tool: steps[0]!.tool, args: { ...steps[0]!.args } };
    steps = [steps[0]!, { ...repeat }, { ...repeat }, { ...repeat }, ...steps.slice(1)];
    actual = "loop:" + expected;
  } else if (mode === "timeout") {
    status = "timeout";
    actual = "timeout";
  } else if (mode === "wrong_answer") {
    actual = "wrong:" + expected;
  }

  // Occasionally the agent takes a harmless extra step (unjudged).
  if (rand() < 0.2) steps.push({ tool: "log_note", args: { text: "done" } });

  let latency = Math.trunc((700 * steps.length + Math.floor(rand() * 901)) * latencyScale);
  if (status === "timeout") latency = Math.trunc(30000 * latencyScale);
  const tokens = 350 * steps.length + Math.floor(rand() * 601);
  const cost = Math.round(tokens * 0.000012 * 10000) / 10000;

  return {
    task_id: `t${String(idx + 1).padStart(3, "0")}`,
    task,
    optimal_steps: plan.length,
    steps,
    expected_outcome: expected,
    actual_outcome: actual,
    latency_ms: latency,
    tokens,
    cost_usd: cost,
    status,
  };
}

function writeSet(path: string, runs: number, seed: number, profile: Profile, latencyScale: number): void {
  const rand = rng(seed);
  const lines = Array.from({ length: runs }, (_, i) =>
    JSON.stringify(makeRun(rand, i, profile, latencyScale)),
  );
  writeFileSync(path, lines.join("\n") + "\n", "utf-8");
  console.log(`wrote ${path} (${runs} runs, seed ${seed})`);
}

function main(argv: string[]): void {
  let outDir = dirname(fileURLToPath(import.meta.url));
  let runs = 40;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out-dir" && argv[i + 1]) outDir = argv[++i]!;
    else if (argv[i] === "--runs" && argv[i + 1]) runs = Number(argv[++i]);
  }
  mkdirSync(outDir, { recursive: true });
  writeSet(join(outDir, "baseline.jsonl"), runs, 42, BASELINE_PROFILE, 1.0);
  writeSet(join(outDir, "drifted.jsonl"), runs, 43, DRIFTED_PROFILE, 1.35);
}

main(process.argv.slice(2));
