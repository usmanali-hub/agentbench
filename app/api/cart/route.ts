import { NextResponse } from "next/server";
import { z } from "zod";
import { cartAction } from "../../../src/web/planner";
import { resolveSession, checkRateLimit } from "../../../src/web/session";

export const runtime = "nodejs";
// Body/query sessionId never trusted; signed cookie owns the cart.
const Body = z.object({
  action: z.enum(["add", "remove", "checkout", "get"]),
  sessionId: z.string().max(128).optional(),
  productId: z.string().max(64).optional(),
  size: z.string().max(20).optional(),
  quantity: z.number().int().min(1).max(10).optional(),
  idempotencyKey: z.string().max(128).optional(),
});
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  const { sessionId, setCookie } = resolveSession(req);
  const headers: Record<string, string> = setCookie ? { "set-cookie": setCookie } : {};
  if (!checkRateLimit(sessionId))
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  return NextResponse.json(await cartAction({ ...parsed.data, sessionId }), { headers });
}
export async function GET(req: Request) {
  const { sessionId, setCookie } = resolveSession(req);
  const headers: Record<string, string> = setCookie ? { "set-cookie": setCookie } : {};
  return NextResponse.json(await cartAction({ action: "get", sessionId }), { headers });
}
