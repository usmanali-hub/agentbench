import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import {
  classifyFailure, withRetry, backoffDelayMs, LoopGuard,
} from "../src/shopper/reliability.ts";
import { ShopperService, InMemoryCartRepository } from "../src/shopper/service.ts";
import { executeTool, executeToolReliable } from "../src/shopper/tools.ts";
import { runShopperAgent } from "../src/shopper/agent.ts";
import { classifyBrowserError, BrowserShopper } from "../browser/shopper-browser.ts";

const noSleep = { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, sleep: async () => {} };
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

describe("failure classification + backoff", () => {
  it("transient retryable, permanent not", () => {
    expect(classifyFailure("cart_timeout").retryable).toBe(true);
    expect(classifyFailure("session_expired").retryable).toBe(true);
    expect(classifyFailure("product_unavailable").retryable).toBe(false);
    expect(classifyFailure("invalid_input").retryable).toBe(false);
    expect(classifyFailure("nonsense").retryable).toBe(false);
  });
  it("exponential backoff capped", () => {
    expect(backoffDelayMs(0)).toBe(50);
    expect(backoffDelayMs(1)).toBe(100);
    expect(backoffDelayMs(10)).toBe(1000);
  });
  it("recovery exhaustion: bounded attempts, then classified failure", async () => {
    let calls = 0;
    const r = await withRetry(async () => {
      calls++;
      return { ok: false, error: { category: "cart_timeout", message: "t", retryable: true } };
    }, { policy: noSleep });
    expect(calls).toBe(3);
    expect(r.result.ok).toBe(false);
    expect(r.attempts).toBe(3);
  });
  it("never blind-retries mutation without state check or idempotency", async () => {
    let calls = 0;
    const r = await withRetry(async () => {
      calls++;
      return { ok: false, error: { category: "verification_failed", message: "v", retryable: true } };
    }, { policy: noSleep, mutating: true });
    expect(calls).toBe(1);
    expect(r.attempts).toBe(1);
  });
  it("state check stops retry when effect already applied", async () => {
    let calls = 0;
    const r = await withRetry(async () => {
      calls++;
      return { ok: false, error: { category: "cart_timeout", message: "t", retryable: true } };
    }, {
      policy: noSleep, mutating: true,
      beforeRetry: async () => ({ ok: true, data: { verified: true } }) as any,
    });
    expect(calls).toBe(1);
    expect(r.recovered).toBe(true);
  });
});

