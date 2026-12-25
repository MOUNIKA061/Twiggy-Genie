import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { McpTokenDbRow, ProfileDbRow } from '@twiggy/shared';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import {
  generateRawMcpToken,
  hashMcpToken,
  verifyMcpBearerToken,
} from '../../src/services/mcpToken.service.js';
import { AppError } from '../../src/utils/errors.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

interface StoredTokenRow extends McpTokenDbRow {
  token_hash: string;
}

function stripHash(row: StoredTokenRow): McpTokenDbRow {
  return {
    id: row.id,
    user_id: row.user_id,
    label: row.label,
    token_prefix: row.token_prefix,
    created_at: row.created_at,
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
    last_used_at: row.last_used_at,
  };
}

function createInMemoryAdminClient(options: {
  profiles: Map<string, ProfileDbRow>;
  tokens: Map<string, StoredTokenRow>;
  failProfileInsert?: boolean;
  failTokenInsert?: boolean;
}): SupabaseClient {
  const { profiles, tokens } = options;

  const client = {
    from(table: string) {
      if (table === 'profiles') {
        return {
          select() {
            return {
              eq(_col: string, userId: string) {
                return {
                  async maybeSingle() {
                    return { data: profiles.get(userId) ?? null, error: null };
                  },
                };
              },
            };
          },
          async upsert(row: Partial<ProfileDbRow>, opts?: { ignoreDuplicates?: boolean }) {
            const userId = row.user_id ?? '';
            if (opts?.ignoreDuplicates && profiles.has(userId)) {
              return { data: null, error: null };
            }
            const now = new Date().toISOString();
            profiles.set(userId, {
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
          insert(row: Partial<ProfileDbRow>) {
            return {
              select() {
                return {
                  async single() {
                    if (options.failProfileInsert) {
                      return { data: null, error: new Error('Simulated profile insert failure') };
                    }
                    const now = new Date().toISOString();
                    const created: ProfileDbRow = {
                      user_id: row.user_id ?? '',
                      display_name: row.display_name ?? null,
                      city: row.city ?? null,
                      diet: row.diet ?? null,
                      allergens: row.allergens ?? [],
                      default_budget_paise: row.default_budget_paise ?? null,
                      address: null,
                      latitude: null,
                      longitude: null,
                      is_eval_user: row.is_eval_user ?? false,
                      created_at: now,
                      updated_at: now,
                    };
                    profiles.set(created.user_id, created);
                    return { data: created, error: null };
                  },
                };
              },
            };
          },
        };
      }

      if (table === 'mcp_tokens') {
        return {
          insert(row: {
            user_id: string;
            label: string;
            token_hash: string;
            token_prefix: string;
            expires_at: string;
          }) {
            return {
              select() {
                return {
                  async single() {
                    if (options.failTokenInsert) {
                      return { data: null, error: new Error('Simulated token insert failure') };
                    }
                    const stored: StoredTokenRow = {
                      id: randomUUID(),
                      user_id: row.user_id,
                      label: row.label,
                      token_hash: row.token_hash,
                      token_prefix: row.token_prefix,
                      created_at: new Date().toISOString(),
                      expires_at: row.expires_at,
                      revoked_at: null,
                      last_used_at: null,
                    };
                    tokens.set(stored.id, stored);
                    return { data: stripHash(stored), error: null };
                  },
                };
              },
            };
          },
          select() {
            return {
              eq(col: string, val: string) {
                return {
                  async order() {
                    const matched = [...tokens.values()]
                      .filter((r) => (col === 'user_id' ? r.user_id === val : false))
                      .map(stripHash);
                    return { data: matched, error: null };
                  },
                  async maybeSingle() {
                    const found = [...tokens.values()].find(
                      (r) => col === 'token_hash' && r.token_hash === val,
                    );
                    return { data: found ? stripHash(found) : null, error: null };
                  },
                };
              },
            };
          },
          update(patch: Partial<StoredTokenRow>) {
            return {
              eq(col1: string, val1: string) {
                return {
                  then(onFulfilled?: (v: { data: null; error: null }) => unknown) {
                    const existing = tokens.get(val1);
                    if (existing && col1 === 'id') {
                      Object.assign(existing, patch);
                    }
                    return Promise.resolve({ data: null, error: null }).then(onFulfilled);
                  },
                  eq(col2: string, val2: string) {
                    return {
                      is(_col3: string, _val3: null) {
                        return {
                          select() {
                            return {
                              async maybeSingle() {
                                const existing = [...tokens.values()].find(
                                  (r) =>
                                    col1 === 'id' &&
                                    r.id === val1 &&
                                    col2 === 'user_id' &&
                                    r.user_id === val2 &&
                                    r.revoked_at === null,
                                );
                                if (!existing) return { data: null, error: null };
                                existing.revoked_at = patch.revoked_at ?? new Date().toISOString();
                                return {
                                  data: { id: existing.id, revoked_at: existing.revoked_at },
                                  error: null,
                                };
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
          },
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };

  return client as unknown as SupabaseClient;
}

describe('MCP tokens and competition eval endpoint', () => {
  it('generates unique 256-bit tokens and stores only SHA-256 hashes', () => {
    const a = generateRawMcpToken();
    const b = generateRawMcpToken();

    expect(a.rawToken).not.toBe(b.rawToken);
    expect(a.rawToken.startsWith('twg_mcp_')).toBe(true);
    expect(a.tokenHash).toHaveLength(64);
    expect(a.tokenHash).toBe(hashMcpToken(a.rawToken));
    expect(a.tokenHash).not.toBe(a.rawToken);
  });

  it('creates, lists without hashes, verifies, revokes, and blocks cross-user revocation', async () => {
    const profiles = new Map<string, ProfileDbRow>();
    const tokens = new Map<string, StoredTokenRow>();
    const adminClient = createInMemoryAdminClient({ profiles, tokens });

    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    const app = createApp({
      env,
      routeDependencies: {
        verifyJwt: async (tok) => ({
          user: {
            userId: tok === 'jwt-b' ? USER_B : USER_A,
            authMethod: 'supabase_jwt',
          },
          accessToken: tok,
        }),
        createUserClient: () => adminClient,
        getAdminClient: () => adminClient,
      },
    });

    const created = await request(app)
      .post('/api/mcp/token')
      .set('Authorization', 'Bearer jwt-a')
      .send({ label: 'Laptop Assistant', expires_in_days: 15 });

    expect(created.status).toBe(201);
    const rawToken = created.body.data.token as string;
    const tokenId = created.body.data.metadata.id as string;
    expect(rawToken.startsWith('twg_mcp_')).toBe(true);
    expect(created.body.data.metadata.status).toBe('active');
    expect(JSON.stringify(created.body)).not.toContain('token_hash');

    // Stored row holds hash only, never raw token.
    const storedRow = tokens.get(tokenId);
    expect(storedRow?.token_hash).toBe(hashMcpToken(rawToken));
    expect(storedRow?.token_hash).not.toBe(rawToken);

    // Listing omits token_hash and shows only own tokens.
    const listA = await request(app).get('/api/mcp/tokens').set('Authorization', 'Bearer jwt-a');
    expect(listA.status).toBe(200);
    expect(listA.body.data.tokens).toHaveLength(1);
    expect(JSON.stringify(listA.body)).not.toContain('token_hash');
    expect(JSON.stringify(listA.body)).not.toContain(rawToken);

    // Verifier accepts active token.
    const verified = await verifyMcpBearerToken(adminClient, rawToken);
    expect(verified).toEqual({
      userId: USER_A,
      authMethod: 'mcp_token',
      mcpTokenId: tokenId,
    });

    // Cross-user revocation fails with 404.
    const crossRevoke = await request(app)
      .delete(`/api/mcp/token/${tokenId}`)
      .set('Authorization', 'Bearer jwt-b');
    expect(crossRevoke.status).toBe(404);

    // Owner revocation succeeds and verifier rejects revoked token.
    const ownerRevoke = await request(app)
      .delete(`/api/mcp/token/${tokenId}`)
      .set('Authorization', 'Bearer jwt-a');
    expect(ownerRevoke.status).toBe(200);

    await expect(verifyMcpBearerToken(adminClient, rawToken)).rejects.toMatchObject({
      code: 'MCP_TOKEN_REVOKED',
    });

    // Expired token is rejected.
    if (storedRow) {
      storedRow.revoked_at = null;
      storedRow.expires_at = new Date(Date.now() - 60_000).toISOString();
    }
    await expect(verifyMcpBearerToken(adminClient, rawToken)).rejects.toMatchObject({
      code: 'MCP_TOKEN_EXPIRED',
    });

    // Malformed token is rejected.
    await expect(verifyMcpBearerToken(adminClient, 'not-a-valid-token')).rejects.toBeInstanceOf(
      AppError,
    );
  });

  it('POST /api/eval/token creates isolated eval users with exact contract and normalizes peanuts', async () => {
    const profiles = new Map<string, ProfileDbRow>();
    const tokens = new Map<string, StoredTokenRow>();
    const adminClient = createInMemoryAdminClient({ profiles, tokens });
    const createdIds: string[] = [];

    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    const app = createApp({
      env,
      routeDependencies: {
        getAdminClient: () => adminClient,
        getEvalProvisioner: () => ({
          createAuthUser: async () => {
            const id = randomUUID();
            createdIds.push(id);
            return { id };
          },
          deleteAuthUser: async () => {},
        }),
      },
    });

    const res1 = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: ['peanuts'], city: 'Hyderabad', budget: 500 });
    const res2 = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'jain', allergens: ['gluten'], city: 'Mumbai', budget: 350 });

    expect(res1.status).toBe(200);
    expect(Object.keys(res1.body)).toEqual(['token']);
    expect(res2.status).toBe(200);
    expect(res1.body.token).not.toBe(res2.body.token);
    expect(createdIds).toHaveLength(2);
    expect(createdIds[0]).not.toBe(createdIds[1]);

    const p1 = profiles.get(createdIds[0]!);
    expect(p1?.is_eval_user).toBe(true);
    expect(p1?.diet).toBe('veg');
    expect(p1?.allergens).toEqual(['peanut']);
    expect(p1?.city).toBe('Hyderabad');
    expect(p1?.default_budget_paise).toBe(50000);

    const verified1 = await verifyMcpBearerToken(adminClient, res1.body.token);
    const verified2 = await verifyMcpBearerToken(adminClient, res2.body.token);
    expect(verified1.userId).toBe(createdIds[0]);
    expect(verified2.userId).toBe(createdIds[1]);

    // Invalid input rejected
    const bad = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'paleo', allergens: [], city: 'Hyderabad', budget: -10 });
    expect(bad.status).toBe(400);
  });

  it('POST /api/eval/token performs compensating cleanup on partial failure', async () => {
    const profiles = new Map<string, ProfileDbRow>();
    const tokens = new Map<string, StoredTokenRow>();
    const adminClient = createInMemoryAdminClient({ profiles, tokens, failTokenInsert: true });
    const deleteAuthUser = vi.fn().mockResolvedValue(undefined);
    let createdId = '';

    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    const app = createApp({
      env,
      routeDependencies: {
        getAdminClient: () => adminClient,
        getEvalProvisioner: () => ({
          createAuthUser: async () => {
            createdId = randomUUID();
            return { id: createdId };
          },
          deleteAuthUser,
        }),
      },
    });

    const res = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: ['peanuts'], city: 'Hyderabad', budget: 500 });

    expect(res.status).toBe(500);
    expect(deleteAuthUser).toHaveBeenCalledTimes(1);
    expect(deleteAuthUser).toHaveBeenCalledWith(createdId);
  });

  it('rate limits POST /api/eval/token cleanly', async () => {
    const adminClient = createInMemoryAdminClient({ profiles: new Map(), tokens: new Map() });
    const env = parseEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      EVAL_RATE_LIMIT_MAX_REQUESTS: '2',
    });

    const app = createApp({
      env,
      routeDependencies: {
        getAdminClient: () => adminClient,
        getEvalProvisioner: () => ({
          createAuthUser: async () => ({ id: randomUUID() }),
          deleteAuthUser: async () => {},
        }),
      },
    });

    const payload = { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 300 };
    expect((await request(app).post('/api/eval/token').send(payload)).status).toBe(200);
    expect((await request(app).post('/api/eval/token').send(payload)).status).toBe(200);
    expect((await request(app).post('/api/eval/token').send(payload)).status).toBe(429);
  });
});
