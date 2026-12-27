import { toNodeHandler, type NodeIncomingMessageLike } from '@modelcontextprotocol/node';
import { createMcpHandler, validateHostHeader } from '@modelcontextprotocol/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import cors from 'cors';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { Router } from 'express';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { createAdminSupabaseClient, isSupabaseAdminConfigured } from '../db/supabase.js';
import { getRequestId } from '../middleware/requestId.js';
import { createMcpAuthMiddleware, type McpTokenVerifier } from './auth.js';
import { runWithMcpContext } from './context.js';
import { createTwiggyMcpServer } from './server.js';

export interface McpRouterOptions {
  env: EnvConfig;
  logger: Logger;
  getAdminClient?: () => SupabaseClient;
  verifyToken?: McpTokenVerifier;
  now?: () => Date;
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function extractHostname(urlString: string): string | null {
  try {
    return new URL(urlString).hostname;
  } catch {
    return null;
  }
}

function normalizeOrigin(urlString: string): string | null {
  try {
    return new URL(urlString).origin;
  } catch {
    return null;
  }
}

export function buildAllowedMcpHosts(env: EnvConfig): string[] {
  const hosts = new Set<string>(['localhost', '127.0.0.1', '[::1]']);
  const backendHost = extractHostname(env.PUBLIC_BACKEND_URL);
  if (backendHost) hosts.add(backendHost);
  for (const extra of parseCsvList(env.MCP_ALLOWED_HOSTS)) {
    hosts.add(extra);
  }
  return [...hosts];
}

export function buildAllowedMcpOrigins(env: EnvConfig): Set<string> {
  const origins = new Set<string>();
  const frontendOrigin = normalizeOrigin(env.FRONTEND_URL);
  const backendOrigin = normalizeOrigin(env.PUBLIC_BACKEND_URL);
  if (frontendOrigin) origins.add(frontendOrigin);
  if (backendOrigin) origins.add(backendOrigin);

  // Allow official MCP Inspector local web UI in non-production environments.
  if (env.NODE_ENV !== 'production') {
    origins.add('http://localhost:6274');
    origins.add('http://127.0.0.1:6274');
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
  }

  for (const extra of parseCsvList(env.MCP_ALLOWED_ORIGINS)) {
    const normalized = normalizeOrigin(extra);
    if (normalized) origins.add(normalized);
  }
  return origins;
}

function sendForbidden(res: Response, message: string, requestId?: string): void {
  res.status(403).json({
    jsonrpc: '2.0',
    error: {
      code: -32003,
      message,
      data: {
        code: 'FORBIDDEN_REQUEST_ORIGIN',
        ...(requestId ? { requestId } : {}),
      },
    },
    id: null,
  });
}

function createHostAndOriginGuard(
  allowedHosts: string[],
  allowedOrigins: Set<string>,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const requestId = getRequestId(req);

    // DNS rebinding protection: validate Host header hostname (port-agnostic).
    const hostResult = validateHostHeader(req.header('host'), allowedHosts);
    if (!hostResult.ok) {
      sendForbidden(res, hostResult.message, requestId);
      return;
    }

    // Non-browser MCP clients typically omit Origin; allow those.
    // Browser-originated requests must match the exact allowlist (never "null").
    const originHeader = req.header('origin');
    if (originHeader !== undefined) {
      const normalized = normalizeOrigin(originHeader);
      if (!normalized || !allowedOrigins.has(normalized)) {
        sendForbidden(res, 'Origin is not allowed for the MCP endpoint', requestId);
        return;
      }
    }

    next();
  };
}

/**
 * Mounts the stateless Streamable HTTP MCP endpoint at /mcp (relative to router mount path).
 *
 * Uses @modelcontextprotocol/server v2 createMcpHandler with:
 * - Fresh per-request McpServer instance (no shared mutable user state)
 * - Modern 2026-07-28 stateless HTTP transport
 * - Automatic stateless fallback for 2025-era Streamable HTTP clients
 *   (initialize, notifications/initialized, tools/list, tools/call, ping)
 */
export function createMcpRouter(options: McpRouterOptions): Router {
  const { env, logger } = options;
  const nowFn = options.now ?? (() => new Date());
  const allowedHosts = buildAllowedMcpHosts(env);
  const allowedOrigins = buildAllowedMcpOrigins(env);

  const resolveAdminClient = (): SupabaseClient => {
    if (options.getAdminClient) return options.getAdminClient();
    if (!isSupabaseAdminConfigured(env)) {
      throw new Error('Supabase admin client is not configured');
    }
    return createAdminSupabaseClient(env);
  };

  const mcpHandler = createMcpHandler(() => createTwiggyMcpServer(), {
    legacy: 'stateless',
    responseMode: 'auto',
    maxRequestBodySize: 100 * 1024,
    onerror: (error) => {
      logger.warn({ err: error }, 'MCP protocol handler error');
    },
  });

  const nodeHandler = toNodeHandler(mcpHandler, {
    maxRequestBodySize: 100 * 1024,
    onerror: (error) => {
      logger.error({ err: error }, 'MCP Node adapter error');
    },
  });

  const authMiddleware = createMcpAuthMiddleware({
    env,
    ...(options.getAdminClient ? { getAdminClient: options.getAdminClient } : {}),
    ...(options.verifyToken ? { verifyToken: options.verifyToken } : {}),
    now: nowFn,
  });

  const router = Router();

  // Dedicated CORS policy for /mcp (never unrestricted wildcard with credentials).
  router.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalized = normalizeOrigin(origin);
        callback(null, Boolean(normalized && allowedOrigins.has(normalized)));
      },
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Accept',
        'Authorization',
        'X-Request-Id',
        'Mcp-Session-Id',
        'MCP-Protocol-Version',
        'Last-Event-ID',
      ],
      exposedHeaders: ['Mcp-Session-Id', 'MCP-Protocol-Version', 'X-Request-Id'],
      credentials: false,
    }),
  );

  router.use(createHostAndOriginGuard(allowedHosts, allowedOrigins));

  // Preflight OPTIONS completes after Origin/Host validation without requiring a bearer token.
  router.options('/', (_req, res) => {
    res.status(204).end();
  });

  // Authenticate every MCP request and execute in a strictly request-scoped context.
  router.all('/', authMiddleware, async (req: Request, res: Response): Promise<void> => {
    const requestId = getRequestId(req);

    if (!req.auth) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: 'Authentication required',
          data: { code: 'AUTHENTICATION_REQUIRED', ...(requestId ? { requestId } : {}) },
        },
        id: null,
      });
      return;
    }

    const adminClient = resolveAdminClient();

    const nodeReq: NodeIncomingMessageLike = {
      method: req.method,
      url: req.originalUrl,
      headers: req.headers,
      [Symbol.asyncIterator]: () => req[Symbol.asyncIterator](),
    };

    await runWithMcpContext(
      {
        auth: req.auth,
        adminClient,
        logger,
        ...(requestId ? { requestId } : {}),
        orderConfig: {
          confirmationTtlSeconds: env.CONFIRMATION_TTL_SECONDS,
          highValueThresholdInr: env.HIGH_VALUE_ORDER_THRESHOLD,
        },
        lifecycleOptions: {
          mode: env.ORDER_SIM_MODE,
          timeMultiplier: env.ORDER_SIM_TIME_MULTIPLIER,
        },
        multiRestaurantEnabled: env.MULTI_RESTAURANT_CART,
        now: nowFn,
      },
      async () => {
        await nodeHandler(nodeReq, res, req.body);
      },
    );
  });

  return router;
}
