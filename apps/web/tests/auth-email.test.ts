import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  formatAuthError,
  parseAuthLinkError,
  RESEND_COOLDOWN_SECONDS,
} from '../src/lib/authErrors.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const TEMPLATES_DIR = path.join(REPO_ROOT, 'supabase/templates');

describe('auth email helpers', () => {
  it('defines a 60-second resend cooldown matching Supabase recommended interval', () => {
    expect(RESEND_COOLDOWN_SECONDS).toBe(60);
  });

  it('maps rate limits, SMTP failures, unconfirmed emails, and expired links safely', () => {
    expect(formatAuthError('over_email_send_rate_limit', 'resend')).toMatch(/wait a minute/i);
    expect(formatAuthError('Error sending confirmation mail', 'signup')).toMatch(
      /mail delivery issue/i,
    );
    expect(formatAuthError('Email not confirmed', 'login')).toMatch(/confirm your email/i);
    expect(formatAuthError('Invalid login credentials', 'login')).toBe(
      'Invalid email or password.',
    );
    expect(formatAuthError('User already registered', 'signup')).not.toMatch(/already exists/i);
    expect(formatAuthError('Token has expired (otp_expired)', 'reset')).toMatch(/expired/i);
  });

  it('parses expired or invalid Supabase auth links from query and hash fragments', () => {
    expect(parseAuthLinkError('', '')).toBeNull();
    expect(
      parseAuthLinkError(
        '',
        '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
      ),
    ).toMatch(/expired/i);
    expect(
      parseAuthLinkError('?error=invalid_request&error_description=Bad+verification+link', ''),
    ).toMatch(/Bad verification link/i);
  });
});

describe('branded Supabase HTML email templates', () => {
  const templates = [
    'confirm-signup.html',
    'reset-password.html',
    'change-email.html',
    'magic-link.html',
  ];

  it.each(templates)(
    '%s contains Twiggy branding, official variables, and no hardcoded secrets',
    async (file) => {
      const html = await readFile(path.join(TEMPLATES_DIR, file), 'utf8');

      expect(html).toContain('Twiggy Genie');
      expect(html).toContain('{{ .ConfirmationURL }}');
      expect(html).toContain('{{ .Email }}');
      expect(html).toContain('{{ .SiteURL }}');
      expect(html).toContain('Security notice:');
      expect(html).toContain('#ea580c');
      expect(html).not.toMatch(/xsmtpsib-|xkeysib-|sb_secret_|GEMINI_API_KEY/i);
      if (file === 'change-email.html') {
        expect(html).toContain('{{ .NewEmail }}');
      }
    },
  );
});
