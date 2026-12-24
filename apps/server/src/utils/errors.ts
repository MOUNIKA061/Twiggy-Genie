import type { ApiErrorResponse, ApiSuccessResponse } from '@twiggy/shared';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isOperational: boolean;
  public readonly details?: unknown;

  constructor(options: {
    statusCode: number;
    code: string;
    message: string;
    isOperational?: boolean;
    details?: unknown;
  }) {
    super(options.message);
    this.name = 'AppError';
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.isOperational = options.isOperational ?? true;
    this.details = options.details;
  }
}

export function buildSuccessResponse<T>(data: T, requestId?: string): ApiSuccessResponse<T> {
  const base: ApiSuccessResponse<T> = {
    success: true,
    data,
    timestamp: new Date().toISOString(),
  };

  if (requestId) {
    base.requestId = requestId;
  }

  return base;
}

export function buildErrorResponse(options: {
  code: string;
  message: string;
  requestId?: string;
  details?: unknown;
}): ApiErrorResponse {
  const error: ApiErrorResponse['error'] = {
    code: options.code,
    message: options.message,
  };

  if (options.details !== undefined) {
    error.details = options.details;
  }

  const response: ApiErrorResponse = {
    success: false,
    error,
    timestamp: new Date().toISOString(),
  };

  if (options.requestId) {
    response.requestId = options.requestId;
  }

  return response;
}
