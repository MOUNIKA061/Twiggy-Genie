import type { SupabaseClient } from '@supabase/supabase-js';
import { API_PATHS } from '@twiggy/shared';
import { Router } from 'express';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { createEvalController } from '../controllers/eval.controller.js';
import { createMcpTokenController } from '../controllers/mcpToken.controller.js';
import { createProfileController } from '../controllers/profile.controller.js';
import { createSystemController } from '../controllers/system.controller.js';
import { createRequireAuth, type SupabaseJwtVerifier } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import type { EvalUserProvisioner } from '../services/evalAuth.service.js';

export interface RouteDependencies {
  verifyJwt?: SupabaseJwtVerifier;
  createUserClient?: (accessToken: string) => SupabaseClient;
  getAdminClient?: () => SupabaseClient;
  getEvalProvisioner?: (adminClient: SupabaseClient) => EvalUserProvisioner;
}

export function createRoutes(env: EnvConfig, logger: Logger, deps: RouteDependencies = {}): Router {
  const router = Router();
  const systemController = createSystemController(env);
  const profileController = createProfileController();
  const mcpTokenController = createMcpTokenController({
    env,
    ...(deps.getAdminClient ? { getAdminClient: deps.getAdminClient } : {}),
  });
  const evalController = createEvalController({
    env,
    logger,
    ...(deps.getAdminClient ? { getAdminClient: deps.getAdminClient } : {}),
    ...(deps.getEvalProvisioner ? { getProvisioner: deps.getEvalProvisioner } : {}),
  });

  const requireAuth = createRequireAuth({
    env,
    ...(deps.verifyJwt ? { verifyJwt: deps.verifyJwt } : {}),
    ...(deps.createUserClient ? { createUserClient: deps.createUserClient } : {}),
  });

  const evalRateLimiter = createRateLimiter({
    windowMs: env.EVAL_RATE_LIMIT_WINDOW_MS,
    limit: env.EVAL_RATE_LIMIT_MAX_REQUESTS,
  });

  // Public system endpoints
  router.get(API_PATHS.health, systemController.health);
  router.get(API_PATHS.ready, systemController.ready);
  router.get(API_PATHS.status, systemController.status);

  // Authenticated profile management
  router.get(API_PATHS.profile, requireAuth, profileController.getProfile);
  router.patch(API_PATHS.profile, requireAuth, profileController.updateProfile);

  // Authenticated MCP token management (per-user opaque tokens)
  router.post(API_PATHS.mcpToken, requireAuth, mcpTokenController.create);
  router.get(API_PATHS.mcpTokens, requireAuth, mcpTokenController.list);
  router.delete(`${API_PATHS.mcpToken}/:id`, requireAuth, mcpTokenController.revoke);

  // Public competition evaluation user + token endpoint (rate-limited)
  router.post(API_PATHS.evalToken, evalRateLimiter, evalController.issueToken);

  return router;
}
