import { AppError } from '../utils/errors.js';

export interface ClassifiedGenieError {
  code: string;
  message: string;
  recoverable: boolean;
  statusCode: number;
}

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
      recoverable: false,
      statusCode: 503,
    };
  }

  if (lower.includes('quota') || lower.includes('insufficient') || lower.includes('billing')) {
    return {
      code: 'AI_QUOTA_EXCEEDED',
      message: 'AI provider quota has been exhausted. Please try again later or check billing.',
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
      recoverable: false,
      statusCode: 503,
    };
  }

  if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out')) {
    return {
      code: 'AI_TIMEOUT',
      message:
        'Genie request timed out before finishing. Check your cart or orders before retrying.',
      recoverable: true,
      statusCode: 504,
    };
  }

  return {
    code: 'AI_PROVIDER_ERROR',
    message: 'Genie could not complete this request due to an AI provider error.',
    recoverable: true,
    statusCode: 502,
  };
}
