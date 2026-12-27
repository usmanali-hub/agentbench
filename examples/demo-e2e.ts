/**
 * Reproducible ShopperOS end-to-end demo (scripted-mock planner, fixture catalog).
 *   npm run demo:e2e
 * Steps: natural-language request -> search -> compare -> add -> verified cart
 * -> deliberate unavailable-product failure -> recovery -> trace -> AgentBench score.
 * Playwright browser verification of the storefront fixture is separate:
 *   npm run test:browser   (CI runs it; local needs `npx playwright install chromium`)
 * Writes traces to demo-trace.jsonl (override with --out <path>).
 */
import { writeFileSync } from "node:fs";
import { chat, failureDemo } from "../src/web/planner.ts";
import { traceToJsonl } from "../src/shopper/trace.ts";
import { parseRun } from "../src/traces.ts";
import { scoreRuns } from "../src/metrics.ts";

const outIdx = process.argv.indexOf("--out");
const out = outIdx >= 0 ? process.argv[outIdx + 1]! : "demo-trace.jsonl";
const session = `demo-${Date.now()}`;

const r1 = await chat({
  message: "running shoes size 10 under $100, compare them and add the best one",
  sessionId: session,
});
console.log("1. Agent:", r1.text);
console.log("   Mode:", r1.modelLabel);
console.log("   Products:", r1.products.map((p) => `${p.id} $${p.priceUsd}`).join(", "));
console.log("   Comparison cheapest/highest-rated:",
  r1.comparison?.cheapestId, "/", r1.comparison?.highestRatedId);
console.log("   Verified cart:", JSON.stringify(r1.cart));
if (!r1.verifiedAdd) { console.error("FAIL: add was not verified"); process.exit(1); }

const r2 = await failureDemo(session);
console.log("2. Failure + recovery:", r2.text);
console.log("   Failure:", JSON.stringify(r2.failure));
console.log("   Verified cart:", JSON.stringify(r2.cart));
if (!r2.failure?.recovered || !r2.verifiedAdd) {
  console.error("FAIL: recovery was not verified"); process.exit(1);
}

const jsonl = traceToJsonl(r1.trace) + traceToJsonl(r2.trace);
writeFileSync(out, jsonl);
const runs = jsonl.trim().split("\n").map((l, i) => parseRun(JSON.parse(l), i + 1));
const card = scoreRuns(runs);
console.log(`3. Trace written: ${out} (${runs.length} runs)`);
console.log("4. AgentBench score of demo traces:", JSON.stringify({
  runs: card.runs, successes: card.successes,
  successRate: card.successes / card.runs, toolAccuracy: card.toolCallAccuracy,
}, null, 2));
console.log("Demo OK. Score it yourself: npm run agentbench -- score " + out);
