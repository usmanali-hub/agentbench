import { NextResponse } from "next/server";
import { backendName } from "../../../src/web/planner";
import { hasProviderKey } from "../../../src/shopper/provider";

export const runtime = "nodejs";
export async function GET() {
  return NextResponse.json({
    ok: true, service: "shopperos", version: "0.7.0",
    mode: hasProviderKey() && process.env.SHOPPER_MOCK !== "1" ? "real-model" : "scripted-mock",
    backend: backendName(),
    catalog: "fixture (36 products)", cartStore: "in-memory",
    deployment: "local/demo only; signed-cookie session ownership + rate limits, no production auth",
  });
}
