import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MCP_ENDPOINT_PATH } from '@twiggy/shared';
import type { EnvConfig } from '../config/env.js';
import { insertMcpTokenRow, revokeMcpTokenRow } from '../repositories/mcpToken.repository.js';
import { generateRawMcpToken } from '../services/mcpToken.service.js';

export interface GenieMcpSession {
  client: Client;
  listTools: () => ReturnType<Client['listTools']>;
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{
    isError: boolean;
    structuredContent: Record<string, unknown>;
    text: string;
  }>;
  close: () => Promise<void>;
}

export interface CreateGenieMcpSessionOptions {
  env: EnvConfig;
  adminClient: SupabaseClient;
  userId: string;
  /** Trusted internal endpoint URL (derived only from server config, never user/LLM input). */
  mcpEndpointUrl?: string;
  /** Ephemeral TTL in seconds (default 5 minutes; also revoked immediately on close()). */
  ttlSeconds?: number;
  now?: Date;
}

/**
 * Resolves the trusted Twiggy MCP endpoint URL strictly from server configuration.
 * Prevents SSRF by never accepting URLs from user input, headers, or model tool calls.
 */
export function resolveTrustedMcpEndpointUrl(env: EnvConfig, override?: string): URL {
  if (override) {
    return new URL(override);
  }
  return new URL(`http://127.0.0.1:${env.PORT}${MCP_ENDPOINT_PATH}`);
}

/**
 * Creates a short-lived, user-scoped ephemeral opaque MCP token and opens a
 * fresh MCP Client session against Twiggy's own /mcp endpoint.
 *
 * Security guarantees:
 * - Never uses a global shared token or SUPABASE_SECRET_KEY.
 * - Never exposes the raw token to the browser, Gemini prompts, or logs.
 * - Automatically closes transport AND revokes the ephemeral token on close().
 */
export async function createGenieMcpSession(
  options: CreateGenieMcpSessionOptions,
): Promise<GenieMcpSession> {
  const now = options.now ?? new Date();
  const ttlSeconds = options.ttlSeconds ?? 300;
  const endpointUrl = resolveTrustedMcpEndpointUrl(options.env, options.mcpEndpointUrl);

  const { rawToken, tokenHash, tokenPrefix } = generateRawMcpToken();
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();

  const tokenRow = await insertMcpTokenRow(options.adminClient, {
    user_id: options.userId,
    label: 'genie-ephemeral',
    token_hash: tokenHash,
    token_prefix: tokenPrefix,
    expires_at: expiresAt,
  });

  const client = new Client({
    name: 'twiggy-genie-agent',
    version: '1.0.0',
  });

  const transport = new StreamableHTTPClientTransport(endpointUrl, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${rawToken}`,
      },
    },
  });

  let closed = false;
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    try {
      await client.close();
    } catch {
      // Best-effort client close.
    }
    try {
      await revokeMcpTokenRow(
        options.adminClient,
        tokenRow.id,
        options.userId,
        new Date().toISOString(),
      );
    } catch {
      // Token still expires automatically in ttlSeconds.
    }
  };

  try {
    await client.connect(transport);
  } catch (err) {
    await cleanup();
    throw err;
  }

  return {
    client,
    listTools: () => client.listTools(),
    async callTool(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      const textBlock = Array.isArray(result.content)
        ? result.content.find((c): c is { type: 'text'; text: string } => c.type === 'text')
        : undefined;
      const text = textBlock?.text ?? '';
      let structured: Record<string, unknown> = {};
      if (result.structuredContent && typeof result.structuredContent === 'object') {
        structured = result.structuredContent as Record<string, unknown>;
      } else if (text) {
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            structured = parsed as Record<string, unknown>;
          }
        } catch {
          structured = { text };
        }
      }
      return {
        isError: Boolean(result.isError),
        structuredContent: structured,
        text,
      };
    },
    close: cleanup,
  };
}
