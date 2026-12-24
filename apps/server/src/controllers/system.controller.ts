import type { Request, Response } from 'express';
import type { EnvConfig } from '../config/env.js';
import { getRequestId } from '../middleware/requestId.js';
import {
  getHealthStatus,
  getReadinessStatus,
  getServiceStatus,
} from '../services/system.service.js';
import { buildSuccessResponse } from '../utils/errors.js';

export function createSystemController(env: EnvConfig) {
  return {
    health(req: Request, res: Response): void {
      res.status(200).json(buildSuccessResponse(getHealthStatus(), getRequestId(req)));
    },

    async ready(req: Request, res: Response): Promise<void> {
      const readiness = await getReadinessStatus(env);
      const statusCode = readiness.ready ? 200 : 503;
      res.status(statusCode).json(buildSuccessResponse(readiness, getRequestId(req)));
    },

    status(req: Request, res: Response): void {
      res.status(200).json(buildSuccessResponse(getServiceStatus(env), getRequestId(req)));
    },
  };
}
