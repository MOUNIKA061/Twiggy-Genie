import type { SupabaseClient } from '@supabase/supabase-js';
import { CreateMcpTokenRequestSchema } from '@twiggy/shared';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { EnvConfig } from '../config/env.js';
import { createAdminSupabaseClient, isSupabaseAdminConfigured } from '../db/supabase.js';
import { getRequestId } from '../middleware/requestId.js';
import { createMcpToken, listMcpTokens, revokeMcpToken } from '../services/mcpToken.service.js';
import { AppError, buildSuccessResponse } from '../utils/errors.js';

const TokenIdParamSchema = z.string().uuid('Token ID must be a valid UUID');

export interface McpTokenControllerOptions {
  env: EnvConfig;
  getAdminClient?: () => SupabaseClient;
}

export function createMcpTokenController(options: McpTokenControllerOptions) {
  const resolveAdminClient = (): SupabaseClient => {
    if (options.getAdminClient) return options.getAdminClient();
    if (!isSupabaseAdminConfigured(options.env)) {
      throw new AppError({
        statusCode: 503,
        code: 'MCP_TOKENS_UNAVAILABLE',
        message: 'Server database credentials are not configured for MCP token management',
      });
    }
    return createAdminSupabaseClient(options.env);
  };

  return {
    async create(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }

        const parsed = CreateMcpTokenRequestSchema.parse(req.body ?? {});
        const result = await createMcpToken(resolveAdminClient(), req.auth.userId, parsed);
        res.status(201).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async list(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }

        const result = await listMcpTokens(resolveAdminClient(), req.auth.userId);
        res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async revoke(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }

        const tokenId = TokenIdParamSchema.parse(req.params.id);
        const result = await revokeMcpToken(resolveAdminClient(), req.auth.userId, tokenId);
        res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },
  };
}
