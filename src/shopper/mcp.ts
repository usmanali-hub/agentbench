/**
 * ShopperOS MCP server (official TypeScript SDK, stdio).
 *
 * One implementation, two surfaces: MCP tools call the exact same
 * TOOL_DEFS registry + ShopperService the Vercel AI SDK agent uses.
 * Input is validated by the SDK against the Zod shape, then again by
 * executeTool; output is validated against the tool output union before
 * it leaves, and declared to clients as a structured output schema.
 * Tool failures return isError with the structured category, never a
 * fake success. Checkout stops before payment (approval_required).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ShopperService } from "./service.ts";
import type { ShopperBackend } from "./backend.ts";
import { TOOL_DEFS, executeToolReliable, type ToolName } from "./tools.ts";
import {
  CartData, CheckoutData, CompareData, GetProductData, SearchData,
  ToolErrorOutput,
} from "./schemas.ts";
import { TraceRecorder, type ShopperTrace } from "./trace.ts";

const DATA_SCHEMA: Record<ToolName, z.ZodTypeAny> = {
  search_products: SearchData,
  get_product: GetProductData,
  compare_products: CompareData,
  add_to_cart: CartData,
  get_cart: CartData,
  remove_from_cart: CartData,
  prepare_checkout: CheckoutData,
};

const READ_ONLY: ReadonlySet<ToolName> = new Set([
  "search_products", "get_product", "compare_products", "get_cart",
]);

export interface McpOptions {
  service?: ShopperService;
  /** Execution backend; browser = Playwright storefront actions. */
  backend?: ShopperBackend;
  /** One cart session per server process; override via env in entrypoint. */
  sessionId?: string;
  /** Called with an AgentBench trace-v2 record after every tool call. */
  onTrace?: (trace: ShopperTrace) => void;
}

export function createShopperMcpServer(opts: McpOptions = {}): McpServer {
  const svc: ShopperBackend = opts.backend ?? opts.service ?? new ShopperService();
  const sessionId = opts.sessionId ?? "mcp-session";
  const server = new McpServer({ name: "shopperos", version: "0.3.0" });
  let callSeq = 0;

  for (const name of Object.keys(TOOL_DEFS) as ToolName[]) {
    const def = TOOL_DEFS[name];
    const inputShape = (def.input as z.ZodObject<any>).shape as Record<string, z.ZodTypeAny>;
    server.registerTool(
      name,
      {
        title: name,
        description: def.description,
        inputSchema: inputShape,
        outputSchema: {
          ok: z.boolean(),
          data: DATA_SCHEMA[name].optional(),
          error: ToolErrorOutput.shape.error.optional(),
        },
        annotations: {
          readOnlyHint: READ_ONLY.has(name),
          destructiveHint: name === "remove_from_cart",
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        const started = Date.now();
        const recorder = new TraceRecorder(
          `mcp-${++callSeq}`, `mcp:${name}`, "mcp", "shopperos-mcp", svc.backendName,
        );
        svc.drainObservations?.(sessionId);
        const reliable = await executeToolReliable(svc, sessionId, name, args ?? {});
        const out = reliable.result as {
          ok: boolean;
          data?: { verified?: boolean; verification?: string; cart?: { items: Array<{ productId: string; quantity: number }> } };
          error?: { category: string; message: string; retryable: boolean };
        };
        const cartOutcome = out.data?.cart?.items.length
          ? "cart:" + out.data.cart.items.map((i) => `${i.productId}x${i.quantity}`).join(",")
          : "cart:empty";
        const observations = svc.drainObservations?.(sessionId) ?? [];
        recorder.record({
          tool: name, backend: svc.backendName,
          ...(observations.length ? { observations } : {}),
          args: (args ?? {}) as Record<string, unknown>,
          result: out,
          ok: out.ok,
          ...(out.data?.verification ? { verification: out.data.verification } : {}),
          ...(out.error ? { failureCategory: out.error.category } : {}),
          retries: reliable.attempts - 1,
          startedAt: new Date(started).toISOString(),
          durationMs: Date.now() - started,
        });
        opts.onTrace?.(recorder.finish({
          expectedOutcome: cartOutcome,
          actualOutcome: out.ok ? cartOutcome : `error:${out.error?.category ?? "tool_error"}`,
          status: out.ok ? "ok" : "error",
          ...(out.error ? { failureCategory: out.error.category } : {}),
        }));
        return {
          content: [{ type: "text" as const, text: JSON.stringify(out) }],
          structuredContent: out as Record<string, unknown>,
          ...(out.ok ? {} : { isError: true }),
        };
      },
    );
  }
  return server;
}
