import { NextResponse } from "next/server";
import { z } from "zod";
import { chat } from "../../../src/web/planner";

export const runtime = "nodejs";
const Body = z.object({
  message: z.string().min(1).max(500),
  sessionId: z.string().min(1).max(128),
  lastProductIds: z.array(z.string().max(64)).max(8).optional(),
});
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  try {
    return NextResponse.json(await chat(parsed.data));
  } catch {
    return NextResponse.json({ error: "agent_error", message: "Agent failed; cart state was not claimed changed." }, { status: 502 });
  }
}
