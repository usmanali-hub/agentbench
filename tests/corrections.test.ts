import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { runShopperAgent, boundHistory, verifyFinalClaim } from "../src/shopper/agent.ts";
import { resolveProvider, estimateCostUsd, ProviderConfigError } from "../src/shopper/provider.ts";
import { computeMetrics, runBenchmark, cartMatchesExpected, type BenchTask, type TaskResult } from "../src/eval/benchmark.ts";
import { ShopperService } from "../src/shopper/service.ts";
import {
  issueSessionCookie, sessionFromCookie, checkRateLimit, checkModelBudget,
  resetRateLimitsForTests,
} from "../src/web/session.ts";
import type { Cart } from "../src/shopper/schemas.ts";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
function mockModel(steps: Array<{ tool?: string; input?: object; text?: string }>,
  capture?: (prompt: unknown) => void) {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async (opts: { prompt: unknown }) => {
      capture?.(opts.prompt);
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
const emptyCart: Cart = { items: [], subtotalUsd: 0, itemCount: 0 };
const cartWith = (productId: string, quantity: number): Cart => ({
  items: [{ productId, name: productId, quantity, unitPriceUsd: 10 }],
  subtotalUsd: 10 * quantity, itemCount: quantity,
});

describe("provider configuration", () => {
  it("OpenAI-only env infers openai, Anthropic-only infers anthropic", () => {
    expect(resolveProvider({ OPENAI_API_KEY: "x" }).provider).toBe("openai");
    expect(resolveProvider({ ANTHROPIC_API_KEY: "x" }).provider).toBe("anthropic");
  });
  it("explicit provider respected, missing key errors clearly", () => {
    expect(resolveProvider({ SHOPPER_PROVIDER: "openai", OPENAI_API_KEY: "x", ANTHROPIC_API_KEY: "y" }).provider).toBe("openai");
    expect(() => resolveProvider({ SHOPPER_PROVIDER: "openai", ANTHROPIC_API_KEY: "y" }))
      .toThrow(ProviderConfigError);
    expect(() => resolveProvider({})).toThrow(/No ANTHROPIC_API_KEY/);
    expect(() => resolveProvider({ OPENAI_API_KEY: "x", ANTHROPIC_API_KEY: "y" }))
      .toThrow(/SHOPPER_PROVIDER/);
    expect(() => resolveProvider({ SHOPPER_PROVIDER: "bogus", OPENAI_API_KEY: "x" }))
      .toThrow(/Unknown SHOPPER_PROVIDER/);
  });
  it("cost: estimated only with pricing+tokens, else unavailable/mock", () => {
    expect(estimateCostUsd("openai", "gpt-4o-mini", 1_000_000, 1_000_000))
      .toEqual({ costUsd: 0.75, costKind: "estimated" });
    expect(estimateCostUsd("openai", "unknown-model", 10, 10).costKind).toBe("unavailable");
    expect(estimateCostUsd("mock", "scripted", 10, 10).costKind).toBe("mock_zero");
  });
});

describe("final-state claim guard (6 regression cases)", () => {
  it("1. claim without add_to_cart call rejected", async () => {
    const r = await runShopperAgent({
      model: mockModel([{ text: "I've added that to your cart." }]),
      request: "add the backpack",
    });
    expect(r.verifiedAdd).toBe(false);
    expect(r.text).toMatch(/could not verify/);
    expect(r.trace.failure_category).toBe("hallucinated_success");
  });
  it("2. add then remove: claim rejected against final cart", async () => {
    const r = await runShopperAgent({
      model: mockModel([
        { tool: "add_to_cart", input: { productId: "bag-1", quantity: 1 } },
        { tool: "remove_from_cart", input: { productId: "bag-1" } },
        { text: "Added the backpack to your cart." },
      ]),
      request: "add backpack",
    });
    expect(r.cart.items).toHaveLength(0);
    expect(r.verifiedAdd).toBe(false);
    expect(r.trace.failure_category).toBe("hallucinated_success");
  });
  it("3. wrong quantity in final cart rejected", () => {
    const v = verifyFinalClaim({
      text: "Added two bottles to your cart.", cart: cartWith("bottle-1", 1),
      steps: [{ tool: "add_to_cart", args: { productId: "bottle-1", quantity: 2 }, ok: true }],
    });
    expect(v.allowed).toBe(false);
  });
  it("4. correct item and quantity allowed", async () => {
    const r = await runShopperAgent({
      model: mockModel([
        { tool: "add_to_cart", input: { productId: "bottle-1", quantity: 2 } },
        { text: "Added two bottles. Verified in your cart." },
      ]),
      request: "add two steel bottles",
    });
    expect(r.verifiedAdd).toBe(true);
    expect(r.text).toMatch(/Added two bottles/);
    expect(r.trace.execution_backend).toBe("service");
    expect(r.trace.cost_kind).toBe("unavailable");
    expect(r.trace.input_tokens).toBe(20); // 2 model steps x 10
  });
  it("5. failed operation reported as success corrected", async () => {
    const r = await runShopperAgent({
      model: mockModel([
        { tool: "add_to_cart", input: { productId: "shoe-walk-1", quantity: 1, size: "9" } },
        { text: "Added Cloud Walker to your cart." },
      ]),
      request: "add Cloud Walker size 9",
    });
    expect(r.verifiedAdd).toBe(false);
    expect(r.trace.failure_category).toBe("hallucinated_success");
  });
  it("6. checkout prepared + verified final cart allowed; unprepared rejected", async () => {
    const r = await runShopperAgent({
      model: mockModel([
        { tool: "add_to_cart", input: { productId: "kb-1", quantity: 1 } },
        { tool: "prepare_checkout", input: {} },
        { text: "Checkout prepared, stopping before payment." },
      ]),
      request: "add keyboard and prepare checkout",
    });
    expect(r.text).toMatch(/Checkout prepared/);
    expect(r.trace.failure_category).toBeUndefined();
    const v = verifyFinalClaim({
      text: "Checkout prepared.", cart: cartWith("kb-1", 1), steps: [],
    });
    expect(v.allowed).toBe(false);
    expect(emptyCart.items).toHaveLength(0);
  });
});

describe("conversation history", () => {
  it("bounded to last 12, 2000 chars, valid roles only", () => {
    const h = boundHistory([
      ...Array.from({ length: 20 }, (_, i) => ({ role: "user" as const, content: `m${i}` })),
      { role: "assistant", content: "x".repeat(3000) },
    ]);
    expect(h).toHaveLength(12);
    expect(h[h.length - 1]!.content).toHaveLength(2000);
  });
  it("history reaches the model prompt on follow-up", async () => {
    let promptJson = "";
    const r = await runShopperAgent({
      model: mockModel([{ text: "The second one is Trail Beast GTX." }],
        (p) => { promptJson = JSON.stringify(p); }),
      request: "add the second one",
      history: [
        { role: "user", content: "running shoes size 10" },
        { role: "assistant", content: "Options: Velocity Runner, Trail Beast GTX." },
      ],
    });
    expect(promptJson).toContain("Trail Beast GTX");
    expect(promptJson).toContain("add the second one");
    expect(r.text).toMatch(/Trail Beast/);
  });
});

describe("session ownership + limits", () => {
  it("signed cookie round-trips; tampered/guessed ids rejected", () => {
    const { sessionId, cookie } = issueSessionCookie();
    expect(sessionFromCookie(cookie.split(";")[0]!)).toBe(sessionId);
    expect(sessionFromCookie(`shopperos_session=${sessionId}.forged`)).toBeNull();
    expect(sessionFromCookie(`shopperos_session=someone-else`)).toBeNull();
    expect(sessionFromCookie(null)).toBeNull();
  });
  it("rate limit and model budget enforce caps", () => {
    resetRateLimitsForTests();
    process.env.SHOPPER_RATE_LIMIT_PER_MIN = "3";
    process.env.SHOPPER_MODEL_REQUESTS_PER_DAY = "2";
    try {
      expect([1, 2, 3].map(() => checkRateLimit("s1"))).toEqual([true, true, true]);
      expect(checkRateLimit("s1")).toBe(false);
      expect(checkRateLimit("s2")).toBe(true);
      expect([1, 2].map(() => checkModelBudget("s1"))).toEqual([true, true]);
      expect(checkModelBudget("s1")).toBe(false);
    } finally {
      delete process.env.SHOPPER_RATE_LIMIT_PER_MIN;
      delete process.env.SHOPPER_MODEL_REQUESTS_PER_DAY;
      resetRateLimitsForTests();
    }
  });
});

describe("eval metric distinction", () => {
  it("execution success != selection accuracy; missing selection in denominator", () => {
    const task: BenchTask = {
      id: "t1", category: "selection", request: "add bag",
      script: [],
      expected: {
        cart: { "bag-1": 1 }, acceptableProductIds: ["bag-1"],
        expectedTools: ["search_products", "add_to_cart"],
        expectedArgs: [null, { productId: "bag-1", quantity: 1 }],
        optimalSteps: 2, outcome: "cart:bag-1x1",
      },
    };
    const trace = {
      schema_version: 2 as const, task_id: "t1", task: "add bag",
      agent_version: "x", prompt_version: "x", model_provider: "mock", model: "mock",
      execution_backend: "service",
      steps: [
        { tool: "get_cart", args: {}, ok: true, retries: 0, startedAt: "", durationMs: 1 },
        { tool: "add_to_cart", args: { productId: "bag-3", quantity: 1 }, ok: true, verification: "v", retries: 0, startedAt: "", durationMs: 1 },
      ],
      expected_outcome: "cart:bag-1x1", actual_outcome: "cart:bag-3x1",
      latency_ms: 5, tokens: 0, cost_usd: 0, cost_kind: "mock_zero" as const, status: "ok" as const,
    };
    const result: TaskResult = {
      taskId: "t1", category: "selection", success: false, trace,
      cart: { "bag-3": 1 }, selectedProductIds: ["bag-3"],
      recoveryAttempted: false, recoverySucceeded: false,
    };
    const m = computeMetrics([result], [task]);
    expect(m.toolExecutionSuccessRate).toBe(1);       // both calls executed ok
    expect(m.toolSelectionAccuracy).toBe(0.5);        // only add_to_cart position matches
    expect(m.toolArgumentAccuracy).toBe(0);           // wrong productId arg
    expect(m.productSelectionRate).toBe(0);           // wrong product, counted
    expect(m.productSelectionN).toBe(1);
  });
});

describe("final cart exact quantity + product identity (7 regression cases)", () => {
  const named = (items: Array<[string, string, number]>): Cart => ({
    items: items.map(([productId, name, quantity]) => ({ productId, name, quantity, unitPriceUsd: 10 })),
    subtotalUsd: 10 * items.reduce((s, [, , q]) => s + q, 0),
    itemCount: items.reduce((s, [, , q]) => s + q, 0),
  });
  const known = [
    { id: "bag-1", name: "Metro Backpack 20L" },
    { id: "bottle-1", name: "Steel Bottle 1L" },
  ];
  const add = (productId: string, quantity = 1, ok = true) =>
    ({ tool: "add_to_cart", args: { productId, quantity }, ok });

  it("1. correct product and exact quantity allowed", () => {
    const v = verifyFinalClaim({
      text: "Added Metro Backpack 20L to your cart.",
      cart: named([["bag-1", "Metro Backpack 20L", 1]]),
      steps: [add("bag-1")], knownProducts: known,
    });
    expect(v).toMatchObject({ allowed: true, verifiedAdd: true });
  });
  it("2. correct product but excessive quantity rejected (not >=)", () => {
    const v = verifyFinalClaim({
      text: "Added Metro Backpack 20L to your cart.",
      cart: named([["bag-1", "Metro Backpack 20L", 2]]),
      steps: [add("bag-1", 1)], knownProducts: known,
    });
    expect(v.allowed).toBe(false);
    expect(v.verifiedAdd).toBe(false);
  });
  it("3. wrong product named in response rejected, unit and agent level", async () => {
    const v = verifyFinalClaim({
      text: "Added Steel Bottle 1L to your cart.",
      cart: named([["bag-1", "Metro Backpack 20L", 1]]),
      steps: [add("bag-1")], knownProducts: known,
    });
    expect(v.allowed).toBe(false);
    const r = await runShopperAgent({
      model: mockModel([
        { tool: "add_to_cart", input: { productId: "bag-1", quantity: 1 } },
        { text: "Added Steel Bottle 1L to your cart." },
      ]),
      request: "add backpack",
    });
    expect(r.verifiedAdd).toBe(false);
    expect(r.text).toMatch(/could not verify/);
    expect(r.trace.failure_category).toBe("hallucinated_success");
  });
  it("4. product added and subsequently removed rejected", () => {
    const v = verifyFinalClaim({
      text: "Added Metro Backpack 20L to your cart.",
      cart: emptyCart,
      steps: [add("bag-1"), { tool: "remove_from_cart", args: { productId: "bag-1" }, ok: true }],
      knownProducts: known,
    });
    expect(v.allowed).toBe(false);
  });
  it("5. product already in cart: initial + add must equal final exactly", () => {
    const initialCart = named([["bag-1", "Metro Backpack 20L", 1]]);
    expect(verifyFinalClaim({
      text: "Added Metro Backpack 20L to your cart.",
      cart: named([["bag-1", "Metro Backpack 20L", 2]]),
      initialCart, steps: [add("bag-1")], knownProducts: known,
    }).allowed).toBe(true);
    // Final still at initial quantity: the claimed add is not proven.
    expect(verifyFinalClaim({
      text: "Added Metro Backpack 20L to your cart.",
      cart: named([["bag-1", "Metro Backpack 20L", 1]]),
      initialCart, steps: [add("bag-1")], knownProducts: known,
    }).allowed).toBe(false);
    // Pre-existing item alone never proves an add this run.
    expect(verifyFinalClaim({
      text: "Added Metro Backpack 20L to your cart.",
      cart: initialCart, initialCart, steps: [], knownProducts: known,
    }).allowed).toBe(false);
  });
  it("6. multiple products: all must match exactly", () => {
    const steps = [add("bag-1"), add("bottle-1", 2)];
    expect(verifyFinalClaim({
      text: "Added Metro Backpack 20L and Steel Bottle 1L to your cart.",
      cart: named([["bag-1", "Metro Backpack 20L", 1], ["bottle-1", "Steel Bottle 1L", 2]]),
      steps, knownProducts: known,
    }).allowed).toBe(true);
    expect(verifyFinalClaim({
      text: "Added Metro Backpack 20L and Steel Bottle 1L to your cart.",
      cart: named([["bag-1", "Metro Backpack 20L", 1], ["bottle-1", "Steel Bottle 1L", 3]]),
      steps, knownProducts: known,
    }).allowed).toBe(false);
    expect(verifyFinalClaim({
      text: "Added Metro Backpack 20L and Steel Bottle 1L to your cart.",
      cart: named([["bag-1", "Metro Backpack 20L", 1]]),
      steps, knownProducts: known,
    }).allowed).toBe(false);
  });
  it("7. failed mutation followed by unsupported success claim rejected", () => {
    const v = verifyFinalClaim({
      text: "Added Metro Backpack 20L to your cart.",
      cart: emptyCart, steps: [add("bag-1", 1, false)], knownProducts: known,
    });
    expect(v.allowed).toBe(false);
    expect(v.category).toBe("hallucinated_success");
  });
  it("checkout claim requires prepared op and exact final cart", () => {
    const steps = [add("bag-1"), { tool: "prepare_checkout", args: {}, ok: true }];
    expect(verifyFinalClaim({
      text: "Checkout prepared.", cart: named([["bag-1", "Metro Backpack 20L", 1]]),
      steps, knownProducts: known,
    }).allowed).toBe(true);
    expect(verifyFinalClaim({
      text: "Checkout prepared.", cart: named([["bag-1", "Metro Backpack 20L", 2]]),
      steps, knownProducts: known,
    }).allowed).toBe(false);
  });
});

describe("final cart variant (product + size) verification (6 regression cases)", () => {
  const sized = (items: Array<[string, string | undefined, number]>): Cart => ({
    items: items.map(([productId, size, quantity]) => ({
      productId, name: "Trail Shoe", quantity, unitPriceUsd: 10,
      ...(size ? { size } : {}),
    })),
    subtotalUsd: 10 * items.reduce((s, [, , q]) => s + q, 0),
    itemCount: items.reduce((s, [, , q]) => s + q, 0),
  });
  const known = [{ id: "shoe-1", name: "Trail Shoe" }];
  const addS = (size: string, quantity = 1) =>
    ({ tool: "add_to_cart", args: { productId: "shoe-1", quantity, size }, ok: true });
  const claim = (size: string) => `Added Trail Shoe size ${size} to your cart.`;

  it("1. correct product and size allowed", () => {
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "L", 1]]),
      steps: [addS("L")], knownProducts: known,
    })).toMatchObject({ allowed: true, verifiedAdd: true });
  });
  it("2. wrong size with matching aggregate quantity rejected", () => {
    // Added L, final cart holds M x1: aggregate qty matches, variant does not.
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "M", 1]]),
      steps: [addS("L")], knownProducts: known,
    }).allowed).toBe(false);
    // Added M but claims L: wrong-size claim rejected.
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "M", 1]]),
      steps: [addS("M")], knownProducts: known,
    }).allowed).toBe(false);
  });
  it("3. excessive quantity in a different size rejected", () => {
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "L", 1], ["shoe-1", "M", 1]]),
      steps: [addS("L")], knownProducts: known,
    }).allowed).toBe(false);
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "L", 1], ["shoe-1", "M", 2]]),
      initialCart: sized([["shoe-1", "M", 1]]),
      steps: [addS("L")], knownProducts: known,
    }).allowed).toBe(false);
  });
  it("4. multiple sizes independently verified", () => {
    const steps = [addS("L", 1), addS("M", 2)];
    expect(verifyFinalClaim({
      text: "Added Trail Shoe size L and size M to your cart.",
      cart: sized([["shoe-1", "L", 1], ["shoe-1", "M", 2]]),
      steps, knownProducts: known,
    }).allowed).toBe(true);
    // Quantities swapped between sizes: aggregate matches, variants fail.
    expect(verifyFinalClaim({
      text: "Added Trail Shoe to your cart.",
      cart: sized([["shoe-1", "L", 2], ["shoe-1", "M", 1]]),
      steps, knownProducts: known,
    }).allowed).toBe(false);
  });
  it("5. initial cart containing another size preserved", () => {
    const initialCart = sized([["shoe-1", "M", 1]]);
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "M", 1], ["shoe-1", "L", 1]]),
      initialCart, steps: [addS("L")], knownProducts: known,
    }).allowed).toBe(true);
    // L missing, M inflated to keep aggregate: rejected.
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "M", 2]]),
      initialCart, steps: [addS("L")], knownProducts: known,
    }).allowed).toBe(false);
    // Initial M lost: rejected even though added L is present.
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "L", 1]]),
      initialCart, steps: [addS("L")], knownProducts: known,
    }).allowed).toBe(false);
  });
  it("6. removal and re-addition of a specific variant", () => {
    const remove = { tool: "remove_from_cart", args: { productId: "shoe-1" }, ok: true };
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "L", 1]]),
      steps: [addS("L"), remove, addS("L")], knownProducts: known,
    }).allowed).toBe(true);
    // Removed then re-added M only: L claim rejected.
    expect(verifyFinalClaim({
      text: claim("L"), cart: sized([["shoe-1", "M", 1]]),
      steps: [addS("L"), remove, addS("M")], knownProducts: known,
    }).allowed).toBe(false);
    // Checkout with exact variant state allowed, wrong size rejected.
    const co = { tool: "prepare_checkout", args: {}, ok: true };
    expect(verifyFinalClaim({
      text: "Checkout prepared.", cart: sized([["shoe-1", "L", 1]]),
      steps: [addS("L"), co], knownProducts: known,
    }).allowed).toBe(true);
    expect(verifyFinalClaim({
      text: "Checkout prepared.", cart: sized([["shoe-1", "M", 1]]),
      steps: [addS("L"), co], knownProducts: known,
    }).allowed).toBe(false);
  });
});

