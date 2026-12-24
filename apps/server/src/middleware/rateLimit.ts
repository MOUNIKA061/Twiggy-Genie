import { rateLimit } from 'express-rate-limit';
import type { Request, Response } from 'express';
import { buildErrorResponse } from '../utils/errors.js';
import { getRequestId } from './requestId.js';

export interface RateLimiterOptions {
  windowMs: number;
  limit: number;
}

export function createRateLimiter(options: RateLimiterOptions) {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req: Request, res: Response) => {
      res.status(429).json(
        buildErrorResponse({
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests. Please try again later.',
          requestId: getRequestId(req),
        }),
      );
    },
  });
}
