import { anthropic } from "@ai-sdk/anthropic";
import { openai } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

/** Real model from env only. No hardcoded keys. Mock model used in tests. */
export function modelFromEnv(env: NodeJS.ProcessEnv = process.env): {
  model: LanguageModel; provider: string; modelId: string;
} {
  const provider = (env.SHOPPER_PROVIDER ?? "anthropic").toLowerCase();
  if (provider === "anthropic") {
    if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY not set");
    const modelId = env.SHOPPER_MODEL ?? "claude-sonnet-4-5";
    return { model: anthropic(modelId), provider, modelId };
  }
  if (provider === "openai") {
    if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY not set");
    const modelId = env.SHOPPER_MODEL ?? "gpt-4o-mini";
    return { model: openai(modelId), provider, modelId };
  }
  throw new Error(`Unknown SHOPPER_PROVIDER ${provider} (anthropic|openai)`);
}
