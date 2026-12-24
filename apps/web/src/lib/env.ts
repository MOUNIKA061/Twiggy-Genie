const DEFAULT_API_BASE_URL = 'http://localhost:4000';

export interface FrontendEnv {
  apiBaseUrl: string;
  supabaseUrl: string | undefined;
  supabasePublishableKey: string | undefined;
}

function normalizeUrl(raw: string | undefined, fallback: string): string {
  const candidate = raw?.trim();
  if (!candidate) return fallback;
  return candidate.replace(/\/+$/, '');
}

function optionalEnvString(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Only reads VITE_-prefixed public environment variables so server secrets can
 * never be bundled into the browser build.
 */
export const frontendEnv: FrontendEnv = {
  apiBaseUrl: normalizeUrl(import.meta.env.VITE_API_BASE_URL, DEFAULT_API_BASE_URL),
  supabaseUrl: optionalEnvString(import.meta.env.VITE_SUPABASE_URL),
  supabasePublishableKey: optionalEnvString(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY),
};
