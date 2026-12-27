import { NextResponse } from "next/server";
import { z } from "zod";
import { cartAction } from "../../../src/web/planner";

export const runtime = "nodejs";
const Body = z.object({
  action: z.enum(["add", "remove", "checkout", "get"]),
  sessionId: z.string().min(1).max(128),
  productId: z.string().max(64).optional(),
  size: z.string().max(20).optional(),
  quantity: z.number().int().min(1).max(10).optional(),
  idempotencyKey: z.string().max(128).optional(),
});
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  return NextResponse.json(await cartAction(parsed.data));
}
export async function GET(req: Request) {
  const sessionId = new URL(req.url).searchParams.get("sessionId") ?? "default";
  return NextResponse.json(await cartAction({ action: "get", sessionId: sessionId.slice(0, 128) }));
}
