import type { SupabaseClient } from '@supabase/supabase-js';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isSupabaseConfigured, type EnvConfig } from '../config/env.js';
import { createAnonSupabaseClient, createUserSupabaseClient } from '../db/supabase.js';
import type { AuthenticatedUser } from '../types/auth.js';
import { AppError } from '../utils/errors.js';
import { measureAuthCall } from '../utils/requestTiming.js';

export interface VerifiedJwtResult {
  user: AuthenticatedUser;
  accessToken: string;
}

export type SupabaseJwtVerifier = (accessToken: string) => Promise<VerifiedJwtResult>;

function extractBearerToken(authorizationHeader: string | undefined): string {
  if (!authorizationHeader) {
    throw new AppError({
      statusCode: 401,
      code: 'AUTH_REQUIRED',
      message: 'Missing Authorization Bearer token',
    });
  }

  const parts = authorizationHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
    throw new AppError({
      statusCode: 401,
      code: 'INVALID_AUTH_HEADER',
      message: 'Authorization header must use Bearer token format',
    });
  }

  return parts[1];
}

function isUpstreamAuthFailure(error: {
  status?: number | undefined;
  message?: string | undefined;
  name?: string | undefined;
}): boolean {
  if (typeof error.status === 'number' && error.status >= 500) {
    return true;
  }
  const msg = (error.message ?? '').toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('econnrefused') ||
    msg.includes('service unavailable')
  );
}

/**
 * Default verifier using Supabase's official SDK getUser(jwt) call, which
 * cryptographically validates the token against Supabase Auth (never unverified decoding).
 */
export function createSupabaseJwtVerifier(env: EnvConfig): SupabaseJwtVerifier {
  return async (accessToken: string): Promise<VerifiedJwtResult> => {
    if (!isSupabaseConfigured(env)) {
      throw new AppError({
        statusCode: 503,
        code: 'AUTH_NOT_CONFIGURED',
        message: 'Authentication service is not configured',
      });
    }

    const anonClient = createAnonSupabaseClient(env);
    let result;
    try {
      result = await measureAuthCall(() => anonClient.auth.getUser(accessToken));
    } catch {
      throw new AppError({
        statusCode: 503,
        code: 'AUTH_SERVICE_UNAVAILABLE',
        message: 'Authentication service is temporarily unavailable',
      });
    }

    if (result.error) {
      if (isUpstreamAuthFailure(result.error)) {
        throw new AppError({
          statusCode: 503,
          code: 'AUTH_SERVICE_UNAVAILABLE',
          message: 'Authentication service is temporarily unavailable',
        });
      }

      const msg = (result.error.message ?? '').toLowerCase();
      const expired = msg.includes('expired');
      throw new AppError({
        statusCode: 401,
        code: expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
        message: expired ? 'Access token has expired' : 'Invalid access token',
      });
    }

    const user = result.data.user;
    if (!user?.id) {
      throw new AppError({
        statusCode: 401,
        code: 'INVALID_TOKEN',
        message: 'Invalid access token',
      });
    }

    // Authoritative email verification check using Supabase Auth's server-verified timestamps
    // (never trusts client-editable user_metadata or localStorage flags).
    // Synthetic evaluation accounts created server-side via POST /api/eval/token set
    // email_confirm: true and authenticate via twg_mcp_ tokens, so they stay unaffected.
    const confirmedAt =
      user.email_confirmed_at ?? (user as { confirmed_at?: string | null }).confirmed_at ?? null;
    if (!confirmedAt) {
      throw new AppError({
        statusCode: 403,
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Please verify your email before signing in.',
      });
    }

    const authenticatedUser: AuthenticatedUser = {
      userId: user.id,
      authMethod: 'supabase_jwt',
      ...(user.email ? { email: user.email } : {}),
    };

    return {
      user: authenticatedUser,
      accessToken,
    };
  };
}

export interface RequireAuthOptions {
  env: EnvConfig;
  verifyJwt?: SupabaseJwtVerifier;
  createUserClient?: (accessToken: string) => SupabaseClient;
}

/**
 * Express middleware that authenticates Supabase Bearer JWTs and binds a fresh,
 * request-scoped Supabase client (preserving PostgreSQL RLS) to req.supabase.
 */
export function createRequireAuth(options: RequireAuthOptions): RequestHandler {
  const verifyJwt = options.verifyJwt ?? createSupabaseJwtVerifier(options.env);
  const createUserClient =
    options.createUserClient ?? ((token: string) => createUserSupabaseClient(options.env, token));

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearerToken(req.header('authorization'));
      const verified = await verifyJwt(token);

      req.auth = verified.user;
      if (isSupabaseConfigured(options.env) || options.createUserClient) {
        req.supabase = createUserClient(verified.accessToken);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Optional auth middleware for public catalogue routes: attaches req.auth and
 * req.supabase when a valid Bearer JWT is supplied, and silently proceeds as
 * anonymous otherwise (never blocking public browsing).
 */
export function createOptionalAuth(options: RequireAuthOptions): RequestHandler {
  const verifyJwt = options.verifyJwt ?? createSupabaseJwtVerifier(options.env);
  const createUserClient =
    options.createUserClient ?? ((token: string) => createUserSupabaseClient(options.env, token));

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const header = req.header('authorization');
    if (!header) {
      next();
      return;
    }

    try {
      const token = extractBearerToken(header);
      const verified = await verifyJwt(token);
      req.auth = verified.user;
      if (isSupabaseConfigured(options.env) || options.createUserClient) {
        req.supabase = createUserClient(verified.accessToken);
      }
    } catch {
      // Public catalogue browsing stays available if optional auth fails.
    }

    next();
  };
}