describe("audit fixes: service idempotency exact, multi-size claims, variant eval", () => {
  it("service replay: exact ok no second add, excessive and insufficient fail", async () => {
    const svc = new ShopperService();
    await svc.addToCart("s1", "bag-1", 1, undefined, "k1");
    const replay = await svc.addToCart("s1", "bag-1", 1, undefined, "k1");
    expect(replay.verification).toMatch(/idempotent replay/);
    expect(replay.cart.items[0]!.quantity).toBe(1); // no second add
    // Excessive: another key raises qty to 2, replaying k1 must fail.
    await svc.addToCart("s1", "bag-1", 1, undefined, "k2");
    await expect(svc.addToCart("s1", "bag-1", 1, undefined, "k1"))
      .rejects.toMatchObject({ category: "verification_failed" });
    // Insufficient: cart cleared after recorded add, replay must fail.
    const svc2 = new ShopperService();
    await svc2.addToCart("s2", "bag-1", 2, undefined, "k1");
    await svc2.removeFromCart("s2", "bag-1");
    await expect(svc2.addToCart("s2", "bag-1", 2, undefined, "k1"))
      .rejects.toMatchObject({ category: "verification_failed" });
  });

  const sizedCart = (items: Array<[string, string, string | undefined, number]>): Cart => ({
    items: items.map(([productId, name, size, quantity]) => ({
      productId, name, quantity, unitPriceUsd: 10, ...(size ? { size } : {}),
    })),
    subtotalUsd: 10, itemCount: items.length,
  });
  const addV = (productId: string, size: string) =>
    ({ tool: "add_to_cart", args: { productId, quantity: 1, size }, ok: true });
  const known2 = [
    { id: "shoe-1", name: "Trail Shoe" },
    { id: "jacket-1", name: "Rain Jacket" },
  ];

  it("claiming L and M when only L added rejected; both added allowed", () => {
    const text = "Added Trail Shoe size L and M to your cart.";
    expect(verifyFinalClaim({
      text, cart: sizedCart([["shoe-1", "Trail Shoe", "L", 1]]),
      steps: [addV("shoe-1", "L")], knownProducts: known2,
    }).allowed).toBe(false);
    expect(verifyFinalClaim({
      text: "Added Trail Shoe size L and size M to your cart.",
      cart: sizedCart([["shoe-1", "Trail Shoe", "L", 1]]),
      steps: [addV("shoe-1", "L")], knownProducts: known2,
    }).allowed).toBe(false);
    expect(verifyFinalClaim({
      text, cart: sizedCart([["shoe-1", "Trail Shoe", "L", 1], ["shoe-1", "Trail Shoe", "M", 1]]),
      steps: [addV("shoe-1", "L"), addV("shoe-1", "M")], knownProducts: known2,
    }).allowed).toBe(true);
  });

  it("multiple products: each size claim binds to its own product", () => {
    const steps = [addV("shoe-1", "10"), addV("jacket-1", "L")];
    const cart = sizedCart([
      ["shoe-1", "Trail Shoe", "10", 1], ["jacket-1", "Rain Jacket", "L", 1],
    ]);
    expect(verifyFinalClaim({
      text: "Added Trail Shoe size 10 and Rain Jacket size L to your cart.",
      cart, steps, knownProducts: known2,
    }).allowed).toBe(true);
    // Sizes swapped between products in the claim: rejected.
    expect(verifyFinalClaim({
      text: "Added Trail Shoe size L and Rain Jacket size 10 to your cart.",
      cart, steps, knownProducts: known2,
    }).allowed).toBe(false);
    // Second product claimed in a size never added: rejected.
    expect(verifyFinalClaim({
      text: "Added Trail Shoe size 10 and Rain Jacket size M to your cart.",
      cart, steps, knownProducts: known2,
    }).allowed).toBe(false);
  });

  it("variant-aware eval: wrong size fails task despite matching aggregate", async () => {
    expect(cartMatchesExpected(
      [{ productId: "shoe-run-1", size: "9", quantity: 1 }],
      { "shoe-run-1|10": 1 })).toBe(false);
    expect(cartMatchesExpected(
      [{ productId: "shoe-run-1", size: "10", quantity: 1 }],
      { "shoe-run-1|10": 1 })).toBe(true);
    const task: BenchTask = {
      id: "wrong-size-1", category: "selection",
      request: "add running shoes size 10",
      script: [
        { tool: "add_to_cart", input: { productId: "shoe-run-1", quantity: 1, size: "9" } },
        { text: "Added Velocity Runner size 9. Verified." },
      ],
      expected: {
        cart: { "shoe-run-1|10": 1 }, acceptableProductIds: ["shoe-run-1"],
        expectedTools: ["add_to_cart"], optimalSteps: 1, outcome: "cart:shoe-run-1x1",
      },
    };
    const [r] = await runBenchmark([task]);
    expect(r!.cart).toEqual({ "shoe-run-1|9": 1 });
    expect(r!.success).toBe(false);
  });
});
