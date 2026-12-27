import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { ShopperService, InMemoryCartRepository } from "../src/shopper/service.ts";
import { executeTool } from "../src/shopper/tools.ts";
import { runShopperAgent, needsClarification } from "../src/shopper/agent.ts";
import { parseRun } from "../src/traces.ts";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
function mockModel(steps: Array<{ tool?: string; input?: object; text?: string }>) {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const s = steps[Math.min(i++, steps.length - 1)]!;
      return {
        content: s.tool
          ? [{ type: "tool-call" as const, toolCallId: `c${i}`, toolName: s.tool, input: JSON.stringify(s.input ?? {}) }]
          : [{ type: "text" as const, text: s.text ?? "done" }],
        finishReason: { unified: s.tool ? "tool-calls" as const : "stop" as const, raw: undefined },
        usage, warnings: [],
      };
    },
  });
}

describe("shopper service/tools", () => {
  it("search returns catalog facts only, filters price/stock", async () => {
    const svc = new ShopperService();
    const out = await executeTool(svc, "s", "search_products", { query: "running shoes", maxPriceUsd: 100 }) as any;
    expect(out.ok).toBe(true);
    expect(out.data.products.length).toBeGreaterThan(0);
    expect(out.data.products.every((p: any) => p.priceUsd <= 100 && p.stock > 0)).toBe(true);
  });
  it("invalid input rejected structured", async () => {
    const out = await executeTool(new ShopperService(), "s", "add_to_cart", { productId: "bag-1", quantity: 0 }) as any;
    expect(out).toMatchObject({ ok: false, error: { category: "invalid_input" } });
  });
  it("unknown/out-of-stock/missing size fail, no success claim", async () => {
    const svc = new ShopperService();
    expect(await executeTool(svc, "s", "get_product", { productId: "nope" })).toMatchObject({ ok: false, error: { category: "product_not_found" } });
    expect(await executeTool(svc, "s", "add_to_cart", { productId: "shoe-walk-1", size: "9" })).toMatchObject({ ok: false, error: { category: "product_unavailable" } });
    expect(await executeTool(svc, "s", "add_to_cart", { productId: "shoe-run-1" })).toMatchObject({ ok: false, error: { category: "missing_size" } });
  });
  it("add verifies product ID + qty in re-read cart; checkout stops before payment", async () => {
    const svc = new ShopperService();
    const out = await executeTool(svc, "s", "add_to_cart", { productId: "shoe-run-1", quantity: 2, size: "10" }) as any;
    expect(out.data.verified).toBe(true);
    expect(out.data.cart.items[0]).toMatchObject({ productId: "shoe-run-1", quantity: 2 });
    const co = await executeTool(svc, "s", "prepare_checkout", {}) as any;
    expect(co.data.status).toBe("approval_required");
  });
  it("cart verification mismatch is failure, not success", async () => {
    class DroppingRepo extends InMemoryCartRepository {
      override async put() { /* silently drop write */ }
    }
    const svc = new ShopperService(undefined, new DroppingRepo());
    const out = await executeTool(svc, "s", "add_to_cart", { productId: "bag-1" }) as any;
    expect(out).toMatchObject({ ok: false, error: { category: "verification_failed" } });
  });
  it("compare picks cheapest/highest rated from data", async () => {
    const out = await executeTool(new ShopperService(), "s", "compare_products", { productIds: ["shoe-run-1", "shoe-run-3"] }) as any;
    expect(out.data.cheapestId).toBe("shoe-run-3");
    expect(out.data.highestRatedId).toBe("shoe-run-1");
  });
});

describe("shopper agent (mock model)", () => {
  it("clarifying question when shoe size missing, no tools", async () => {
    expect(needsClarification("buy running shoes")).toMatch(/size/);
    const r = await runShopperAgent({ model: mockModel([{ text: "x" }]), request: "buy running shoes" });
    expect(r.trace.status).toBe("needs_clarification");
    expect(r.trace.steps).toHaveLength(0);
  });
  it("end-to-end search -> add -> verified cart + trace v2 scores in agentbench", async () => {
    const model = mockModel([
      { tool: "search_products", input: { query: "running shoes", size: "10" } },
      { tool: "add_to_cart", input: { productId: "shoe-run-1", quantity: 1, size: "10" } },
      { text: "Added Velocity Runner size 10, $89.99. Verified in your cart." },
    ]);
    const r = await runShopperAgent({
      model, request: "running shoes size 10 under $100, add best",
      expectedOutcome: "cart:shoe-run-1x1", modelProvider: "mock", modelId: "mock",
    });
    expect(r.verifiedAdd).toBe(true);
    expect(r.cart.items[0]).toMatchObject({ productId: "shoe-run-1", quantity: 1 });
    expect(r.trace.schema_version).toBe(2);
    expect(r.trace.steps.map((s) => s.tool)).toEqual(["search_products", "add_to_cart"]);
    const run = parseRun(JSON.parse(JSON.stringify(r.trace)));
    expect(run.actualOutcome).toBe("cart:shoe-run-1x1");
  });
  it("hallucinated success claim corrected when add failed", async () => {
    const model = mockModel([
      { tool: "add_to_cart", input: { productId: "shoe-walk-1", size: "9" } },
      { text: "Added Cloud Walker to your cart." },
    ]);
    const r = await runShopperAgent({ model, request: "add shoe-walk-1 size 9" });
    expect(r.verifiedAdd).toBe(false);
    expect(r.text).toMatch(/could not verify/);
    expect(r.trace.failure_category).toBe("hallucinated_success");
  });
  it("repeated identical tool call blocked by loop guard", async () => {
    const model = mockModel([
      { tool: "search_products", input: { query: "bags" } },
      { tool: "search_products", input: { query: "bags" } },
      { tool: "search_products", input: { query: "bags" } },
      { text: "done" },
    ]);
    const r = await runShopperAgent({ model, request: "find bags", maxSteps: 6 });
    expect(r.trace.steps[2]?.failureCategory).toBe("loop_detected");
  });
});
