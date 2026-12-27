/**
 * Integration proof: actual agent tool invocation reaches Playwright.
 * runShopperAgent (mock model) + BrowserBackend: search/add/get_cart
 * execute as browser actions against the fixture storefront, cart is
 * verified from cart-page DOM, trace records backend=browser with
 * browser observations. MCP tools share the same backend.
 */
import { expect, test } from "@playwright/test";
import { MockLanguageModelV4 } from "ai/test";
import { BrowserBackend } from "../browser-backend.ts";
import { runShopperAgent } from "../../src/shopper/agent.ts";
import { createShopperMcpServer } from "../../src/shopper/mcp.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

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

test("agent tools execute through Playwright browser backend", async () => {
  const backend = await BrowserBackend.create();
  try {
    const r = await runShopperAgent({
      model: mockModel([
        { tool: "search_products", input: { query: "running shoes", size: "10" } },
        { tool: "add_to_cart", input: { productId: "shoe-run-1", quantity: 1, size: "10" } },
        { tool: "get_cart", input: {} },
        { text: "Added Velocity Runner size 10. Verified in your cart." },
      ]),
      request: "running shoes size 10, add Velocity Runner",
      sessionId: "agent-browser-1", backend,
      modelProvider: "mock", modelId: "scripted-mock",
    });
    expect(r.verifiedAdd).toBe(true);
    expect(r.cart.items).toEqual([
      expect.objectContaining({ productId: "shoe-run-1", quantity: 1, size: "10" }),
    ]);
    expect(r.trace.execution_backend).toBe("browser");
    expect(r.trace.steps.every((s) => s.backend === "browser")).toBe(true);
    expect(r.trace.steps.some((s) => (s.observations ?? []).length > 0)).toBe(true);
    expect(backend.actionLog).toContain("add_to_cart:agent-browser-1:shoe-run-1x1");
    // Session isolation: another session cart is empty in the browser.
    const other = await backend.getCart("agent-browser-2");
    expect(other.cart.items).toHaveLength(0);
  } finally { await backend.close(); }
});

test("browser backend failure: unavailable product, no false success", async () => {
  const backend = await BrowserBackend.create();
  try {
    const r = await runShopperAgent({
      model: mockModel([
        { tool: "add_to_cart", input: { productId: "shoe-walk-1", quantity: 1, size: "9" } },
        { text: "Added Cloud Walker to your cart." },
      ]),
      request: "add Cloud Walker size 9",
      sessionId: "agent-browser-fail", backend,
      modelProvider: "mock", modelId: "scripted-mock",
    });
    expect(r.verifiedAdd).toBe(false);
    expect(r.cart.items).toHaveLength(0);
    expect(r.trace.failure_category).toBe("hallucinated_success");
    expect(r.trace.steps[0]?.failureCategory).toBe("product_unavailable");
  } finally { await backend.close(); }
});

