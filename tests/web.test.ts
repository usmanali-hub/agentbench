import { describe, expect, it } from "vitest";
import { chat, failureDemo, cartAction, parseRequest } from "../src/web/planner.ts";

const sid = () => `test-${Math.random().toString(36).slice(2)}`;

describe("web planner (scripted-mock, labelled)", () => {
  it("parses budget, size, category, add intent", () => {
    const p = parseRequest("running shoes size 10 under $100, add the best one");
    expect(p.maxPriceUsd).toBe(100);
    expect(p.size).toBe("10");
    expect(p.category).toBe("shoes");
    expect(p.wantsAdd).toBe(true);
  });

  it("searches, compares, adds, and verifies cart state", async () => {
    const r = await chat({
      message: "running shoes size 10 under $100, compare them and add the best one",
      sessionId: sid(),
    });
    expect(r.mode).toBe("scripted-mock");
    expect(r.products.length).toBeGreaterThan(0);
    expect(r.comparison).not.toBeNull();
    expect(r.verifiedAdd).toBe(true);
    expect(r.cart.items.some((i) => i.productId === r.products[0]!.id)).toBe(true);
    expect(r.trace.steps.some((s) => s.tool === "add_to_cart" && s.verification)).toBe(true);
  });

  it("asks clarification when shoe size missing, cart unchanged", async () => {
    const r = await chat({ message: "I want running shoes", sessionId: sid() });
    expect(r.text).toMatch(/size/i);
    expect(r.cart.items).toHaveLength(0);
    expect(r.trace.status).toBe("needs_clarification");
  });

  it("follow-up: add the second one from previous results", async () => {
    const sessionId = sid();
    const first = await chat({ message: "headphones under $200", sessionId });
    expect(first.products.length).toBeGreaterThan(1);
    const second = await chat({
      message: "add the second one", sessionId,
      lastProductIds: first.products.map((p) => p.id),
    });
    expect(second.verifiedAdd).toBe(true);
    expect(second.cart.items[0]!.productId).toBe(first.products[1]!.id);
  });

  it("failure demo: unavailable rejected, recovery verified, no false claim", async () => {
    const r = await failureDemo(sid());
    expect(r.failure?.category).toBe("product_unavailable");
    expect(r.failure?.recovered).toBe(true);
    expect(r.verifiedAdd).toBe(true);
    expect(r.cart.items.some((i) => i.productId === "shoe-walk-1")).toBe(false);
  });

  it("cart checkout stops before payment", async () => {
    const sessionId = sid();
    await cartAction({ action: "add", sessionId, productId: "bag-1" });
    const co = await cartAction({ action: "checkout", sessionId });
    expect(co.result.ok).toBe(true);
    expect(co.result.data.status).toBe("approval_required");
  });

  it("invalid product add fails structured, cart empty", async () => {
    const r = await cartAction({ action: "add", sessionId: sid(), productId: "nope-1" });
    expect(r.result.ok).toBe(false);
    expect(r.result.error.category).toBe("product_not_found");
    expect(r.cart.items).toHaveLength(0);
  });
});
