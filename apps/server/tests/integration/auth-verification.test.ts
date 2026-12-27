import type { SupabaseClient } from '@supabase/supabase-js';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createRequireAuth } from '../../src/middleware/auth.js';
import { AppError } from '../../src/utils/errors.js';

const UNVERIFIED_UID = '33333333-3333-4333-8333-333333333333';
const VERIFIED_UID = '44444444-4444-4444-4444-444444444444';

function buildVerificationApp() {
  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'public-test-key',
    SUPABASE_SECRET_KEY: 'sb_secret_test_only',
  });

  const fakeUserClient = {
    from() {
      return {
        select() {
          return {
            eq() {
              return {
                async maybeSingle() {
                  return {
                    data: {
                      user_id: VERIFIED_UID,
                      display_name: 'Verified User',
                      city: 'Bengaluru',
                      diet: 'veg',
                      allergens: [],
                      default_budget_paise: null,
                      address: null,
                      latitude: null,
                      longitude: null,
                      is_eval_user: false,
                      created_at: new Date().toISOString(),
                      updated_at: new Date().toISOString(),
                    },
                    error: null,
                  };
                },
              };
            },
          };
        },
        async upsert() {
          return { data: null, error: null };
        },
      };
    },
  } as unknown as SupabaseClient;

  const verifyJwt = async (token: string) => {
    if (token === 'unverified-jwt') {
      // Mirrors createSupabaseJwtVerifier rejecting users without email_confirmed_at / confirmed_at.
      throw new AppError({
        statusCode: 403,
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Please verify your email before signing in.',
      });
    }
    if (token === 'verified-jwt') {
      return {
        user: {
          userId: VERIFIED_UID,
          email: 'verified@twiggy.test',
          authMethod: 'supabase_jwt' as const,
        },
        accessToken: token,
      };
    }
    throw new AppError({ statusCode: 401, code: 'INVALID_TOKEN', message: 'Invalid access token' });
  };

  return createApp({
    env,
    routeDependencies: {
      verifyJwt,
      createUserClient: () => fakeUserClient,
    },
  });
}

describe('P0 mandatory email verification enforcement (backend)', () => {
  it('blocks unverified JWTs with 403 EMAIL_NOT_VERIFIED across all protected endpoints', async () => {
    const app = buildVerificationApp();

    const endpoints: Array<{ method: 'get' | 'post'; path: string; body?: object }> = [
      { method: 'get', path: '/api/profile' },
      { method: 'post', path: '/api/cart/items', body: { dish_id: 'D0001', quantity: 1 } },
      { method: 'post', path: '/api/orders', body: { confirmation_id: UNVERIFIED_UID } },
      { method: 'post', path: '/api/chat', body: { message: 'Hi Genie' } },
      { method: 'post', path: '/api/mcp/token', body: { label: 'blocked' } },
    ];

    for (const ep of endpoints) {
      const req =
        ep.method === 'get'
          ? request(app).get(ep.path)
          : request(app)
              .post(ep.path)
              .send(ep.body ?? {});
      const res = await req.set('Authorization', 'Bearer unverified-jwt');
      expect(res.status, `${ep.method.toUpperCase()} ${ep.path}`).toBe(403);
      expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
      expect(res.body.error.message).toBe('Please verify your email before signing in.');
    }
  });

  it('allows verified JWTs through createRequireAuth and reads profile cleanly', async () => {
    const app = buildVerificationApp();
    const res = await request(app).get('/api/profile').set('Authorization', 'Bearer verified-jwt');
    expect(res.status).toBe(200);
    expect(res.body.data.user_id).toBe(VERIFIED_UID);
  });

  it('enforces createRequireAuth directly without trusting client headers', async () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'public-test-key',
    });
    const mw = createRequireAuth({
      env,
      verifyJwt: async () => {
        throw new AppError({
          statusCode: 403,
          code: 'EMAIL_NOT_VERIFIED',
          message: 'Please verify your email before signing in.',
        });
      },
    });
    let capturedErr: unknown = null;
    await mw(
      {
        header: (name: string) => (name === 'authorization' ? 'Bearer unverified-jwt' : undefined),
      } as never,
      {} as never,
      (err?: unknown) => {
        capturedErr = err;
      },
    );
    expect(capturedErr).toBeInstanceOf(AppError);
    expect((capturedErr as AppError).statusCode).toBe(403);
    expect((capturedErr as AppError).code).toBe('EMAIL_NOT_VERIFIED');
  });
});
