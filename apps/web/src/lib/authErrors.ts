export const RESEND_COOLDOWN_SECONDS = 60;

/**
 * Translates raw Supabase Auth error messages into clear, user-friendly text
 * while avoiding account enumeration and never exposing internal provider details.
 */
export function formatAuthError(
  rawMessage: string,
  context: 'login' | 'signup' | 'resend' | 'reset' | 'update_password',
): string {
  const lower = rawMessage.toLowerCase();

  if (
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('security purposes')
  ) {
    return 'Too many email requests right now. Please wait a minute before trying again.';
  }

  if (lower.includes('email not confirmed') || lower.includes('email_not_confirmed')) {
    return 'Please verify your email before signing in.';
  }

  if (
    lower.includes('error sending') ||
    lower.includes('smtp') ||
    lower.includes('mail') ||
    lower.includes('email provider')
  ) {
    return 'We could not send the email right now due to a mail delivery issue. Please try again in a few minutes.';
  }

  if (context === 'login' && lower.includes('invalid login credentials')) {
    return 'Invalid email or password.';
  }

  if (context === 'signup' && lower.includes('user already registered')) {
    return 'An account could not be created with those details. If you already signed up, try signing in or resetting your password.';
  }

  if (lower.includes('expired') || lower.includes('otp_expired')) {
    return 'This verification or recovery link has expired. Please request a new email.';
  }

  if (lower.includes('invalid') && lower.includes('token')) {
    return 'This link is invalid or has already been used. Please request a new email.';
  }

  return rawMessage;
}

/**
 * Extracts Supabase Auth link error parameters returned in either the query string
 * (`?error=...&error_description=...`) or URL hash fragment (`#error=...&error_code=otp_expired`).
 */
export function parseAuthLinkError(search: string, hash: string): string | null {
  const queryParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);

  const errorCode = hashParams.get('error_code') ?? queryParams.get('error_code');
  const errorDesc = hashParams.get('error_description') ?? queryParams.get('error_description');
  const errorKey = hashParams.get('error') ?? queryParams.get('error');

  if (!errorCode && !errorDesc && !errorKey) {
    return null;
  }

  if (errorCode === 'otp_expired' || (errorDesc ?? '').toLowerCase().includes('expired')) {
    return 'Your verification or password reset link has expired. Please request a new email.';
  }

  if (errorDesc) {
    return formatAuthError(errorDesc.replace(/\+/g, ' '), 'login');
  }

  return 'This authentication link is invalid or has already been used. Please request a new email.';
}
