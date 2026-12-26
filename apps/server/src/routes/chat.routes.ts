import type { SupabaseClient } from '@supabase/supabase-js';
import { ChatRequestSchema } from '@twiggy/shared';
import type { LanguageModel } from 'ai';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from 'pino';
import { isAnyAiProviderConfigured, type EnvConfig } from '../config/env.js';
import { createAdminSupabaseClient, isSupabaseAdminConfigured } from '../db/supabase.js';
import { runGenieTurn } from '../genie/agent.js';
import type { GenieMcpSession } from '../genie/mcpClient.js';
import type { AiProviderId, ResolvedAiProvider } from '../genie/providers.js';
import { createGenieStreamWriter } from '../genie/stream.js';
import { AppError } from '../utils/errors.js';

export interface GenieRouteDeps {
  getAdminClient?: () => SupabaseClient;
  modelOverride?: LanguageModel;
  modelNameOverride?: string;
  providersOverride?: ResolvedAiProvider[];
  mcpEndpointUrl?: string;
  createMcpSession?: (userId: string) => Promise<GenieMcpSession>;
  now?: () => Date;
}

export function createChatRouter(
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
        code: 'GENIE_UNAVAILABLE',
        message: 'Server database credentials are not configured',
      });
    }
    return createAdminSupabaseClient(env);
  };

  // POST /api/chat — Authenticated SSE streaming Genie agent turn
  router.post('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.auth) {
        throw new AppError({
          statusCode: 401,
          code: 'AUTH_REQUIRED',
          message: 'Authentication required',
        });
      }

      if (!deps.modelOverride && !deps.providersOverride && !isAnyAiProviderConfigured(env)) {
        throw new AppError({
          statusCode: 503,
          code: 'AI_NOT_CONFIGURED',
          message:
            'No AI provider is configured on this server (GEMINI_API_KEY/GEMINI_MODEL or GROQ_API_KEY/GROQ_MODEL required). Manual browsing, REST API, and MCP endpoints remain available.',
        });
      }

      const parsed = ChatRequestSchema.parse(req.body ?? {});
      const adminClient = resolveAdminClient();

      // Open SSE stream only after authentication, AI config, and validation pass.
      const stream = createGenieStreamWriter(res);
      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const devProviderHeader =
        env.NODE_ENV !== 'production' ? req.header('x-twiggy-ai-provider') : undefined;
      const preferredProvider: AiProviderId | undefined =
        devProviderHeader === 'gemini' || devProviderHeader === 'groq'
          ? devProviderHeader
          : undefined;

      await runGenieTurn({
        env,
        adminClient,
        userId: req.auth.userId,
        ...(parsed.conversation_id ? { conversationId: parsed.conversation_id } : {}),
        ...(parsed.turn_id ? { turnId: parsed.turn_id } : {}),
        userMessage: parsed.message,
        logger,
        emit: (event) => stream.send(event),
        abortSignal: abortController.signal,
        ...(deps.modelOverride ? { modelOverride: deps.modelOverride } : {}),
        ...(deps.modelNameOverride ? { modelNameOverride: deps.modelNameOverride } : {}),
        ...(deps.providersOverride ? { providersOverride: deps.providersOverride } : {}),
        ...(preferredProvider ? { preferredProvider } : {}),
        ...(deps.mcpEndpointUrl ? { mcpEndpointUrl: deps.mcpEndpointUrl } : {}),
        ...(deps.createMcpSession
          ? { createMcpSession: () => deps.createMcpSession!(req.auth!.userId) }
          : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });

      stream.close();
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      next(error);
    }
  });

  return router;
}
