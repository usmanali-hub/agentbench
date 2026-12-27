export { Catalog } from "./catalog.ts";
export { ShopperService, InMemoryCartRepository, type CartRepository } from "./service.ts";
export { TOOL_DEFS, executeTool, executeToolReliable, type ToolName } from "./tools.ts";
export { classifyFailure, withRetry, withTimeout, LoopGuard, backoffDelayMs, fallbackText } from "./reliability.ts";
export { runShopperAgent, needsClarification, SYSTEM_PROMPT, type AgentResult } from "./agent.ts";
export { modelFromEnv } from "./provider.ts";
export { TraceRecorder, traceToJsonl, type ShopperTrace, type TraceStep } from "./trace.ts";
export * from "./schemas.ts";
export { createShopperMcpServer, type McpOptions } from "./mcp.ts";