describe("idempotency + duplicate cart operations", () => {
  it("same idempotency key replays verified, quantity not doubled", async () => {
    const svc = new ShopperService();
    const input = { productId: "bag-1", quantity: 1, idempotencyKey: "k-1" };
    const a = await executeTool(svc, "s", "add_to_cart", input) as any;
    const b = await executeTool(svc, "s", "add_to_cart", input) as any;
    expect(a.data.cart.items[0].quantity).toBe(1);
    expect(b.data.cart.items[0].quantity).toBe(1);
    expect(b.data.verification).toMatch(/idempotent replay/);
  });
  it("same key different payload rejected", async () => {
    const svc = new ShopperService();
    await executeTool(svc, "s", "add_to_cart", { productId: "bag-1", idempotencyKey: "k-2" });
    const out = await executeTool(svc, "s", "add_to_cart",
      { productId: "bottle-1", idempotencyKey: "k-2" }) as any;
    expect(out).toMatchObject({ ok: false, error: { category: "duplicate_operation" } });
  });
  it("transient cart write failure recovers via retry, added exactly once", async () => {
    class FlakyRepo extends InMemoryCartRepository {
      #fails = 1;
      override async put(sessionId: string, items: any[]) {
        if (this.#fails-- > 0) throw new Error("transient store down");
        return super.put(sessionId, items);
      }
    }
    const svc = new ShopperService(undefined, new FlakyRepo());
    const r = await executeToolReliable(svc, "s", "add_to_cart",
      { productId: "bag-1", quantity: 1 }, { policy: noSleep });
    expect(r.result.ok).toBe(true);
    expect(r.attempts).toBe(2);
    expect(r.recovered).toBe(true);
    expect(r.result.data.cart.items[0].quantity).toBe(1);
  });
  it("invalid product id: permanent, no retry", async () => {
    const r = await executeToolReliable(new ShopperService(), "s", "add_to_cart",
      { productId: "nope-404" }, { policy: noSleep });
    expect(r.attempts).toBe(1);
    expect(r.result.error.category).toBe("product_not_found");
  });
  it("delayed tool response becomes tool_timeout, bounded retry", async () => {
    class SlowRepo extends InMemoryCartRepository {
      override async get(): Promise<any[]> {
        await new Promise((res) => setTimeout(res, 200));
        return [];
      }
    }
    const svc = new ShopperService(undefined, new SlowRepo());
    const r = await executeToolReliable(svc, "s", "get_cart", {},
      { policy: { ...noSleep, maxAttempts: 2 }, timeoutMs: 20 });
    expect(r.result.ok).toBe(false);
    expect(r.result.error.category).toBe("tool_timeout");
    expect(r.attempts).toBe(2);
  });
});

describe("loop guard", () => {
  it("identical mutating call after success blocked, reads bounded", () => {
    const g = new LoopGuard();
    expect(g.check("add_to_cart", { productId: "bag-1" }).allowed).toBe(true);
    g.recordSuccess("add_to_cart", { productId: "bag-1" });
    expect(g.check("add_to_cart", { productId: "bag-1" }))
      .toMatchObject({ allowed: false, category: "duplicate_operation" });
    expect(g.check("add_to_cart", { productId: "bottle-1" }).allowed).toBe(true);
    const g2 = new LoopGuard();
    g2.check("search_products", { query: "bags" });
    g2.check("search_products", { query: "bags" });
    expect(g2.check("search_products", { query: "bags" }).category).toBe("loop_detected");
  });
});

describe("agent reliability (mock model)", () => {
  function scripted(steps: Array<{ tool?: string; input?: object; text?: string }>) {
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
  it("duplicate add in one run blocked, cart quantity stays 1", async () => {
    const r = await runShopperAgent({
      model: scripted([
        { tool: "add_to_cart", input: { productId: "bag-1", quantity: 1 } },
        { tool: "add_to_cart", input: { productId: "bag-1", quantity: 1 } },
        { text: "Added backpack." },
      ]),
      request: "add Metro Backpack",
    });
    expect(r.cart.items[0]?.quantity).toBe(1);
    expect(r.trace.steps[1]?.failureCategory).toBe("duplicate_operation");
  });
  it("model/API failure: safe fallback, no success claim, classified", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => { throw new Error("provider 503"); },
    });
    const r = await runShopperAgent({ model, request: "add Metro Backpack" });
    expect(r.trace.failure_category).toBe("model_error");
    expect(r.text).toMatch(/could not finish/);
    expect(r.text).toMatch(/empty/);
    expect(r.verifiedAdd).toBe(false);
  });
  it("partial completion reported partial after model failure mid-task", async () => {
    let i = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (i++ === 0) return {
          content: [{ type: "tool-call" as const, toolCallId: "c1", toolName: "add_to_cart",
            input: JSON.stringify({ productId: "bag-1", quantity: 1 }) }],
          finishReason: { unified: "tool-calls" as const, raw: undefined }, usage, warnings: [],
        };
        throw new Error("provider died mid-task");
      },
    });
    const r = await runShopperAgent({ model, request: "add Metro Backpack and bottle" });
    expect(r.trace.actual_outcome).toBe("partial:cart:bag-1x1");
    expect(r.text).toMatch(/bag-1x1/);
    expect(r.trace.failure_category).toBe("model_error");
  });
  it("incorrect success reporting still corrected", async () => {
    const r = await runShopperAgent({
      model: scripted([
        { tool: "add_to_cart", input: { productId: "shoe-walk-1", size: "9" } },
        { text: "Added to your cart, all set." },
      ]),
      request: "add shoe-walk-1 size 9",
    });
    expect(r.trace.failure_category).toBe("hallucinated_success");
    expect(r.cart.items).toHaveLength(0);
  });
});

describe("browser disconnect classification", () => {
  it("closed page classified, assertConnected throws categorized", () => {
    expect(classifyBrowserError(new Error("Target page, context or browser has been closed")))
      .toBe("browser_disconnected");
    expect(classifyBrowserError(new Error("Timeout 4000ms exceeded"))).toBe("cart_timeout");
    const fakePage = { isClosed: () => true } as any;
    const shopper = new BrowserShopper(fakePage, "http://127.0.0.1:1");
    expect(() => shopper.assertConnected()).toThrowError(/disconnected/);
    try { shopper.assertConnected(); } catch (e: any) {
      expect(e.category).toBe("browser_disconnected");
    }
  });
});
