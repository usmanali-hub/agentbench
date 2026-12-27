/** Render scorecards and drift reports as text or Markdown. */
import { verdict, type DriftReport } from "./drift.ts";
import { FAILURE_MODES, type Scorecard } from "./metrics.ts";

function fmtPct(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

function fmtMoney(value: number | null): string {
  return value === null ? "n/a" : `$${value.toFixed(4)}`;
}

function row(label: string, value: string): string {
  return `${label.padEnd(22)}${value}`;
}

export function scorecardText(
  card: Scorecard,
  title = "agentbench score",
): string {
  const lines = [
    title,
    "-".repeat(title.length),
    row("runs", `${card.runs}`),
    row("successes", `${card.successes}`),
    row("task success rate", fmtPct(card.taskSuccessRate)),
    row(
      "tool-call accuracy",
      `${fmtPct(card.toolCallAccuracy)}  (${card.correctSteps}/${card.judgedSteps} judged steps)`,
    ),
    row(
      "step efficiency",
      `${card.stepEfficiency.toFixed(3)}  (mean steps ${card.meanSteps.toFixed(2)})`,
    ),
    row(
      "latency p50 / p95",
      `${card.latencyP50Ms.toFixed(0)} ms / ${card.latencyP95Ms.toFixed(0)} ms`,
    ),
    row(
      "total cost",
      `$${card.totalCostUsd.toFixed(4)}  (${card.totalTokens} tokens)`,
    ),
    row("cost per success", fmtMoney(card.costPerSuccessUsd)),
    "failure modes:",
  ];
  const counts = FAILURE_MODES.map(
    (mode) => [mode, card.failureModes[mode] ?? 0] as const,
  ).filter(([, count]) => count > 0);
  if (counts.length > 0) {
    for (const [mode, count] of counts) {
      const share = card.runs ? count / card.runs : 0;
      lines.push(`  ${mode.padEnd(14)} ${count}  (${fmtPct(share)} of runs)`);
    }
  } else {
    lines.push("  none");
  }
  return lines.join("\n");
}

export function driftText(report: DriftReport): string {
  const lines = [
    `drift verdict: ${verdict(report)}`,
    "",
    scorecardText(report.baseline, "baseline"),
    "",
    scorecardText(report.new, "new"),
    "",
  ];
  if (report.reasons.length > 0) {
    lines.push("drift reasons:");
    lines.push(...report.reasons.map((r) => `  - ${r}`));
  } else {
    lines.push("drift reasons: none");
  }
  if (report.warnings.length > 0) {
    lines.push("warnings:");
    lines.push(...report.warnings.map((w) => `  - ${w}`));
  }
  return lines.join("\n");
}

export function scorecardMarkdown(
  card: Scorecard,
  title = "agentbench report",
): string {
  const rows: Array<[string, string]> = [
    ["Runs", `${card.runs}`],
    ["Successes", `${card.successes}`],
    ["Task success rate", fmtPct(card.taskSuccessRate)],
    [
      "Tool-call accuracy",
      `${fmtPct(card.toolCallAccuracy)} (${card.correctSteps}/${card.judgedSteps} judged steps)`,
    ],
    [
      "Step efficiency",
      `${card.stepEfficiency.toFixed(3)} (mean steps ${card.meanSteps.toFixed(2)})`,
    ],
    ["Latency p50", `${card.latencyP50Ms.toFixed(0)} ms`],
    ["Latency p95", `${card.latencyP95Ms.toFixed(0)} ms`],
    ["Total cost", `$${card.totalCostUsd.toFixed(4)}`],
    ["Total tokens", `${card.totalTokens}`],
    ["Cost per successful task", fmtMoney(card.costPerSuccessUsd)],
  ];
  const lines = [`# ${title}`, "", "| Metric | Value |", "| --- | --- |"];
  lines.push(...rows.map(([name, value]) => `| ${name} | ${value} |`));
  lines.push(
    "",
    "## Failure modes",
    "",
    "| Mode | Count | Share of runs |",
    "| --- | --- | --- |",
  );
  for (const mode of FAILURE_MODES) {
    const count = card.failureModes[mode] ?? 0;
    const share = card.runs ? count / card.runs : 0;
    lines.push(`| ${mode} | ${count} | ${fmtPct(share)} |`);
  }
  lines.push("");
  return lines.join("\n");
}

export function driftMarkdown(report: DriftReport): string {
  const lines = [
    "# agentbench drift report",
    "",
    `**Verdict: ${verdict(report)}**`,
    "",
  ];
  if (report.reasons.length > 0) {
    lines.push("## Drift reasons");
    lines.push(...report.reasons.map((r) => `- ${r}`));
    lines.push("");
  }
  if (report.warnings.length > 0) {
    lines.push("## Warnings");
    lines.push(...report.warnings.map((w) => `- ${w}`));
    lines.push("");
  }
  lines.push(scorecardMarkdown(report.baseline, "Baseline"));
  lines.push(scorecardMarkdown(report.new, "New"));
  return lines.join("\n");
}
