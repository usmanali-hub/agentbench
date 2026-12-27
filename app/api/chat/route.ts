import { NextResponse } from "next/server";
import { z } from "zod";
import { chat, backendName } from "../../../src/web/planner";
import { resolveSession, checkRateLimit, checkModelBudget } from "../../../src/web/session";
import { hasProviderKey, ProviderConfigError } from "../../../src/shopper/provider";

export const runtime = "nodejs";
// sessionId in body is accepted for compatibility but NEVER trusted;
// cart session comes only from the signed HttpOnly cookie.
const Body = z.object({
  message: z.string().min(1).max(500),
  sessionId: z.string().max(128).optional(),
  lastProductIds: z.array(z.string().max(64)).max(8).optional(),
  history: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(2000),
  })).max(24).optional(),
});
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  const { sessionId, setCookie } = resolveSession(req);
  const headers: Record<string, string> = setCookie ? { "set-cookie": setCookie } : {};
  if (!checkRateLimit(sessionId))
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  const realModel = hasProviderKey() && process.env.SHOPPER_MOCK !== "1";
  if (realModel && !checkModelBudget(sessionId))
    return NextResponse.json({ error: "model_budget_exceeded" }, { status: 429, headers });
  try {
    const result = await chat({ ...parsed.data, sessionId });
    return NextResponse.json({ ...result, backend: backendName() }, { headers });
  } catch (e) {
    if (e instanceof ProviderConfigError)
      return NextResponse.json({ error: "provider_config", message: e.message }, { status: 500, headers });
    return NextResponse.json(
      { error: "agent_error", message: "Agent failed; cart state was not claimed changed." },
      { status: 502, headers });
  }
}
