import type { Request, Response } from 'express';
import { buildErrorResponse } from '../utils/errors.js';
import { getRequestId } from './requestId.js';

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json(
    buildErrorResponse({
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.path} not found`,
      requestId: getRequestId(req),
    }),
  );
}
