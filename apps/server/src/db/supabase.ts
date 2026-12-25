import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { EnvConfig } from '../config/env.js';
import { isSupabaseConfigured } from '../config/env.js';

export type AnySupabaseClient = SupabaseClient;

export function isSupabaseAdminConfigured(env: EnvConfig): boolean {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_SECRET_KEY);
}

/**
 * Creates a request-scoped Supabase client acting strictly under the caller's
 * JWT so PostgreSQL Row-Level Security (RLS) policies remain fully enforced.
 */
export function createUserSupabaseClient(env: EnvConfig, accessToken: string): AnySupabaseClient {
  if (!isSupabaseConfigured(env) || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Supabase URL and publishable key must be configured before creating a client');
  }

  const trimmedToken = accessToken.trim();
  if (!trimmedToken) {
    throw new Error('A non-empty user access token is required for a user-scoped client');
  }

  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${trimmedToken}`,
      },
    },
  });
}

/**
 * Creates a public (anon) Supabase client for unauthenticated catalog reads
 * and readiness checks.
 */
export function createAnonSupabaseClient(env: EnvConfig): AnySupabaseClient {
  if (!isSupabaseConfigured(env) || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Supabase URL and publishable key must be configured before creating a client');
  }

  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Creates a server-only privileged Supabase client using SUPABASE_SECRET_KEY.
 *
 * SECURITY WARNING: This client bypasses PostgreSQL RLS. Never expose it to
 * browsers, never log its key, and always verify authenticated user ownership
 * in backend services before performing mutations.
 */
export function createAdminSupabaseClient(env: EnvConfig): AnySupabaseClient {
  if (!isSupabaseAdminConfigured(env) || !env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
    throw new Error(
      'Supabase URL and SUPABASE_SECRET_KEY must be configured before creating an admin client',
    );
  }

  return createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
