import { NextResponse } from "next/server";
export const runtime = "nodejs";
export async function GET() {
  return NextResponse.json({
    ok: true, service: "shopperos", version: "0.6.0",
    mode: process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY ? "real-model" : "scripted-mock",
    catalog: "fixture (36 products)", cartStore: "in-memory",
  });
}
