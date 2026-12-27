import {
  DEFAULT_CONFIRMATION_TTL_SECONDS,
  DEFAULT_EVAL_TOKEN_TTL_HOURS,
  DEFAULT_GENIE_MAX_OUTPUT_TOKENS,
  DEFAULT_GENIE_MAX_STEPS,
  DEFAULT_GENIE_REQUEST_TIMEOUT_MS,
  DEFAULT_HIGH_VALUE_ORDER_THRESHOLD_INR,
  DEFAULT_MCP_TOKEN_TTL_DAYS,
} from '@twiggy/shared';
import { z } from 'zod';

const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().url().optional(),
);

/**
 * Browser Origin values never include a path, query, fragment, credentials, or
 * a wildcard. Store the normalized URL origin so CORS comparisons are exact.
 */
function normalizeConfiguredOrigin(value: string): string | null {
  if (value.includes('*')) return null;
  try {
    const parsed = new URL(value);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

const exactOrigin = z
  .string()
  .trim()
  .min(1)
  .transform((value, context) => {
    const origin = normalizeConfiguredOrigin(value);
    if (!origin) {
      context.addIssue({
        code: 'custom',
        message: 'must be an exact http(s) origin without a path or wildcard',
      });
      return z.NEVER;
    }
    return origin;
  });

const additionalAllowedOrigins = z
  .preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .string()
      .transform((value, context) => {
        const origins: string[] = [];
        for (const candidate of value.split(',')) {
          const parsed = exactOrigin.safeParse(candidate);
          if (!parsed.success) {
            context.addIssue({
              code: 'custom',
              message: 'must be a comma-separated list of exact http(s) origins',
            });
            return z.NEVER;
          }
          origins.push(parsed.data);
        }
        return [...new Set(origins)];
      })
      .optional(),
  )
  .transform((origins) => origins ?? []);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  FRONTEND_URL: exactOrigin.default('http://localhost:5173'),
  ADDITIONAL_ALLOWED_ORIGINS: additionalAllowedOrigins,
  PUBLIC_BACKEND_URL: z.string().trim().url().default('http://localhost:4000'),

  SUPABASE_URL: optionalUrl,
  SUPABASE_PUBLISHABLE_KEY: optionalString,
  SUPABASE_SECRET_KEY: optionalString,

  GEMINI_API_KEY: optionalString,
  GEMINI_MODEL: optionalString,
  GROQ_API_KEY: optionalString,
  GROQ_MODEL: optionalString,
  AI_PRIMARY_PROVIDER: z.enum(['gemini', 'groq']).default('gemini'),
  AI_FALLBACK_PROVIDER: z.enum(['gemini', 'groq', 'none']).default('groq'),
  AI_PROVIDER_COOLDOWN_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),
  ORDER_SIM_MODE: z.enum(['normal', 'demo']).default('demo'),
  ORDER_SIM_TIME_MULTIPLIER: z.coerce.number().finite().min(1).max(60).default(1),
  // Keep false until forward-only migration 20261226200000_multi_restaurant_checkout.sql is applied.
  MULTI_RESTAURANT_CART: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  GENIE_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(DEFAULT_GENIE_MAX_STEPS),
  GENIE_REQUEST_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(180_000)
    .default(DEFAULT_GENIE_REQUEST_TIMEOUT_MS),
  GENIE_MAX_OUTPUT_TOKENS: z.coerce
    .number()
    .int()
    .min(256)
    .max(8192)
    .default(DEFAULT_GENIE_MAX_OUTPUT_TOKENS),

  CONFIRMATION_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(30)
    .max(3600)
    .default(DEFAULT_CONFIRMATION_TTL_SECONDS),
  HIGH_VALUE_ORDER_THRESHOLD: z.coerce
    .number()
    .int()
    .min(100)
    .max(100000)
    .default(DEFAULT_HIGH_VALUE_ORDER_THRESHOLD_INR),

  MCP_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(DEFAULT_MCP_TOKEN_TTL_DAYS),
  EVAL_TOKEN_TTL_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(168)
    .default(DEFAULT_EVAL_TOKEN_TTL_HOURS),
  MCP_ALLOWED_ORIGINS: optionalString,
  MCP_ALLOWED_HOSTS: optionalString,

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(120),
  EVAL_RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(15 * 60_000),
  EVAL_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(30),
});

export type EnvConfig = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  public readonly issues: ReadonlyArray<{ path: string; message: string }>;

  constructor(issues: ReadonlyArray<{ path: string; message: string }>) {
    const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
    super(`Invalid environment configuration: ${summary}`);
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

/**
 * Validates runtime environment variables without echoing raw values so secrets
 * can never leak through startup errors.
 */
export function parseEnv(rawEnv: Record<string, string | undefined>): EnvConfig {
  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      path: issue.path.join('.') || 'env',
      message: issue.message,
    }));
    throw new EnvValidationError(issues);
  }

  return result.data;
}

export function isSupabaseConfigured(env: EnvConfig): boolean {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_PUBLISHABLE_KEY);
}

export function isGeminiConfigured(env: EnvConfig): boolean {
  return Boolean(env.GEMINI_API_KEY && env.GEMINI_MODEL);
}

export function isGroqConfigured(env: EnvConfig): boolean {
  return Boolean(env.GROQ_API_KEY && env.GROQ_MODEL);
}

export function isAnyAiProviderConfigured(env: EnvConfig): boolean {
  return isGeminiConfigured(env) || isGroqConfigured(env);
}
