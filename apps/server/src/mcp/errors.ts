import type { CallToolResult } from '@modelcontextprotocol/server';
import type { McpToolErrorPayload } from '@twiggy/shared';
import { ZodError } from 'zod';
import { AppError } from '../utils/errors.js';

interface DatabaseLikeError {
  code?: string;
}

function getDatabaseErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  const code = (err as DatabaseLikeError).code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

/**
 * Normalizes known business, validation, and database errors into a sanitized
 * MCP tool error payload. Never leaks raw SQL, tokens, credentials, or stack traces.
 */
export function mapToolError(err: unknown, requestId?: string): McpToolErrorPayload {
  const base = requestId ? { request_id: requestId } : {};

  if (err instanceof AppError && err.isOperational) {
    return {
      code: err.code,
      message: err.message,
      ...base,
      ...(err.details !== undefined ? { details: err.details } : {}),
    };
  }

  if (err instanceof ZodError) {
    return {
      code: 'INVALID_ARGUMENTS',
      message: 'Tool arguments failed validation',
      ...base,
      details: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }

  const dbCode = getDatabaseErrorCode(err);
  if (dbCode && (dbCode.startsWith('PGRST') || /^[0-9A-Z]{5}$/.test(dbCode))) {
    if (dbCode === 'PGRST202' || dbCode === '42883') {
      return {
        code: 'DATABASE_MIGRATION_MISSING',
        message: 'A required database function is missing. Ensure all SQL migrations are applied.',
        ...base,
      };
    }

    if (dbCode === '22P02') {
      return {
        code: 'INVALID_IDENTIFIER',
        message: 'One or more supplied identifiers have an invalid format',
        ...base,
      };
    }

    return {
      code: 'DATABASE_ERROR',
      message: 'A database error occurred while processing the tool request',
      ...base,
    };
  }

  return {
    code: 'INTERNAL_TOOL_ERROR',
    message: 'An unexpected error occurred while executing this tool',
    ...base,
  };
}

export function buildToolSuccessResult<T extends Record<string, unknown>>(data: T): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data),
      },
    ],
    structuredContent: data,
  };
}

export function buildToolErrorResult(error: McpToolErrorPayload): CallToolResult {
  const payload: Record<string, unknown> = {
    error: error.code,
    message: error.message,
    ...(error.request_id ? { request_id: error.request_id } : {}),
    ...(error.details !== undefined ? { details: error.details } : {}),
  };

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload),
      },
    ],
    structuredContent: payload,
  };
}
