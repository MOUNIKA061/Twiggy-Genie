import type { SupabaseClient } from '@supabase/supabase-js';
import { ConversationApprovalRequestSchema, RenameConversationRequestSchema } from '@twiggy/shared';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { EnvConfig } from '../config/env.js';
import { createAdminSupabaseClient, isSupabaseAdminConfigured } from '../db/supabase.js';
import {
  handleTrustedOrderApproval,
  loadActivePendingApproval,
} from '../genie/approvalController.js';
import { extractLatestConfirmationId } from '../genie/conversationState.js';
import { getRequestId } from '../middleware/requestId.js';
import {
  deleteOwnedConversation,
  getOwnedConversation,
  listUserConversations,
  renameOwnedConversation,
} from '../services/conversation.service.js';
import { AppError, buildSuccessResponse } from '../utils/errors.js';
import type { GenieRouteDeps } from './chat.routes.js';

const UuidParamSchema = z.string().uuid('Conversation ID must be a valid UUID');

export function createConversationRouter(
  env: EnvConfig,
  logger: Logger,
  requireAuth: ReturnType<typeof import('../middleware/auth.js').createRequireAuth>,
  deps: GenieRouteDeps = {},
): Router {
  const router = Router();

  const resolveAdminClient = (): SupabaseClient => {
    if (deps.getAdminClient) return deps.getAdminClient();
    if (!isSupabaseAdminConfigured(env)) {
      throw new AppError({
        statusCode: 503,
        code: 'CONVERSATIONS_UNAVAILABLE',
        message: 'Server database credentials are not configured',
      });
    }
    return createAdminSupabaseClient(env);
  };

  // GET /api/conversations
  router.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.auth) {
        throw new AppError({
          statusCode: 401,
          code: 'AUTH_REQUIRED',
          message: 'Authentication required',
        });
      }
      const conversations = await listUserConversations(resolveAdminClient(), req.auth.userId);
      res.status(200).json(buildSuccessResponse({ conversations }, getRequestId(req)));
    } catch (error) {
      next(error);
    }
  });

  // GET /api/conversations/:id
  router.get('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.auth) {
        throw new AppError({
          statusCode: 401,
          code: 'AUTH_REQUIRED',
          message: 'Authentication required',
        });
      }
      const conversationId = UuidParamSchema.parse(req.params.id);
      const adminClient = resolveAdminClient();
      const detail = await getOwnedConversation(adminClient, req.auth.userId, conversationId);
      const latestConfId = extractLatestConfirmationId(detail.messages);
      const pendingApproval = await loadActivePendingApproval(
        adminClient,
        req.auth.userId,
        conversationId,
        latestConfId,
        env.HIGH_VALUE_ORDER_THRESHOLD,
        deps.now ? deps.now() : new Date(),
      );

      res.status(200).json(
        buildSuccessResponse(
          {
            ...detail,
            pending_approval: pendingApproval,
          },
          getRequestId(req),
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  // PATCH /api/conversations/:id
  router.patch('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.auth) {
        throw new AppError({
          statusCode: 401,
          code: 'AUTH_REQUIRED',
          message: 'Authentication required',
        });
      }
      const conversationId = UuidParamSchema.parse(req.params.id);
      const parsed = RenameConversationRequestSchema.parse(req.body ?? {});
      const conversation = await renameOwnedConversation(
        resolveAdminClient(),
        req.auth.userId,
        conversationId,
        parsed.title,
      );
      res.status(200).json(buildSuccessResponse({ conversation }, getRequestId(req)));
    } catch (error) {
      next(error);
    }
  });

  // DELETE /api/conversations/:id
  router.delete('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.auth) {
        throw new AppError({
          statusCode: 401,
          code: 'AUTH_REQUIRED',
          message: 'Authentication required',
        });
      }
      const conversationId = UuidParamSchema.parse(req.params.id);
      const result = await deleteOwnedConversation(
        resolveAdminClient(),
        req.auth.userId,
        conversationId,
      );
      res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
    } catch (error) {
      next(error);
    }
  });

  // POST /api/conversations/:id/approve — Trusted human checkout approval endpoint
  router.post(
    '/:id/approve',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const conversationId = UuidParamSchema.parse(req.params.id);
        const parsed = ConversationApprovalRequestSchema.parse(req.body ?? {});
        const result = await handleTrustedOrderApproval({
          env,
          adminClient: resolveAdminClient(),
          userId: req.auth.userId,
          conversationId,
          confirmationId: parsed.confirmation_id,
          action: parsed.action,
          logger,
          ...(deps.now ? { now: deps.now() } : {}),
          ...(deps.mcpEndpointUrl ? { mcpEndpointUrl: deps.mcpEndpointUrl } : {}),
          ...(deps.createMcpSession
            ? { createMcpSession: () => deps.createMcpSession!(req.auth!.userId) }
            : {}),
        });
        res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
