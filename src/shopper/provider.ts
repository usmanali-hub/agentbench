import { anthropic } from "@ai-sdk/anthropic";
import { openai } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

/**
 * Real model from env only. No hardcoded keys.
 * Explicit SHOPPER_PROVIDER wins and its key must exist; otherwise infer
 * from whichever key is set (OpenAI-only selects OpenAI). Missing or
 * conflicting config is a clear error, never silent mock fallback.
 */
export class ProviderConfigError extends Error {
  category = "provider_config";
  constructor(message: string) { super(message); this.name = "ProviderConfigError"; }
}
const defaultModel = (p: string) => (p === "openai" ? "gpt-4o-mini" : "claude-sonnet-4-5");

export function resolveProvider(env: Record<string, string | undefined> = process.env): {
  provider: "anthropic" | "openai"; modelId: string;
} {
  const explicit = env.SHOPPER_PROVIDER?.trim().toLowerCase();
  const hasAnthropic = Boolean(env.ANTHROPIC_API_KEY);
  const hasOpenAI = Boolean(env.OPENAI_API_KEY);
  if (explicit) {
    if (explicit !== "anthropic" && explicit !== "openai")
      throw new ProviderConfigError(`Unknown SHOPPER_PROVIDER ${explicit} (anthropic|openai)`);
    if (explicit === "anthropic" && !hasAnthropic)
      throw new ProviderConfigError("SHOPPER_PROVIDER=anthropic but ANTHROPIC_API_KEY not set");
    if (explicit === "openai" && !hasOpenAI)
      throw new ProviderConfigError("SHOPPER_PROVIDER=openai but OPENAI_API_KEY not set");
    return { provider: explicit, modelId: env.SHOPPER_MODEL ?? defaultModel(explicit) };
  }
  if (hasAnthropic && hasOpenAI)
    throw new ProviderConfigError("Both ANTHROPIC_API_KEY and OPENAI_API_KEY set; set SHOPPER_PROVIDER to choose one");
  if (hasOpenAI) return { provider: "openai", modelId: env.SHOPPER_MODEL ?? defaultModel("openai") };
  if (hasAnthropic) return { provider: "anthropic", modelId: env.SHOPPER_MODEL ?? defaultModel("anthropic") };
  throw new ProviderConfigError("No ANTHROPIC_API_KEY or OPENAI_API_KEY set (real-model mode unavailable)");
}

export function modelFromEnv(env: Record<string, string | undefined> = process.env): {
  model: LanguageModel; provider: string; modelId: string;
} {
  const { provider, modelId } = resolveProvider(env);
  return { model: provider === "openai" ? openai(modelId) : anthropic(modelId), provider, modelId };
}

export function hasProviderKey(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY);
}

/**
 * Cost estimate from provider-reported tokens. Only models with a list
 * price here get an estimate; else unavailable/0, never fabricated.
 * USD per 1M tokens input/output.
 */
const PRICING: Record<string, { input: number; output: number }> = {
  "claude-sonnet-4-5": { input: 3, output: 15 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
};
export function estimateCostUsd(
  provider: string, modelId: string, inputTokens?: number, outputTokens?: number,
): { costUsd: number; costKind: "estimated" | "unavailable" | "mock_zero" } {
  if (provider === "mock") return { costUsd: 0, costKind: "mock_zero" };
  const price = PRICING[modelId];
  if (!price || inputTokens === undefined || outputTokens === undefined)
    return { costUsd: 0, costKind: "unavailable" };
  return { costUsd: (inputTokens * price.input + outputTokens * price.output) / 1_000_000, costKind: "estimated" };
}
