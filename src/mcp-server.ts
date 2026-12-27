#!/usr/bin/env node
/**
 * ShopperOS MCP server over stdio.
 *   npm run mcp
 * Env: SHOPPER_SESSION_ID (cart session, default "mcp-session"),
 *      SHOPPER_TRACE_FILE (append AgentBench trace-v2 JSONL per call),
 *      SHOPPER_BACKEND=service|browser (browser = Playwright actions
 *      against the fixture storefront; SHOPPER_STOREFRONT_URL optional).
 * Stdout is the MCP channel: logs go to stderr only.
 */
import { appendFileSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createShopperMcpServer } from "./shopper/mcp.ts";
import { traceToJsonl } from "./shopper/trace.ts";
import type { ShopperBackend } from "./shopper/backend.ts";

const traceFile = process.env.SHOPPER_TRACE_FILE;
let backend: ShopperBackend | undefined;
if ((process.env.SHOPPER_BACKEND ?? "service").toLowerCase() === "browser") {
  const { BrowserBackend } = await import("../browser/browser-backend.ts");
  backend = await BrowserBackend.create({
    ...(process.env.SHOPPER_STOREFRONT_URL ? { baseUrl: process.env.SHOPPER_STOREFRONT_URL } : {}),
  });
}
const server = createShopperMcpServer({
  sessionId: process.env.SHOPPER_SESSION_ID ?? "mcp-session",
  ...(backend ? { backend } : {}),
  ...(traceFile
    ? { onTrace: (t) => appendFileSync(traceFile, traceToJsonl(t)) }
    : {}),
});

await server.connect(new StdioServerTransport());
console.error(
  `shopperos MCP server ready on stdio (7 tools, backend=${backend?.backendName ?? "service"}, checkout stops before payment)`);
