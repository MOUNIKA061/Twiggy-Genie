import type { SupabaseClient } from '@supabase/supabase-js';
import type { McpTokenDbRow } from '@twiggy/shared';

// Deliberately omits token_hash so hashes can never leak into API responses or logs.
const TOKEN_METADATA_COLUMNS =
  'id, user_id, label, token_prefix, created_at, expires_at, revoked_at, last_used_at';

export interface InsertMcpTokenInput {
  user_id: string;
  label: string;
  token_hash: string;
  token_prefix: string;
  expires_at: string;
}

export async function insertMcpTokenRow(
  adminClient: SupabaseClient,
  input: InsertMcpTokenInput,
): Promise<McpTokenDbRow> {
  const { data, error } = await adminClient
    .from('mcp_tokens')
    .insert(input)
    .select(TOKEN_METADATA_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  return data as McpTokenDbRow;
}

export async function listMcpTokenRowsByUser(
  adminClient: SupabaseClient,
  userId: string,
): Promise<McpTokenDbRow[]> {
  const { data, error } = await adminClient
    .from('mcp_tokens')
    .select(TOKEN_METADATA_COLUMNS)
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  if (error) {
    throw error;
  }

  return (data ?? []) as McpTokenDbRow[];
}

export async function revokeMcpTokenRow(
  adminClient: SupabaseClient,
  tokenId: string,
  userId: string,
  revokedAtIso: string,
): Promise<{ id: string; revoked_at: string } | null> {
  const { data, error } = await adminClient
    .from('mcp_tokens')
    .update({ revoked_at: revokedAtIso })
    .eq('id', tokenId)
    .eq('user_id', userId)
    .is('revoked_at', null)
    .select('id, revoked_at')
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data as { id: string; revoked_at: string } | null;
}

export async function findMcpTokenByHash(
  adminClient: SupabaseClient,
  tokenHash: string,
): Promise<McpTokenDbRow | null> {
  const { data, error } = await adminClient
    .from('mcp_tokens')
    .select(TOKEN_METADATA_COLUMNS)
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data as McpTokenDbRow | null;
}

export async function updateMcpTokenLastUsed(
  adminClient: SupabaseClient,
  tokenId: string,
  usedAtIso: string,
): Promise<void> {
  await adminClient.from('mcp_tokens').update({ last_used_at: usedAtIso }).eq('id', tokenId);
}
