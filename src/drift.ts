/**
 * Compare a new run set against a baseline and flag drift.
 *
 * Drift is flagged when either:
 *   - task success rate drops by more than successDropThreshold
 *     (absolute, default 0.05 = 5 percentage points), or
 *   - any failure mode's share of runs shifts by more than
 *     modeShiftThreshold (absolute, default 0.10).
 *
 * Cost-per-success, p95 latency, and tool-accuracy changes are reported
 * as warnings. They inform the verdict text but do not flip it alone.
 */
import {
  failureShares,
  scoreRuns,
  scorecardToDict,
  type Scorecard,
} from "./metrics.ts";
import type { Run } from "./traces.ts";

export interface DriftReport {
  baseline: Scorecard;
  new: Scorecard;
  drifted: boolean;
  reasons: string[];
  warnings: string[];
  successDropThreshold: number;
  modeShiftThreshold: number;
}

export function verdict(report: DriftReport): string {
  return report.drifted ? "DRIFT" : "NO DRIFT";
}

export function driftToDict(report: DriftReport): Record<string, unknown> {
  return {
    verdict: verdict(report),
    drifted: report.drifted,
    reasons: [...report.reasons],
    warnings: [...report.warnings],
    baseline: scorecardToDict(report.baseline),
    new: scorecardToDict(report.new),
    thresholds: {
      success_drop: report.successDropThreshold,
      mode_shift: report.modeShiftThreshold,
    },
  };
}

function pct1(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function pctSigned1(value: number): string {
  const sign = value >= 0 ? "+" : "-";
  return `${sign}${(Math.abs(value) * 100).toFixed(1)}%`;
}

/** Score both sets and decide whether the new set drifted. */
export function compareDrift(
  baselineRuns: Run[],
  newRuns: Run[],
  successDropThreshold = 0.05,
  modeShiftThreshold = 0.1,
): DriftReport {
  const base = scoreRuns(baselineRuns);
  const next = scoreRuns(newRuns);
  const reasons: string[] = [];
  const warnings: string[] = [];

  const drop = base.taskSuccessRate - next.taskSuccessRate;
  if (drop > successDropThreshold) {
    reasons.push(
      `success rate dropped ${pct1(drop)} ` +
        `(${pct1(base.taskSuccessRate)} -> ${pct1(next.taskSuccessRate)}), ` +
        `over the ${(successDropThreshold * 100).toFixed(0)}% threshold`,
    );
  }

  const baseShares = failureShares(base);
  const newShares = failureShares(next);
  for (const mode of Object.keys(baseShares).sort()) {
    const key = mode as keyof typeof baseShares;
    const shift = newShares[key] - baseShares[key];
    if (Math.abs(shift) > modeShiftThreshold) {
      const direction = shift > 0 ? "rose" : "fell";
      reasons.push(
        `failure mode '${mode}' share ${direction} ${pct1(Math.abs(shift))} ` +
          `(${pct1(baseShares[key])} -> ${pct1(newShares[key])})`,
      );
    }
  }

  if (base.costPerSuccessUsd && next.costPerSuccessUsd) {
    const change =
      (next.costPerSuccessUsd - base.costPerSuccessUsd) /
      base.costPerSuccessUsd;
    if (Math.abs(change) > 0.2) {
      warnings.push(
        `cost per successful task changed ${pctSigned1(change)} ` +
          `($${base.costPerSuccessUsd.toFixed(4)} -> $${next.costPerSuccessUsd.toFixed(4)})`,
      );
    }
  }
  if (base.latencyP95Ms > 0) {
    const change = (next.latencyP95Ms - base.latencyP95Ms) / base.latencyP95Ms;
    if (Math.abs(change) > 0.25) {
      warnings.push(
        `p95 latency changed ${pctSigned1(change)} ` +
          `(${base.latencyP95Ms.toFixed(0)} ms -> ${next.latencyP95Ms.toFixed(0)} ms)`,
      );
    }
  }
  if (base.toolCallAccuracy !== null && next.toolCallAccuracy !== null) {
    const dropAcc = base.toolCallAccuracy - next.toolCallAccuracy;
    if (dropAcc > 0.05) {
      warnings.push(
        `tool-call accuracy dropped ${pct1(dropAcc)} ` +
          `(${pct1(base.toolCallAccuracy)} -> ${pct1(next.toolCallAccuracy)})`,
      );
    }
  }

  return {
    baseline: base,
    new: next,
    drifted: reasons.length > 0,
    reasons,
    warnings,
    successDropThreshold,
    modeShiftThreshold,
  };
}
