import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";

export const runtime = "nodejs";
export async function GET() {
  const root = process.cwd();
  const [latest, baseline] = await Promise.all([
    readFile(path.join(root, "eval/results/latest.json"), "utf8").then(JSON.parse),
    readFile(path.join(root, "eval/baseline.json"), "utf8").then(JSON.parse),
  ]);
  return NextResponse.json({
    source: "eval/results/latest.json + eval/baseline.json (actual benchmark execution, scripted-mock model, fixture catalog)",
    latest, baseline,
  });
}
