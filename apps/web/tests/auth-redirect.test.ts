import type { User } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { formatAuthError, parseAuthLinkError } from '../src/lib/authErrors.js';
import {
  isSupabaseUserEmailVerified,
  maskEmailAddress,
  sanitizeNextPath,
} from '../src/lib/authRedirect.js';

describe('P0 auth verification & redirect hardening (frontend)', () => {
  it('checks authoritative email_confirmed_at and rejects spoofed user_metadata', () => {
    const spoofed = {
      id: 'u-1',
      email_confirmed_at: null,
      user_metadata: { email_verified: true },
    } as unknown as User;
    expect(isSupabaseUserEmailVerified(spoofed)).toBe(false);
    expect(isSupabaseUserEmailVerified(null)).toBe(false);

    const verified = {
      id: 'u-2',
      email_confirmed_at: '2026-12-27T12:00:00.000Z',
    } as unknown as User;
    expect(isSupabaseUserEmailVerified(verified)).toBe(true);
  });

  it('prevents open-redirect vulnerabilities in next paths', () => {
    expect(sanitizeNextPath('/genie/live')).toBe('/genie/live');
    expect(sanitizeNextPath('/orders/abc?tab=items')).toBe('/orders/abc?tab=items');
    expect(sanitizeNextPath('//evil.com')).toBeNull();
    expect(sanitizeNextPath('https://evil.com/login')).toBeNull();
    expect(sanitizeNextPath('http://localhost:9999')).toBeNull();
    expect(sanitizeNextPath('javascript:alert(1)')).toBeNull();
    expect(sanitizeNextPath('/\\evil.com')).toBeNull();
    expect(sanitizeNextPath('/javascript:alert(1)')).toBeNull();
    expect(sanitizeNextPath(null)).toBeNull();
  });

  it('masks email addresses cleanly for verification screens', () => {
    expect(maskEmailAddress('mounika@gmail.com')).toBe('m***a@gmail.com');
    expect(maskEmailAddress('ab@example.com')).toBe('a***@example.com');
    expect(maskEmailAddress('a@example.com')).toBe('a***@example.com');
  });

  it('formats unverified, expired, invalid, and rate-limited auth errors clearly', () => {
    expect(formatAuthError('Email not confirmed', 'login')).toBe(
      'Please verify your email before signing in.',
    );
    expect(formatAuthError('email_not_confirmed', 'login')).toBe(
      'Please verify your email before signing in.',
    );
    expect(
      parseAuthLinkError(
        '',
        '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
      ),
    ).toContain('expired');
    expect(formatAuthError('over_email_send_rate_limit', 'resend')).toContain('Too many email');
  });
});
