import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { LanguageModel } from 'ai';
import { isGeminiConfigured, type EnvConfig } from '../config/env.js';
import { AppError } from '../utils/errors.js';

/**
 * Verified published standard Gemini pricing (USD per 1M tokens) as of 2026-12.
 * Models absent from this table report token counts with estimated_cost_usd: null
 * rather than fabricating estimates.
 */
const VERIFIED_MODEL_PRICING_PER_1M_USD: Record<
  string,
  { inputUsd: number; outputUsd: number; sourceNote: string }
> = {
  'gemini-3.5-flash-lite': {
    inputUsd: 0.3,
    outputUsd: 2.5,
    sourceNote: 'Gemini 3.5 Flash-Lite standard rate ($0.30/1M in, $2.50/1M out).',
  },
  'gemini-2.5-flash': {
    inputUsd: 0.3,
    outputUsd: 2.5,
    sourceNote: 'Gemini 2.5 Flash standard rate ($0.30/1M in, $2.50/1M out).',
  },
};

export function createGeminiModel(env: EnvConfig): {
  model: LanguageModel;
  modelName: string;
} {
  if (!isGeminiConfigured(env) || !env.GEMINI_API_KEY || !env.GEMINI_MODEL) {
    throw new AppError({
      statusCode: 503,
      code: 'AI_NOT_CONFIGURED',
      message:
        'Genie AI is not configured on this server (GEMINI_API_KEY and GEMINI_MODEL are required). Manual browsing, REST API, and MCP endpoints remain available.',
    });
  }

  const googleProvider = createGoogleGenerativeAI({
    apiKey: env.GEMINI_API_KEY,
  });

  return {
    model: googleProvider(env.GEMINI_MODEL),
    modelName: env.GEMINI_MODEL,
  };
}

export function estimateModelCostUsd(
  modelName: string | null,
  inputTokens: number | null,
  outputTokens: number | null,
): { costUsd: number | null; pricingNote: string } {
  if (!modelName) {
    return { costUsd: null, pricingNote: 'Model identifier unavailable.' };
  }
  const pricing = VERIFIED_MODEL_PRICING_PER_1M_USD[modelName];
  if (!pricing) {
    return {
      costUsd: null,
      pricingNote: `No verified pricing entry configured for ${modelName}; token counts reported without cost estimate.`,
    };
  }
  if (inputTokens === null || outputTokens === null) {
    return {
      costUsd: null,
      pricingNote: `${pricing.sourceNote} Token usage unavailable for this turn.`,
    };
  }
  const usd =
    (inputTokens / 1_000_000) * pricing.inputUsd + (outputTokens / 1_000_000) * pricing.outputUsd;
  return {
    costUsd: Math.round(usd * 1_000_000) / 1_000_000,
    pricingNote: pricing.sourceNote,
  };
}
