import type { SupabaseClient } from '@supabase/supabase-js';
import { EvalTokenRequestSchema } from '@twiggy/shared';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { createAdminSupabaseClient, isSupabaseAdminConfigured } from '../db/supabase.js';
import {
  createSupabaseEvalUserProvisioner,
  issueEvaluationToken,
  type EvalUserProvisioner,
} from '../services/evalAuth.service.js';
import { AppError } from '../utils/errors.js';

export interface EvalControllerOptions {
  env: EnvConfig;
  logger: Logger;
  getAdminClient?: () => SupabaseClient;
  getProvisioner?: (adminClient: SupabaseClient) => EvalUserProvisioner;
}

export function createEvalController(options: EvalControllerOptions) {
  return {
    /**
     * Public competition evaluation contract:
     * POST /api/eval/token -> { "token": "<raw-mcp-token>" }
     */
    async issueToken(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const parsed = EvalTokenRequestSchema.parse(req.body ?? {});

        let adminClient: SupabaseClient;
        if (options.getAdminClient) {
          adminClient = options.getAdminClient();
        } else if (isSupabaseAdminConfigured(options.env)) {
          adminClient = createAdminSupabaseClient(options.env);
        } else {
          throw new AppError({
            statusCode: 503,
            code: 'EVAL_AUTH_UNAVAILABLE',
            message: 'Evaluation token provisioning is not configured',
          });
        }

        const provisioner = options.getProvisioner
          ? options.getProvisioner(adminClient)
          : createSupabaseEvalUserProvisioner(adminClient);

        const result = await issueEvaluationToken({
          adminClient,
          provisioner,
          request: parsed,
          ttlHours: options.env.EVAL_TOKEN_TTL_HOURS,
          logger: options.logger,
        });

        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  };
}
