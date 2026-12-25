import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  CreateMcpTokenRequest,
  CreateMcpTokenResponse,
  McpTokenDbRow,
  McpTokenListResponse,
  McpTokenMetadata,
  RevokeMcpTokenResponse,
} from '@twiggy/shared';
import {
  findMcpTokenByHash,
  insertMcpTokenRow,
  listMcpTokenRowsByUser,
  revokeMcpTokenRow,
  updateMcpTokenLastUsed,
} from '../repositories/mcpToken.repository.js';
import { ensureProfileRow } from '../repositories/profile.repository.js';
import type { AuthenticatedUser } from '../types/auth.js';
import { AppError } from '../utils/errors.js';

export const MCP_TOKEN_PREFIX = 'twg_mcp_';
const ENTROPY_BYTES = 32; // 256 bits of CSPRNG entropy.
const DISPLAY_PREFIX_LENGTH = 14;
const VALID_TOKEN_PATTERN = /^twg_mcp_[A-Za-z0-9_-]{43,}$/;

export function hashMcpToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function generateRawMcpToken(): {
  rawToken: string;
  tokenHash: string;
  tokenPrefix: string;
} {
  const secretPart = randomBytes(ENTROPY_BYTES).toString('base64url');
  const rawToken = `${MCP_TOKEN_PREFIX}${secretPart}`;
  return {
    rawToken,
    tokenHash: hashMcpToken(rawToken),
    tokenPrefix: rawToken.slice(0, DISPLAY_PREFIX_LENGTH),
  };
}

function computeTokenStatus(row: McpTokenDbRow, nowMs: number): McpTokenMetadata['status'] {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && new Date(row.expires_at).getTime() <= nowMs) return 'expired';
  return 'active';
}

export function toMcpTokenMetadata(row: McpTokenDbRow, now: Date = new Date()): McpTokenMetadata {
  return {
    id: row.id,
    label: row.label,
    token_prefix: row.token_prefix,
    created_at: row.created_at,
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
    last_used_at: row.last_used_at,
    status: computeTokenStatus(row, now.getTime()),
  };
}

export async function createMcpToken(
  adminClient: SupabaseClient,
  userId: string,
  input: CreateMcpTokenRequest,
  now: Date = new Date(),
): Promise<CreateMcpTokenResponse> {
  // Ensure the parent profile row exists before inserting into mcp_tokens (FK requirement).
  await ensureProfileRow(adminClient, userId);

  const { rawToken, tokenHash, tokenPrefix } = generateRawMcpToken();
  const expiresAt = new Date(now.getTime() + input.expires_in_days * 24 * 60 * 60 * 1000);

  const inserted = await insertMcpTokenRow(adminClient, {
    user_id: userId,
    label: input.label,
    token_hash: tokenHash,
    token_prefix: tokenPrefix,
    expires_at: expiresAt.toISOString(),
  });

  return {
    token: rawToken,
    metadata: toMcpTokenMetadata(inserted, now),
  };
}

export async function createMcpTokenWithTtlHours(
  adminClient: SupabaseClient,
  userId: string,
  label: string,
  ttlHours: number,
  now: Date = new Date(),
): Promise<CreateMcpTokenResponse> {
  const { rawToken, tokenHash, tokenPrefix } = generateRawMcpToken();
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000);

  const inserted = await insertMcpTokenRow(adminClient, {
    user_id: userId,
    label,
    token_hash: tokenHash,
    token_prefix: tokenPrefix,
    expires_at: expiresAt.toISOString(),
  });

  return {
    token: rawToken,
    metadata: toMcpTokenMetadata(inserted, now),
  };
}

export async function listMcpTokens(
  adminClient: SupabaseClient,
  userId: string,
): Promise<McpTokenListResponse> {
  const rows = await listMcpTokenRowsByUser(adminClient, userId);
  return {
    tokens: rows.map((row) => toMcpTokenMetadata(row)),
  };
}

export async function revokeMcpToken(
  adminClient: SupabaseClient,
  userId: string,
  tokenId: string,
): Promise<RevokeMcpTokenResponse> {
  const revoked = await revokeMcpTokenRow(adminClient, tokenId, userId, new Date().toISOString());
  if (!revoked) {
    throw new AppError({
      statusCode: 404,
      code: 'TOKEN_NOT_FOUND',
      message: 'Active MCP token not found for this account',
    });
  }
  return revoked;
}

/**
 * Reusable MCP bearer-token verifier prepared for the Phase 5 Streamable HTTP MCP server.
 * Never accepts raw Supabase JWTs and never logs raw token strings or hashes.
 */
export async function verifyMcpBearerToken(
  adminClient: SupabaseClient,
  rawToken: string,
  now: Date = new Date(),
): Promise<AuthenticatedUser> {
  const trimmed = rawToken.trim();
  if (!VALID_TOKEN_PATTERN.test(trimmed)) {
    throw new AppError({
      statusCode: 401,
      code: 'INVALID_MCP_TOKEN',
      message: 'Invalid MCP bearer token',
    });
  }

  const tokenHash = hashMcpToken(trimmed);
  const row = await findMcpTokenByHash(adminClient, tokenHash);
  if (!row) {
    throw new AppError({
      statusCode: 401,
      code: 'INVALID_MCP_TOKEN',
      message: 'Invalid MCP bearer token',
    });
  }

  const status = computeTokenStatus(row, now.getTime());
  if (status === 'revoked') {
    throw new AppError({
      statusCode: 401,
      code: 'MCP_TOKEN_REVOKED',
      message: 'MCP bearer token has been revoked',
    });
  }

  if (status === 'expired') {
    throw new AppError({
      statusCode: 401,
      code: 'MCP_TOKEN_EXPIRED',
      message: 'MCP bearer token has expired',
    });
  }

  // Best-effort last-used timestamp update; failure must not reject a valid token.
  try {
    await updateMcpTokenLastUsed(adminClient, row.id, now.toISOString());
  } catch {
    // Intentionally swallowed to avoid breaking valid authenticated requests.
  }

  return {
    userId: row.user_id,
    authMethod: 'mcp_token',
    mcpTokenId: row.id,
  };
}
