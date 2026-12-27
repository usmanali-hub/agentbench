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