test("MCP tools execute through same browser backend", async () => {
  const backend = await BrowserBackend.create();
  try {
    const server = createShopperMcpServer({ backend, sessionId: "mcp-browser-1" });
    const client = new Client({ name: "mcp-browser-test", version: "0.0.1" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    const add = await client.callTool({
      name: "add_to_cart", arguments: { productId: "bag-1", quantity: 1 },
    }) as unknown as { structuredContent: { ok: boolean; data: { verified: boolean; verification: string } } };
    expect(add.structuredContent.ok).toBe(true);
    expect(add.structuredContent.data.verified).toBe(true);
    expect(add.structuredContent.data.verification).toContain("browser:");
    expect(backend.actionLog).toContain("add_to_cart:mcp-browser-1:bag-1x1");
  } finally { await backend.close(); }
});

test("concurrent sessions: search/inspect/add isolated, observations attributed per session", async () => {
  const backend = await BrowserBackend.create();
  try {
    const [searchA, searchB] = await Promise.all([
      backend.search("user-a", { query: "running shoes", size: "10" }),
      backend.search("user-b", { query: "backpack" }),
    ]);
    expect(searchA.products.map((p) => p.id)).toContain("shoe-run-1");
    expect(searchB.products.map((p) => p.id)).toContain("bag-1");
    const [detailA, detailB] = await Promise.all([
      backend.getProduct("user-a", "shoe-run-1"),
      backend.getProduct("user-b", "bag-1"),
    ]);
    expect(detailA.product.name).toBe("Velocity Runner");
    expect(detailB.product.name).toBe("Metro Backpack 20L");
    await Promise.all([
      backend.addToCart("user-a", "shoe-run-1", 1, "10", "a-key-1"),
      backend.addToCart("user-b", "bag-1", 1, undefined, "b-key-1"),
    ]);
    const [cartA, cartB] = await Promise.all([backend.getCart("user-a"), backend.getCart("user-b")]);
    expect(cartA.cart.items).toEqual([expect.objectContaining({ productId: "shoe-run-1", quantity: 1 })]);
    expect(cartB.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
    expect(backend.actionLog).toContain("search:user-a:running shoes");
    expect(backend.actionLog).toContain("search:user-b:backpack");
    expect(backend.actionLog).toContain("get_product:user-a:shoe-run-1");
    expect(backend.actionLog.some((a) => a.includes("__search__"))).toBe(false);
    const obsA = backend.drainObservations("user-a");
    const obsB = backend.drainObservations("user-b");
    expect(obsA.length).toBeGreaterThan(0);
    expect(obsA.every((o) => o.sessionId === "user-a")).toBe(true);
    expect(obsA.some((o) => o.action === "search_products" && String(o.detail).includes("running shoes"))).toBe(true);
    expect(obsA.some((o) => String(o.detail).includes("backpack"))).toBe(false);
    expect(obsB.every((o) => o.sessionId === "user-b")).toBe(true);
    expect(obsB.some((o) => o.action === "search_products" && String(o.detail).includes("backpack"))).toBe(true);
  } finally { await backend.close(); }
});

test("agent trace: search + get_product observations attributed to agent session", async () => {
  const backend = await BrowserBackend.create();
  try {
    const r = await runShopperAgent({
      model: mockModel([
        { tool: "search_products", input: { query: "backpack" } },
        { tool: "get_product", input: { productId: "bag-1" } },
        { tool: "add_to_cart", input: { productId: "bag-1", quantity: 1 } },
        { text: "Added Metro Backpack 20L. Verified in your cart." },
      ]),
      request: "add the backpack",
      sessionId: "agent-trace-1", backend,
      modelProvider: "mock", modelId: "scripted-mock",
    });
    expect(r.verifiedAdd).toBe(true);
    const searchStep = r.trace.steps.find((s) => s.tool === "search_products")!;
    const getStep = r.trace.steps.find((s) => s.tool === "get_product")!;
    expect((searchStep.observations ?? []).some(
      (o) => o.action === "search_products" && o.sessionId === "agent-trace-1")).toBe(true);
    expect((getStep.observations ?? []).some(
      (o) => o.action === "get_product" && o.sessionId === "agent-trace-1")).toBe(true);
    expect(backend.actionLog).toContain("search:agent-trace-1:backpack");
  } finally { await backend.close(); }
});

test("browser add idempotency: repeat key no duplicate, new key new operation", async () => {
  const backend = await BrowserBackend.create();
  try {
    const first = await backend.addToCart("idem-1", "bag-1", 1, undefined, "key-1");
    expect(first.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
    const replay = await backend.addToCart("idem-1", "bag-1", 1, undefined, "key-1");
    expect(replay.verification).toContain("idempotent replay");
    expect(replay.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
    await expect(backend.addToCart("idem-1", "bottle-1", 1, undefined, "key-1"))
      .rejects.toMatchObject({ category: "duplicate_operation" });
    const second = await backend.addToCart("idem-1", "bag-1", 1, undefined, "key-2");
    expect(second.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 2 })]);
    // Same key in a different session is independent.
    const other = await backend.addToCart("idem-2", "bag-1", 1, undefined, "key-1");
    expect(other.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
  } finally { await backend.close(); }
});

test("browser add idempotency: replay with excessive quantity fails verification", async () => {
  const backend = await BrowserBackend.create();
  try {
    // key-1 records expected qty 1.
    const first = await backend.addToCart("idem-excess", "bag-1", 1, undefined, "key-1");
    expect(first.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
    // A different key is a new operation: actual qty becomes 2.
    const second = await backend.addToCart("idem-excess", "bag-1", 1, undefined, "key-2");
    expect(second.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 2 })]);
    // Replaying key-1 (expected 1, actual 2) must not report success.
    await expect(backend.addToCart("idem-excess", "bag-1", 1, undefined, "key-1"))
      .rejects.toMatchObject({ category: "verification_failed" });
    expect((await backend.getCart("idem-excess")).cart.items)
      .toEqual([expect.objectContaining({ productId: "bag-1", quantity: 2 })]);
  } finally { await backend.close(); }
});

test("browser add idempotency: timeout after click, retry re-reads cart, no second addition", async () => {
  const backend = await BrowserBackend.create({ addFaultOnce: "timeout_after_click" });
  try {
    await expect(backend.addToCart("idem-timeout", "bag-1", 1, undefined, "key-t"))
      .rejects.toMatchObject({ category: "cart_timeout" });
    // The click landed despite the timeout seen by the caller.
    expect((await backend.getCart("idem-timeout")).cart.items)
      .toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
    const retry = await backend.addToCart("idem-timeout", "bag-1", 1, undefined, "key-t");
    expect(retry.verification).toContain("idempotent replay");
    expect(retry.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 1 })]);
  } finally { await backend.close(); }
});

test("browser add idempotency: failure before click, retry adds exactly once", async () => {
  const backend = await BrowserBackend.create({ addFaultOnce: "fail_before_click" });
  try {
    await expect(backend.addToCart("idem-retry", "bag-1", 2, undefined, "key-r"))
      .rejects.toMatchObject({ category: "cart_timeout" });
    expect((await backend.getCart("idem-retry")).cart.items).toHaveLength(0);
    const retry = await backend.addToCart("idem-retry", "bag-1", 2, undefined, "key-r");
    expect(retry.verified).toBe(true);
    expect(retry.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 2 })]);
    const replay = await backend.addToCart("idem-retry", "bag-1", 2, undefined, "key-r");
    expect(replay.cart.items).toEqual([expect.objectContaining({ productId: "bag-1", quantity: 2 })]);
  } finally { await backend.close(); }
});

test("MCP search runs in MCP session, not a shared search session", async () => {
  const backend = await BrowserBackend.create();
  try {
    const server = createShopperMcpServer({ backend, sessionId: "mcp-search-1" });
    const client = new Client({ name: "mcp-search-test", version: "0.0.1" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    const search = await client.callTool({
      name: "search_products", arguments: { query: "backpack" },
    }) as unknown as { structuredContent: { ok: boolean } };
    expect(search.structuredContent.ok).toBe(true);
    expect(backend.actionLog).toContain("search:mcp-search-1:backpack");
    expect(backend.actionLog.some((a) => a.includes("__search__"))).toBe(false);
  } finally { await backend.close(); }
});
