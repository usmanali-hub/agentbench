/**
 * ShopperOS Phase 2 demo.
 * Mock (default, no key):  npm run shopper-demo
 * Real model: SHOPPER_PROVIDER=anthropic ANTHROPIC_API_KEY=... npm run shopper-demo -- --real "running shoes size 10 under $100"
 * Writes trace JSONL to stdout last line; score it: npm run agentbench -- score trace.jsonl
 */
import { MockLanguageModelV4 } from "ai/test";
import { runShopperAgent } from "../src/shopper/agent.ts";
import { modelFromEnv } from "../src/shopper/provider.ts";
import { traceToJsonl } from "../src/shopper/trace.ts";

const real = process.argv.includes("--real");
const request = process.argv.filter((a) => !a.startsWith("--")).slice(2).join(" ")
  || "running shoes size 10 under $100, add the best one";

let model, provider = "mock", modelId = "mock-scripted";
if (real) {
  ({ model, provider, modelId } = modelFromEnv());
} else {
  const usage = {
    inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 0, text: 0, reasoning: 0 },
  };
  const steps = [
    { tool: "search_products", input: { query: "running shoes", size: "10", maxPriceUsd: 100 } },
    { tool: "add_to_cart", input: { productId: "shoe-run-1", quantity: 1, size: "10" } },
    { text: "Added Velocity Runner size 10, $89.99, rating 4.6. Verified in your cart." },
  ];
  let i = 0;
  model = new MockLanguageModelV4({
    doGenerate: async () => {
      const s = steps[Math.min(i++, steps.length - 1)]!;
      return {
        content: "tool" in s
          ? [{ type: "tool-call" as const, toolCallId: `c${i}`, toolName: s.tool!, input: JSON.stringify(s.input) }]
          : [{ type: "text" as const, text: s.text! }],
        finishReason: { unified: "tool" in s ? "tool-calls" as const : "stop" as const, raw: undefined },
        usage, warnings: [],
      };
    },
  });
}
const r = await runShopperAgent({
  model, modelProvider: provider, modelId, request,
  expectedOutcome: "cart:shoe-run-1x1",
});
console.log(r.text);
console.log("cart:", JSON.stringify(r.cart));
console.log("trace:", traceToJsonl(r.trace).trim());
