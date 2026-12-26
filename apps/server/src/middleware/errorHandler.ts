import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { ZodError } from 'zod';
import { AppError, buildErrorResponse } from '../utils/errors.js';
import { getRequestId } from './requestId.js';

interface SyntaxErrorWithStatus extends SyntaxError {
  status?: number;
  type?: string;
}

interface DatabaseLikeError {
  code?: string;
  message?: string;
}

function isMalformedJsonError(err: unknown): err is SyntaxErrorWithStatus {
  if (!(err instanceof SyntaxError)) return false;
  const candidate = err as SyntaxErrorWithStatus;
  return candidate.status === 400 && candidate.type === 'entity.parse.failed';
}

function getDatabaseErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  const code = (err as DatabaseLikeError).code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

export function createErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const requestId = getRequestId(req);

    if (err instanceof AppError && err.isOperational) {
      res.status(err.statusCode).json(
        buildErrorResponse({
          code: err.code,
          message: err.message,
          requestId,
          details: err.details,
        }),
      );
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json(
        buildErrorResponse({
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          requestId,
          details: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        }),
      );
      return;
    }

    if (isMalformedJsonError(err)) {
      res.status(400).json(
        buildErrorResponse({
          code: 'INVALID_JSON',
          message: 'Request body must be valid JSON',
          requestId,
        }),
      );
      return;
    }

    if (
      typeof err === 'object' &&
      err !== null &&
      'type' in err &&
      (err as { type?: unknown }).type === 'entity.too.large'
    ) {
      res.status(413).json(
        buildErrorResponse({
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds the allowed size limit',
          requestId,
        }),
      );
      return;
    }

    const dbCode = getDatabaseErrorCode(err);
    if (dbCode && (dbCode.startsWith('PGRST') || /^[0-9A-Z]{5}$/.test(dbCode))) {
      // Log sanitized DB error code only — never leak raw SQL, tokens, or secrets to clients.
      logger.error(
        { requestId, dbCode, path: req.path, method: req.method },
        'Database request error',
      );

      if (dbCode === 'PGRST202' || dbCode === '42883') {
        res.status(503).json(
          buildErrorResponse({
            code: 'DATABASE_MIGRATION_MISSING',
            message:
              'A required database function is missing. Ensure all SQL migrations are applied.',
            requestId,
          }),
        );
        return;
      }

      if (dbCode === '23505') {
        res.status(409).json(
          buildErrorResponse({
            code: 'RESOURCE_CONFLICT',
            message: 'A conflicting record already exists',
            requestId,
          }),
        );
        return;
      }

      if (dbCode === '22P02') {
        res.status(400).json(
          buildErrorResponse({
            code: 'INVALID_IDENTIFIER',
            message: 'One or more supplied identifiers have an invalid format',
            requestId,
          }),
        );
        return;
      }

      res.status(500).json(
        buildErrorResponse({
          code: 'DATABASE_ERROR',
          message: 'A database error occurred while processing the request',
          requestId,
        }),
      );
      return;
    }

    // Never expose stack traces, internal messages, or secrets to clients.
    logger.error({ err, requestId }, 'Unhandled request error');

    res.status(500).json(
      buildErrorResponse({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        requestId,
      }),
    );
  };
}
