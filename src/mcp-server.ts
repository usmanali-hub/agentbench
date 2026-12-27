#!/usr/bin/env node
/**
 * ShopperOS MCP server over stdio.
 *   npm run mcp
 * Env: SHOPPER_SESSION_ID (cart session, default "mcp-session"),
 *      SHOPPER_TRACE_FILE (append AgentBench trace-v2 JSONL per call).
 * Stdout is the MCP channel: logs go to stderr only.
 */
import { appendFileSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createShopperMcpServer } from "./shopper/mcp.ts";
import { traceToJsonl } from "./shopper/trace.ts";

const traceFile = process.env.SHOPPER_TRACE_FILE;
const server = createShopperMcpServer({
  sessionId: process.env.SHOPPER_SESSION_ID ?? "mcp-session",
  ...(traceFile
    ? { onTrace: (t) => appendFileSync(traceFile, traceToJsonl(t)) }
    : {}),
});

await server.connect(new StdioServerTransport());
console.error("shopperos MCP server ready on stdio (7 tools, checkout stops before payment)");
