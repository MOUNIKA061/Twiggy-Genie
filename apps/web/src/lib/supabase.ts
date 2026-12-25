import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { frontendEnv } from './env.js';

export function isFrontendSupabaseConfigured(): boolean {
  return Boolean(frontendEnv.supabaseUrl && frontendEnv.supabasePublishableKey);
}

let cachedClient: SupabaseClient | null = null;

/**
 * Returns the shared Supabase browser client using ONLY public VITE_* credentials.
 * The official SDK manages session persistence and automatic token refresh.
 */
export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (
    !isFrontendSupabaseConfigured() ||
    !frontendEnv.supabaseUrl ||
    !frontendEnv.supabasePublishableKey
  ) {
    return null;
  }

  if (!cachedClient) {
    cachedClient = createClient(frontendEnv.supabaseUrl, frontendEnv.supabasePublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }

  return cachedClient;
}
