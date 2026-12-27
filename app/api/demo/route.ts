import { NextResponse } from "next/server";
import { failureDemo } from "../../../src/web/planner";
import { resolveSession, checkRateLimit } from "../../../src/web/session";

export const runtime = "nodejs";
export async function POST(req: Request) {
  await req.json().catch(() => null);
  const { sessionId, setCookie } = resolveSession(req);
  const headers: Record<string, string> = setCookie ? { "set-cookie": setCookie } : {};
  if (!checkRateLimit(sessionId))
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  return NextResponse.json(await failureDemo(sessionId), { headers });
}
