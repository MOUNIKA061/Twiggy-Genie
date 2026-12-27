import { AppError } from '../utils/errors.js';

export interface ClassifiedGenieError {
  code: string;
  message: string;
  /** Whether retrying the same provider may succeed. */
  retryable: boolean;
  /** Whether switching to another configured provider is allowed when no mutation occurred. */
  failoverEligible: boolean;
  /** Client-facing flag: true when retrying the turn later may succeed. */
  recoverable: boolean;
  statusCode: number;
}

/**
 * Provider error codes eligible for cross-provider failover on read-only turns.
 * Business guardrails, user auth errors, confirmations, and dietary/allergen
 * conflicts are intentionally excluded.
 */
export const FAILOVER_ELIGIBLE_ERROR_CODES = new Set<string>([
  'AI_AUTH_INVALID',
  'AI_RATE_LIMITED',
  'AI_QUOTA_EXCEEDED',
  'AI_TIMEOUT',
  'AI_PROVIDER_ERROR',
  'AI_MODEL_UNAVAILABLE',
]);

export function extractRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const headers = (err as { responseHeaders?: Record<string, string> }).responseHeaders;
  const raw = headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (!raw) return null;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0 && secs <= 60) {
    return Math.round(secs * 1000);
  }
  return null;
}

export function classifyAiProviderError(err: unknown): ClassifiedGenieError {
  if (err instanceof AppError) {
    return {
      code: err.code,
      message: err.message,
      retryable: false,
      failoverEligible: false,
      recoverable: err.statusCode < 500,
      statusCode: err.statusCode,
    };
  }

  const rawMsg =
    err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unexpected AI error';
  const lower = rawMsg.toLowerCase();

  if (
    lower.includes('api key') ||
    lower.includes('api_key') ||
    lower.includes('unauthorized') ||
    lower.includes('401')
  ) {
    return {
      code: 'AI_AUTH_INVALID',
      message:
        'Genie could not reach an AI provider right now. Please try again, or check your cart before retrying an order action.',
      // Permanent for the failing provider (never retry the same invalid key),
      // eligible to fail over to a separately configured provider on read-only turns,
      // and not recoverable by blindly retrying when all providers fail.
      retryable: false,
      failoverEligible: true,
      recoverable: false,
      statusCode: 503,
    };
  }

  if (lower.includes('quota') || lower.includes('insufficient') || lower.includes('billing')) {
    return {
      code: 'AI_QUOTA_EXCEEDED',
      message: 'AI provider quota has been exhausted. Please try again later or check billing.',
      retryable: false,
      failoverEligible: true,
      recoverable: true,
      statusCode: 429,
    };
  }

  if (
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('429')
  ) {
    return {
      code: 'AI_RATE_LIMITED',
      message: 'Genie is temporarily rate-limited by the AI provider. Please retry shortly.',
      retryable: true,
      failoverEligible: true,
      recoverable: true,
      statusCode: 429,
    };
  }

  if (
    lower.includes('model') &&
    (lower.includes('not found') || lower.includes('unavailable') || lower.includes('404'))
  ) {
    return {
      code: 'AI_MODEL_UNAVAILABLE',
      message: 'Configured AI model is unavailable. Verify model configuration on the server.',
      retryable: false,
      failoverEligible: true,
      recoverable: false,
      statusCode: 503,
    };
  }

  if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out')) {
    return {
      code: 'AI_TIMEOUT',
      message:
        'Genie request timed out before finishing. Check your cart or orders before retrying.',
      retryable: true,
      failoverEligible: true,
      recoverable: true,
      statusCode: 504,
    };
  }

  return {
    code: 'AI_PROVIDER_ERROR',
    message: 'Genie could not complete this request due to an AI provider error.',
    retryable: true,
    failoverEligible: true,
    recoverable: true,
    statusCode: 502,
  };
}
