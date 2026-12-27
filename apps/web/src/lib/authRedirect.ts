import type { User } from '@supabase/supabase-js';

/**
 * Checks Supabase Auth's authoritative verification timestamps only.
 * Never trusts client-editable user_metadata or localStorage flags.
 */
export function isSupabaseUserEmailVerified(
  user: Pick<User, 'email_confirmed_at'> | null | undefined,
): boolean {
  if (!user) return false;
  const confirmedAt =
    user.email_confirmed_at ?? (user as { confirmed_at?: string | null }).confirmed_at ?? null;
  return typeof confirmedAt === 'string' && confirmedAt.trim().length > 0;
}

/**
 * Builds an environment-aware absolute auth redirect URL while preserving local
 * development automatically and never hardcoding localhost in production builds.
 */
export function getAuthCallbackUrl(
  path: '/auth/callback' | '/reset-password' = '/auth/callback',
): string {
  const configuredOrigin = (import.meta.env?.VITE_FRONTEND_URL as string | undefined)
    ?.trim()
    .replace(/\/+$/, '');
  const origin =
    configuredOrigin && /^https?:\/\//i.test(configuredOrigin)
      ? configuredOrigin
      : typeof window !== 'undefined'
        ? window.location.origin
        : '';
  return `${origin}${path}`;
}

/**
 * Prevents open-redirect vulnerabilities: allows ONLY single-leading-slash
 * same-origin relative paths (blocks `//evil.com`, `https://`, `javascript:`, backslashes).
 */
export function sanitizeNextPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return null;
  }
  if (/^\/[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Masks an email address for display on verification screens (e.g. `m***a@gmail.com`).
 */
export function maskEmailAddress(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) return trimmed;
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (local.length <= 2) {
    return `${local[0] ?? '*'}***@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}
