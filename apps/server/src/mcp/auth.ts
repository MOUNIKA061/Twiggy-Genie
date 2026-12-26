import type { SupabaseClient } from '@supabase/supabase-js';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { EnvConfig } from '../config/env.js';
import { createAdminSupabaseClient, isSupabaseAdminConfigured } from '../db/supabase.js';
import { getRequestId } from '../middleware/requestId.js';
import { verifyMcpBearerToken } from '../services/mcpToken.service.js';
import type { AuthenticatedUser } from '../types/auth.js';
import { AppError } from '../utils/errors.js';
import { measureAuthCall } from '../utils/requestTiming.js';

export type McpTokenVerifier = (
  adminClient: SupabaseClient,
  rawToken: string,
  now?: Date,
) => Promise<AuthenticatedUser>;

export interface McpAuthMiddlewareOptions {
  env: EnvConfig;
  getAdminClient?: () => SupabaseClient;
  verifyToken?: McpTokenVerifier;
  now?: () => Date;
}

function sendUnauthorized(
  res: Response,
  options: { code: string; message: string; requestId?: string },
): void {
  res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp"');
  res.status(401).json({
    jsonrpc: '2.0',
    error: {
      code: -32001,
      message: options.message,
      data: {
        code: options.code,
        ...(options.requestId ? { requestId: options.requestId } : {}),
      },
    },
    id: null,
  });
}

function extractMcpBearerToken(authorizationHeader: string | undefined): {
  token?: string;
  code?: string;
  message?: string;
} {
  if (!authorizationHeader) {
    return {
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Missing Authorization Bearer MCP token',
    };
  }

  const parts = authorizationHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
    return {
      code: 'INVALID_AUTH_HEADER',
      message: 'Authorization header must use Bearer token format',
    };
  }

  return { token: parts[1] };
}

/**
 * Authenticates every incoming /mcp HTTP request using the Phase 3 opaque
 * MCP bearer token (twg_mcp_..., SHA-256 hash lookup in public.mcp_tokens).
 *
 * Rejects missing, malformed, unknown, expired, and revoked tokens immediately
 * before any MCP protocol handler or tool executes. Never accepts raw Supabase
 * JWTs or service-role keys as MCP bearer tokens.
 */
export function createMcpAuthMiddleware(options: McpAuthMiddlewareOptions): RequestHandler {
  const verifyToken = options.verifyToken ?? verifyMcpBearerToken;
  const nowFn = options.now ?? (() => new Date());

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = getRequestId(req);

    // Reject requests supplying service-role credentials as bearer token immediately.
    const extracted = extractMcpBearerToken(req.header('authorization'));
    if (!extracted.token) {
      sendUnauthorized(res, {
        code: extracted.code ?? 'AUTHENTICATION_REQUIRED',
        message: extracted.message ?? 'Authentication required',
        ...(requestId ? { requestId } : {}),
      });
      return;
    }

    if (options.env.SUPABASE_SECRET_KEY && extracted.token === options.env.SUPABASE_SECRET_KEY) {
      sendUnauthorized(res, {
        code: 'INVALID_MCP_TOKEN',
        message: 'Invalid MCP bearer token',
        ...(requestId ? { requestId } : {}),
      });
      return;
    }

    let adminClient: SupabaseClient;
    try {
      if (options.getAdminClient) {
        adminClient = options.getAdminClient();
      } else if (isSupabaseAdminConfigured(options.env)) {
        adminClient = createAdminSupabaseClient(options.env);
      } else {
        res.status(503).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'MCP server database credentials are not configured',
            data: {
              code: 'MCP_UNAVAILABLE',
              ...(requestId ? { requestId } : {}),
            },
          },
          id: null,
        });
        return;
      }
    } catch {
      res.status(503).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'MCP server is temporarily unavailable',
          data: {
            code: 'MCP_UNAVAILABLE',
            ...(requestId ? { requestId } : {}),
          },
        },
        id: null,
      });
      return;
    }

    try {
      const authenticated = await measureAuthCall(() =>
        verifyToken(adminClient, extracted.token!, nowFn()),
      );
      req.auth = authenticated;
      next();
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 401) {
        sendUnauthorized(res, {
          code: error.code,
          message: error.message,
          ...(requestId ? { requestId } : {}),
        });
        return;
      }

      res.status(503).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Authentication service is temporarily unavailable',
          data: {
            code: 'AUTH_SERVICE_UNAVAILABLE',
            ...(requestId ? { requestId } : {}),
          },
        },
        id: null,
      });
    }
  };
}
