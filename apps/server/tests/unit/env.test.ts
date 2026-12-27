import { describe, expect, it } from 'vitest';
import {
  EnvValidationError,
  isGeminiConfigured,
  isSupabaseConfigured,
  parseEnv,
} from '../../src/config/env.js';

describe('parseEnv', () => {
  it('accepts minimal development configuration without Supabase or Gemini credentials', () => {
    const env = parseEnv({});

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(4000);
    expect(env.FRONTEND_URL).toBe('http://localhost:5173');
    expect(env.CONFIRMATION_TTL_SECONDS).toBe(300);
    expect(env.HIGH_VALUE_ORDER_THRESHOLD).toBe(2000);
    expect(isSupabaseConfigured(env)).toBe(false);
    expect(isGeminiConfigured(env)).toBe(false);
  });

  it('treats blank optional credential strings as unset', () => {
    const env = parseEnv({
      SUPABASE_URL: '',
      SUPABASE_PUBLISHABLE_KEY: '   ',
      GEMINI_API_KEY: '',
      GEMINI_MODEL: '',
    });

    expect(env.SUPABASE_URL).toBeUndefined();
    expect(env.SUPABASE_PUBLISHABLE_KEY).toBeUndefined();
    expect(isSupabaseConfigured(env)).toBe(false);
    expect(isGeminiConfigured(env)).toBe(false);
  });

  it('normalizes an explicit REST CORS preview allowlist', () => {
    const env = parseEnv({
      FRONTEND_URL: 'https://twiggy-genie.example/',
      ADDITIONAL_ALLOWED_ORIGINS:
        ' https://preview-one.vercel.app/ , http://localhost:5173,https://preview-one.vercel.app ',
    });

    expect(env.FRONTEND_URL).toBe('https://twiggy-genie.example');
    expect(env.ADDITIONAL_ALLOWED_ORIGINS).toEqual([
      'https://preview-one.vercel.app',
      'http://localhost:5173',
    ]);
  });

  it('rejects malformed, wildcard, and path-based REST CORS origins', () => {
    for (const ADDITIONAL_ALLOWED_ORIGINS of [
      'https://*.vercel.app',
      'not-a-url',
      'https://preview.vercel.app/with-a-path',
    ]) {
      expect(() => parseEnv({ ADDITIONAL_ALLOWED_ORIGINS })).toThrow(EnvValidationError);
    }
  });

  it('reports configured when both URL/key pairs are supplied', () => {
    const env = parseEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'public-anon-placeholder',
      GEMINI_API_KEY: 'gemini-placeholder',
      GEMINI_MODEL: 'gemini-2.5-flash',
    });

    expect(isSupabaseConfigured(env)).toBe(true);
    expect(isGeminiConfigured(env)).toBe(true);
  });

  it('rejects invalid port, node environment, and URLs without leaking values', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'staging',
        PORT: 'not-a-port',
        FRONTEND_URL: 'not-a-url',
        SUPABASE_URL: 'secret-value-must-not-appear',
      }),
    ).toThrow(EnvValidationError);

    try {
      parseEnv({
        SUPABASE_URL: 'secret-value-must-not-appear',
      });
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as Error).message).not.toContain('secret-value-must-not-appear');
    }
  });
});
