import type { SupabaseClient } from '@supabase/supabase-js';
import { API_PATHS, COMMERCE_API_PATHS, GENIE_API_PATHS } from '@twiggy/shared';
import { Router } from 'express';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { createCartController } from '../controllers/cart.controller.js';
import { createCatalogController } from '../controllers/catalog.controller.js';
import { createEvalController } from '../controllers/eval.controller.js';
import { createMcpTokenController } from '../controllers/mcpToken.controller.js';
import { createOrderController } from '../controllers/order.controller.js';
import { createProfileController } from '../controllers/profile.controller.js';
import { createSystemController } from '../controllers/system.controller.js';
import {
  createOptionalAuth,
  createRequireAuth,
  type SupabaseJwtVerifier,
} from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import type { McpTokenVerifier } from '../mcp/auth.js';
import { createMcpRouter } from '../mcp/transport.js';
import type { EvalUserProvisioner } from '../services/evalAuth.service.js';
import { createChatRouter, type GenieRouteDeps } from './chat.routes.js';
import { createConversationRouter } from './conversation.routes.js';

export interface RouteDependencies {
  verifyJwt?: SupabaseJwtVerifier;
  createUserClient?: (accessToken: string) => SupabaseClient;
  getAnonClient?: () => SupabaseClient;
  getAdminClient?: () => SupabaseClient;
  getEvalProvisioner?: (adminClient: SupabaseClient) => EvalUserProvisioner;
  verifyMcpToken?: McpTokenVerifier;
  now?: () => Date;
  genie?: GenieRouteDeps;
}

export function createRoutes(env: EnvConfig, logger: Logger, deps: RouteDependencies = {}): Router {
  const router = Router();
  const systemController = createSystemController(env);
  const profileController = createProfileController({
    ...(deps.getAdminClient ? { getAdminClient: deps.getAdminClient } : {}),
  });
  const catalogController = createCatalogController({
    env,
    ...(deps.getAnonClient ? { getAnonClient: deps.getAnonClient } : {}),
  });
  const cartController = createCartController({
    env,
    ...(deps.getAdminClient ? { getAdminClient: deps.getAdminClient } : {}),
  });
  const orderController = createOrderController({
    env,
    logger,
    ...(deps.getAdminClient ? { getAdminClient: deps.getAdminClient } : {}),
  });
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

  const optionalAuth = createOptionalAuth({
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

  // Public restaurant/menu/dish discovery (enriched when Bearer JWT is provided)
  router.get(COMMERCE_API_PATHS.restaurants, optionalAuth, catalogController.listRestaurants);
  router.get(
    `${COMMERCE_API_PATHS.restaurants}/:id`,
    optionalAuth,
    catalogController.getRestaurant,
  );
  router.get(`${COMMERCE_API_PATHS.restaurants}/:id/menu`, optionalAuth, catalogController.getMenu);
  router.get(`${COMMERCE_API_PATHS.dishes}/:id`, optionalAuth, catalogController.getDish);

  // Authenticated profile management
  router.get(API_PATHS.profile, requireAuth, profileController.getProfile);
  router.patch(API_PATHS.profile, requireAuth, profileController.updateProfile);

  // Authenticated cart management
  router.get(COMMERCE_API_PATHS.cart, requireAuth, cartController.get);
  router.post(COMMERCE_API_PATHS.cartItems, requireAuth, cartController.addItem);
  router.patch(`${COMMERCE_API_PATHS.cartItems}/:dishId`, requireAuth, cartController.updateItem);
  router.delete(`${COMMERCE_API_PATHS.cartItems}/:dishId`, requireAuth, cartController.removeItem);
  router.delete(COMMERCE_API_PATHS.cart, requireAuth, cartController.clear);

  // Authenticated checkout & order lifecycle
  router.post(COMMERCE_API_PATHS.orderPreview, requireAuth, orderController.preview);
  router.post(
    `${COMMERCE_API_PATHS.approveHighValue}/:id/approve-high-value`,
    requireAuth,
    orderController.approveHighValue,
  );
  router.post(COMMERCE_API_PATHS.orders, requireAuth, orderController.place);
  router.get(COMMERCE_API_PATHS.orders, requireAuth, orderController.list);
  router.get(`${COMMERCE_API_PATHS.orders}/:id`, requireAuth, orderController.get);
  router.get(`${COMMERCE_API_PATHS.orders}/:id/events`, requireAuth, orderController.events);
  router.post(`${COMMERCE_API_PATHS.orders}/:id/cancel`, requireAuth, orderController.cancel);

  // Authenticated MCP token management (per-user opaque tokens)
  router.post(API_PATHS.mcpToken, requireAuth, mcpTokenController.create);
  router.get(API_PATHS.mcpTokens, requireAuth, mcpTokenController.list);
  router.delete(`${API_PATHS.mcpToken}/:id`, requireAuth, mcpTokenController.revoke);

  // Public competition evaluation user + token endpoint (rate-limited)
  router.post(API_PATHS.evalToken, evalRateLimiter, evalController.issueToken);

  // Remote Streamable HTTP MCP server (Bearer MCP token authenticated)
  router.use(
    API_PATHS.mcp,
    createMcpRouter({
      env,
      logger,
      ...(deps.getAdminClient ? { getAdminClient: deps.getAdminClient } : {}),
      ...(deps.verifyMcpToken ? { verifyToken: deps.verifyMcpToken } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    }),
  );

  // Authenticated Genie AI chat (SSE) & conversation management
  const genieDeps: GenieRouteDeps = {
    ...(deps.getAdminClient ? { getAdminClient: deps.getAdminClient } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.genie ?? {}),
  };
  router.use(GENIE_API_PATHS.chat, createChatRouter(env, logger, requireAuth, genieDeps));
  router.use(
    GENIE_API_PATHS.conversations,
    createConversationRouter(env, logger, requireAuth, genieDeps),
  );

  return router;
}
