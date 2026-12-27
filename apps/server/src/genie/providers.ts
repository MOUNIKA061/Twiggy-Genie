import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';
import { isGeminiConfigured, isGroqConfigured, type EnvConfig } from '../config/env.js';
import { AppError } from '../utils/errors.js';

export type AiProviderId = 'gemini' | 'groq';

export interface ResolvedAiProvider {
  provider: AiProviderId;
  model: LanguageModel;
  modelName: string;
}

// Per-provider circuit breaker state (cooldown timestamps in ms).
const cooldownUntilByProvider = new Map<AiProviderId, number>();

export function resetProviderCircuitBreakers(): void {
  cooldownUntilByProvider.clear();
}

export function isProviderInCooldown(provider: AiProviderId, nowMs: number = Date.now()): boolean {
  const until = cooldownUntilByProvider.get(provider);
  return typeof until === 'number' && until > nowMs;
}

export function markProviderCooldown(
  provider: AiProviderId,
  cooldownMs: number,
  nowMs: number = Date.now(),
): void {
  cooldownUntilByProvider.set(provider, nowMs + Math.max(1000, cooldownMs));
}

export function buildProviderInstance(
  env: EnvConfig,
  provider: AiProviderId,
): ResolvedAiProvider | null {
  if (provider === 'gemini') {
    if (!isGeminiConfigured(env) || !env.GEMINI_API_KEY || !env.GEMINI_MODEL) return null;
    const google = createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY });
    return {
      provider: 'gemini',
      model: google(env.GEMINI_MODEL),
      modelName: env.GEMINI_MODEL,
    };
  }

  if (provider === 'groq') {
    if (!isGroqConfigured(env) || !env.GROQ_API_KEY || !env.GROQ_MODEL) return null;
    const groq = createGroq({ apiKey: env.GROQ_API_KEY });
    return {
      provider: 'groq',
      model: groq(env.GROQ_MODEL),
      modelName: env.GROQ_MODEL,
    };
  }

  return null;
}

/**
 * Returns the ordered list of usable AI providers honoring primary/fallback config
 * and active circuit-breaker cooldowns.
 */
export function resolveOrderedAiProviders(
  env: EnvConfig,
  nowMs: number = Date.now(),
  preferredProvider?: AiProviderId,
): ResolvedAiProvider[] {
  const primary = preferredProvider ?? env.AI_PRIMARY_PROVIDER;
  const desired: AiProviderId[] = [primary];
  const fallback = env.AI_FALLBACK_PROVIDER;
  if (fallback !== 'none' && fallback !== primary) {
    desired.push(fallback);
  }
  if (
    preferredProvider &&
    env.AI_PRIMARY_PROVIDER !== primary &&
    !desired.includes(env.AI_PRIMARY_PROVIDER)
  ) {
    desired.push(env.AI_PRIMARY_PROVIDER);
  }

  const configured = desired
    .map((id) => buildProviderInstance(env, id))
    .filter((p): p is ResolvedAiProvider => p !== null);

  if (configured.length === 0) {
    throw new AppError({
      statusCode: 503,
      code: 'AI_NOT_CONFIGURED',
      message:
        'No AI provider is configured on this server (GEMINI_API_KEY/GEMINI_MODEL or GROQ_API_KEY/GROQ_MODEL required). Manual browsing, REST API, and MCP remain available.',
    });
  }

  const healthy = configured.filter((p) => !isProviderInCooldown(p.provider, nowMs));
  // If every provider is in cooldown, still allow trying them in order rather than deadlocking.
  return healthy.length > 0 ? healthy : configured;
}

const FAILOVER_ELIGIBLE_CODES = new Set([
  // Credentials are scoped to one provider. A misconfigured primary must not
  // prevent a separately configured fallback from serving a read-only turn.
  'AI_AUTH_INVALID',
  'AI_RATE_LIMITED',
  'AI_QUOTA_EXCEEDED',
  'AI_TIMEOUT',
  'AI_PROVIDER_ERROR',
  'AI_MODEL_UNAVAILABLE',
]);

/**
 * Strictly limits failover to transient/provider failures — NEVER triggers
 * failover for business guardrails, auth/ownership errors, invalid confirmations,
 * dietary/allergen conflicts, or user cancellation.
 */
export function isFailoverEligibleErrorCode(code: string): boolean {
  return FAILOVER_ELIGIBLE_CODES.has(code);
}
