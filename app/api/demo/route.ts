import { NextResponse } from "next/server";
import { z } from "zod";
import { failureDemo } from "../../../src/web/planner";
export const runtime = "nodejs";
const Body = z.object({ sessionId: z.string().min(1).max(128) });
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  return NextResponse.json(await failureDemo(parsed.data.sessionId));
}
