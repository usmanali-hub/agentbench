/**
 * Command line interface.
 *
 * Usage:
 *   npm run agentbench -- score runs.jsonl [--json] [--strict]
 *   npm run agentbench -- drift baseline.jsonl new.jsonl [--json] [--fail-on-drift]
 *   npm run agentbench -- report runs.jsonl --out report.md
 *   npm run agentbench -- drift baseline.jsonl new.jsonl --out report.md
 */
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { compareDrift, driftToDict } from "./drift.ts";
import { scoreRuns, scorecardToDict } from "./metrics.ts";
import {
  driftMarkdown,
  driftText,
  scorecardMarkdown,
  scorecardText,
} from "./report.ts";
import { TraceError, loadRuns, type Run } from "./traces.ts";

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

const defaultIo: CliIo = {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
};

const USAGE = `agentbench: score agent runs, catch drift before users do.

Usage:
  agentbench score <runs.jsonl> [--json] [--out report.md] [--strict]
  agentbench drift <baseline.jsonl> <new.jsonl> [--json] [--out report.md]
                   [--strict] [--success-drop 0.05] [--mode-shift 0.10]
                   [--fail-on-drift]
  agentbench report <runs.jsonl> --out report.md [--strict]`;

interface Options {
  positional: string[];
  json: boolean;
  strict: boolean;
  failOnDrift: boolean;
  out: string | null;
  successDrop: number;
  modeShift: number;
}

function parseOptions(args: string[]): Options | null {
  const opts: Options = {
    positional: [],
    json: false,
    strict: false,
    failOnDrift: false,
    out: null,
    successDrop: 0.05,
    modeShift: 0.1,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") opts.json = true;
    else if (arg === "--strict") opts.strict = true;
    else if (arg === "--fail-on-drift") opts.failOnDrift = true;
    else if (arg === "--out" && args[i + 1]) opts.out = args[++i]!;
    else if (arg === "--success-drop" && args[i + 1]) {
      opts.successDrop = Number(args[++i]);
    } else if (arg === "--mode-shift" && args[i + 1]) {
      opts.modeShift = Number(args[++i]);
    } else if (arg.startsWith("--")) return null;
    else opts.positional.push(arg);
  }
  if (
    !Number.isFinite(opts.successDrop) ||
    !Number.isFinite(opts.modeShift)
  ) {
    return null;
  }
  return opts;
}

function loadOrNull(
  path: string,
  strict: boolean,
  io: CliIo,
): Run[] | null {
  let loaded: { runs: Run[]; errors: string[] };
  try {
    loaded = loadRuns(path, strict);
  } catch (exc) {
    if ((exc as NodeJS.ErrnoException).code === "ENOENT") {
      io.err(`error: file not found: ${path}`);
    } else if (exc instanceof TraceError) {
      io.err(`error: ${exc.message}`);
    } else {
      throw exc;
    }
    return null;
  }
  for (const err of loaded.errors) io.err(`warning: skipped ${err}`);
  if (loaded.runs.length === 0) {
    io.err(`error: no valid runs in ${path}`);
    return null;
  }
  return loaded.runs;
}

function cmdScore(opts: Options, io: CliIo): number {
  const runs = loadOrNull(opts.positional[0]!, opts.strict, io);
  if (runs === null) return 2;
  const card = scoreRuns(runs);
  if (opts.out) {
    writeFileSync(opts.out, scorecardMarkdown(card), "utf-8");
    io.out(`wrote ${opts.out}`);
  }
  io.out(
    opts.json
      ? JSON.stringify(scorecardToDict(card), null, 2)
      : scorecardText(card),
  );
  return 0;
}

function cmdDrift(opts: Options, io: CliIo): number {
  const baseline = loadOrNull(opts.positional[0]!, opts.strict, io);
  if (baseline === null) return 2;
  const next = loadOrNull(opts.positional[1]!, opts.strict, io);
  if (next === null) return 2;
  const report = compareDrift(
    baseline,
    next,
    opts.successDrop,
    opts.modeShift,
  );
  if (opts.out) {
    writeFileSync(opts.out, driftMarkdown(report), "utf-8");
    io.out(`wrote ${opts.out}`);
  }
  io.out(
    opts.json
      ? JSON.stringify(driftToDict(report), null, 2)
      : driftText(report),
  );
  return opts.failOnDrift && report.drifted ? 1 : 0;
}

function cmdReport(opts: Options, io: CliIo): number {
  if (!opts.out) {
    io.err("error: report needs --out <path>");
    return 2;
  }
  const runs = loadOrNull(opts.positional[0]!, opts.strict, io);
  if (runs === null) return 2;
  const card = scoreRuns(runs);
  writeFileSync(opts.out, scorecardMarkdown(card), "utf-8");
  io.out(`wrote ${opts.out}`);
  io.out(scorecardText(card));
  return 0;
}

/** Returns the exit code: 0 ok, 1 drift gate tripped, 2 usage/input error. */
export function main(argv: string[], io: CliIo = defaultIo): number {
  const [command, ...rest] = argv;
  if (command === "--help" || command === "-h" || command === undefined) {
    io.out(USAGE);
    return command === undefined ? 2 : 0;
  }
  const opts = parseOptions(rest);
  const needed =
    command === "score" || command === "report"
      ? 1
      : command === "drift"
        ? 2
        : -1;
  if (opts === null || needed === -1 || opts.positional.length !== needed) {
    io.err(USAGE);
    return 2;
  }
  if (command === "score") return cmdScore(opts, io);
  if (command === "drift") return cmdDrift(opts, io);
  return cmdReport(opts, io);
}

const invokedAsScript =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedAsScript) {
  process.exitCode = main(process.argv.slice(2));
}
