/** agentbench: score agent runs, catch drift before users do. */
export {
  TraceError,
  argsCorrect,
  jsonEqual,
  loadRuns,
  optimal,
  parseRun,
  stepsUsed,
  succeeded,
  toolCorrect,
  type JsonObject,
  type Run,
  type Step,
} from "./traces.ts";
export {
  FAILURE_MODES,
  LOOP_REPEAT_THRESHOLD,
  classifyFailure,
  failureShares,
  percentile,
  scoreRuns,
  scorecardToDict,
  type FailureMode,
  type Scorecard,
} from "./metrics.ts";
export {
  compareDrift,
  driftToDict,
  verdict,
  type DriftReport,
} from "./drift.ts";
export {
  driftMarkdown,
  driftText,
  scorecardMarkdown,
  scorecardText,
} from "./report.ts";

export const VERSION = "0.2.0";
