import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createShopperMcpServer } from "../src/shopper/mcp.ts";
import { ShopperService } from "../src/shopper/service.ts";
import { parseRun } from "../src/traces.ts";
import type { ShopperTrace } from "../src/shopper/trace.ts";

async function connect() {
  const traces: ShopperTrace[] = [];
  const server = createShopperMcpServer({
    service: new ShopperService(),
    sessionId: "mcp-test",
    onTrace: (t) => traces.push(t),
  });
  const client = new Client({ name: "mcp-test-client", version: "0.0.1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, traces };
}

const structured = (r: any) => r.structuredContent;

describe("shopper MCP server (official SDK, in-memory transport)", () => {
  it("lists exactly the 7 tools with input+output schemas", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_to_cart", "compare_products", "get_cart", "get_product",
      "prepare_checkout", "remove_from_cart", "search_products",
    ]);
    for (const t of tools) {
      expect(t.description).toBeTruthy();
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    const add = tools.find((t) => t.name === "add_to_cart")!;
    expect(Object.keys(add.inputSchema.properties ?? {})).toContain("productId");
  });

  it("search/get/compare return catalog facts only", async () => {
    const { client } = await connect();
    const search = structured(await client.callTool({
      name: "search_products", arguments: { query: "running shoes", maxPriceUsd: 100 },
    }));
    expect(search.ok).toBe(true);
    expect(search.data.products.length).toBeGreaterThan(0);
    expect(search.data.products.every((p: any) => p.priceUsd <= 100 && p.stock > 0)).toBe(true);

    const get = structured(await client.callTool({
      name: "get_product", arguments: { productId: "shoe-run-1" },
    }));
    expect(get.data.product).toMatchObject({ id: "shoe-run-1", priceUsd: 89.99 });

    const cmp = structured(await client.callTool({
      name: "compare_products", arguments: { productIds: ["shoe-run-1", "shoe-run-3"] },
    }));
    expect(cmp.data.cheapestId).toBe("shoe-run-3");
    expect(cmp.data.highestRatedId).toBe("shoe-run-1");
  });

  it("add verifies cart, get_cart re-reads, remove verifies absent, checkout stops before payment", async () => {
    const { client, traces } = await connect();
    const add = structured(await client.callTool({
      name: "add_to_cart", arguments: { productId: "shoe-run-1", quantity: 2, size: "10" },
    }));
    expect(add.data.verified).toBe(true);
    expect(add.data.cart.items[0]).toMatchObject({ productId: "shoe-run-1", quantity: 2 });

    const cart = structured(await client.callTool({ name: "get_cart", arguments: {} }));
    expect(cart.data.cart.itemCount).toBe(2);

    const co = structured(await client.callTool({ name: "prepare_checkout", arguments: {} }));
    expect(co.data.status).toBe("approval_required");
    expect(co.data.message).toMatch(/before payment/);

    const rm = structured(await client.callTool({
      name: "remove_from_cart", arguments: { productId: "shoe-run-1" },
    }));
    expect(rm.data.cart.items).toHaveLength(0);

    // Every call emitted an AgentBench-readable trace.
    expect(traces).toHaveLength(4);
    expect(parseRun(JSON.parse(JSON.stringify(traces[0]))).actualOutcome)
      .toBe("cart:shoe-run-1x2");
  });

  it("invalid input is an MCP error, never success", async () => {
    const { client } = await connect();
    const bad = await client.callTool({
      name: "add_to_cart", arguments: { productId: "bag-1", quantity: 0 },
    }) as any;
    expect(bad.isError).toBe(true);
    const badType = await client.callTool({
      name: "search_products", arguments: { query: 42 },
    }) as any;
    expect(badType.isError).toBe(true);
  });

  it("unknown product / out of stock / missing size return structured category errors", async () => {
    const { client } = await connect();
    const unknown = await client.callTool({
      name: "get_product", arguments: { productId: "nope" },
    }) as any;
    expect(unknown.isError).toBe(true);
    expect(structured(unknown)).toMatchObject({
      ok: false, error: { category: "product_not_found" },
    });
    const oos = structured(await client.callTool({
      name: "add_to_cart", arguments: { productId: "shoe-walk-1", size: "9" },
    }));
    expect(oos).toMatchObject({ ok: false, error: { category: "product_unavailable" } });
    const noSize = structured(await client.callTool({
      name: "add_to_cart", arguments: { productId: "shoe-run-1" },
    }));
    expect(noSize).toMatchObject({ ok: false, error: { category: "missing_size" } });
    // Cart must still be empty: no failed add claimed or caused success.
    const cart = structured(await client.callTool({ name: "get_cart", arguments: {} }));
    expect(cart.data.cart.items).toHaveLength(0);
  });
});
