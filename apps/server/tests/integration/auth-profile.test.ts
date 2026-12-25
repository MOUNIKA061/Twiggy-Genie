import type { SupabaseClient } from '@supabase/supabase-js';
import type { ProfileDbRow } from '@twiggy/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { AppError } from '../../src/utils/errors.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

function createInMemoryProfileClient(store: Map<string, ProfileDbRow>): SupabaseClient {
  const api = {
    from(table: string) {
      if (table !== 'profiles') throw new Error(`Unexpected table: ${table}`);
      return {
        select() {
          return {
            eq(col: string, val: string) {
              return {
                async maybeSingle() {
                  if (col !== 'user_id') return { data: null, error: null };
                  return { data: store.get(val) ?? null, error: null };
                },
              };
            },
          };
        },
        async upsert(row: Partial<ProfileDbRow>, opts?: { ignoreDuplicates?: boolean }) {
          const userId = row.user_id ?? '';
          if (opts?.ignoreDuplicates && store.has(userId)) {
            return { data: null, error: null };
          }
          const now = new Date().toISOString();
          store.set(userId, {
            user_id: userId,
            display_name: row.display_name ?? null,
            city: row.city ?? null,
            diet: row.diet ?? null,
            allergens: row.allergens ?? [],
            default_budget_paise: row.default_budget_paise ?? null,
            address: row.address ?? null,
            latitude: row.latitude ?? null,
            longitude: row.longitude ?? null,
            is_eval_user: row.is_eval_user ?? false,
            created_at: now,
            updated_at: now,
          });
          return { data: null, error: null };
        },
        update(patch: Partial<ProfileDbRow>) {
          return {
            eq(_col: string, userId: string) {
              return {
                select() {
                  return {
                    async single() {
                      const existing = store.get(userId);
                      if (!existing) {
                        return { data: null, error: { message: 'Row not found' } };
                      }
                      const updated: ProfileDbRow = {
                        ...existing,
                        ...patch,
                        user_id: existing.user_id,
                        is_eval_user: existing.is_eval_user,
                        updated_at: new Date().toISOString(),
                      };
                      store.set(userId, updated);
                      return { data: updated, error: null };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
  return api as unknown as SupabaseClient;
}

function buildTestApp(store: Map<string, ProfileDbRow>) {
  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'public-test-key',
  });

  const app = createApp({
    env,
    routeDependencies: {
      verifyJwt: async (token) => {
        if (token === 'valid-a') {
          return {
            user: { userId: USER_A, email: 'a@twiggy.test', authMethod: 'supabase_jwt' },
            accessToken: token,
          };
        }
        if (token === 'valid-b') {
          return {
            user: { userId: USER_B, email: 'b@twiggy.test', authMethod: 'supabase_jwt' },
            accessToken: token,
          };
        }
        if (token === 'expired-token') {
          throw new AppError({
            statusCode: 401,
            code: 'TOKEN_EXPIRED',
            message: 'Access token has expired',
          });
        }
        if (token === 'auth-down') {
          throw new AppError({
            statusCode: 503,
            code: 'AUTH_SERVICE_UNAVAILABLE',
            message: 'Authentication service is temporarily unavailable',
          });
        }
        throw new AppError({
          statusCode: 401,
          code: 'INVALID_TOKEN',
          message: 'Invalid access token',
        });
      },
      createUserClient: () => createInMemoryProfileClient(store),
    },
  });

  return app;
}

describe('Auth middleware and profile endpoints', () => {
  it('rejects missing, malformed, invalid, and expired tokens with 401', async () => {
    const app = buildTestApp(new Map());

    const missing = await request(app).get('/api/profile');
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('AUTH_REQUIRED');

    const malformed = await request(app).get('/api/profile').set('Authorization', 'Basic abc');
    expect(malformed.status).toBe(401);
    expect(malformed.body.error.code).toBe('INVALID_AUTH_HEADER');

    const invalid = await request(app).get('/api/profile').set('Authorization', 'Bearer nope');
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe('INVALID_TOKEN');

    const expired = await request(app)
      .get('/api/profile')
      .set('Authorization', 'Bearer expired-token');
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('distinguishes upstream auth service outage with 503', async () => {
    const app = buildTestApp(new Map());
    const res = await request(app).get('/api/profile').set('Authorization', 'Bearer auth-down');

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AUTH_SERVICE_UNAVAILABLE');
  });

  it('initializes own profile idempotently and ignores spoofed user_id headers/queries', async () => {
    const store = new Map<string, ProfileDbRow>();
    const app = buildTestApp(store);

    const first = await request(app)
      .get(`/api/profile?user_id=${USER_B}`)
      .set('Authorization', 'Bearer valid-a')
      .set('x-user-id', USER_B);

    expect(first.status).toBe(200);
    expect(first.body.data.user_id).toBe(USER_A);
    expect(first.body.data.is_complete).toBe(false);
    expect(store.size).toBe(1);
    expect(store.has(USER_A)).toBe(true);
    expect(store.has(USER_B)).toBe(false);

    const second = await request(app).get('/api/profile').set('Authorization', 'Bearer valid-a');
    expect(second.status).toBe(200);
    expect(second.body.data.user_id).toBe(USER_A);
    expect(store.size).toBe(1);
  });

  it('updates own profile, normalizes allergens, converts INR to paise, and preserves isolation', async () => {
    const store = new Map<string, ProfileDbRow>();
    const app = buildTestApp(store);

    const updateRes = await request(app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer valid-a')
      .send({
        display_name: 'Alice',
        city: 'Hyderabad',
        diet: 'veg',
        allergens: ['peanuts', 'Tree Nuts', 'peanut'],
        default_budget_inr: 500,
        address: 'Banjara Hills, Hyderabad',
      });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.city).toBe('Hyderabad');
    expect(updateRes.body.data.diet).toBe('veg');
    expect(updateRes.body.data.allergens).toEqual(['peanut', 'tree_nut']);
    expect(updateRes.body.data.default_budget_paise).toBe(50000);
    expect(updateRes.body.data.default_budget_inr).toBe(500);
    expect(updateRes.body.data.is_complete).toBe(true);

    // User B sees their own empty profile, never User A's.
    const userB = await request(app).get('/api/profile').set('Authorization', 'Bearer valid-b');
    expect(userB.status).toBe(200);
    expect(userB.body.data.user_id).toBe(USER_B);
    expect(userB.body.data.display_name).toBeNull();
    expect(userB.body.data.allergens).toEqual([]);
  });

  it('rejects invalid diet, city, budget, and protected fields (user_id, is_eval_user)', async () => {
    const app = buildTestApp(new Map());

    const badDiet = await request(app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer valid-a')
      .send({ diet: 'keto' });
    expect(badDiet.status).toBe(400);

    const badCity = await request(app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer valid-a')
      .send({ city: 'Kolkata' });
    expect(badCity.status).toBe(400);

    const badBudget = await request(app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer valid-a')
      .send({ default_budget_inr: -200 });
    expect(badBudget.status).toBe(400);

    const protectedUserId = await request(app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer valid-a')
      .send({ user_id: USER_B });
    expect(protectedUserId.status).toBe(400);

    const protectedEvalFlag = await request(app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer valid-a')
      .send({ is_eval_user: true });
    expect(protectedEvalFlag.status).toBe(400);
  });

  it('reports authenticationEnabled accurately in /api/v1/status when Supabase is configured', async () => {
    const app = buildTestApp(new Map());
    const status = await request(app).get('/api/v1/status');

    expect(status.status).toBe(200);
    expect(status.body.data.capabilities.authenticationEnabled).toBe(true);
    expect(status.body.data.capabilities.commerceApiEnabled).toBe(false);
    expect(status.body.data.capabilities.mcpServerEnabled).toBe(false);
    expect(status.body.data.capabilities.genieAgentEnabled).toBe(false);
  });
});
