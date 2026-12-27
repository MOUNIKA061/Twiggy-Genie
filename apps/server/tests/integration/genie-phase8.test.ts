import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockLanguageModelV4 } from 'ai/test';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import {
  MCP_TEST_USER_A,
  createInMemoryCommerceClient,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..');

describe('Phase 8 instant fast paths & multi-restaurant migration invariants', () => {
  it.each([
    ['Hey Genie!', 'deterministic-greeting', 'I’m Genie'],
    ['Something nice', 'deterministic-clarification', 'a full meal, a snack, or something sweet?'],
    [
      'Order from Unknown Kitchen, whatever they recommend.',
      'deterministic-restaurant-clarification',
      'Which restaurant did you mean?',
    ],
  ])('handles "%s" deterministically with zero LLM tokens', async (message, model, reply) => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let llmCalls = 0;
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        llmCalls += 1;
        throw new Error('Local reply must not call LLM');
      },
    });
    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    const app = createApp({
      env,
      routeDependencies: {
        getAdminClient: () => adminClient,
        verifyJwt: async (tok) => ({
          user: { userId: MCP_TEST_USER_A, authMethod: 'supabase_jwt' },
          accessToken: tok,
        }),
        createUserClient: () => adminClient,
        genie: { modelOverride: mockModel, modelNameOverride: 'gemini-3.5-flash-lite' },
      },
    });

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message });

    expect(res.status).toBe(200);
    expect(llmCalls).toBe(0);
    expect(res.text).toContain(model);
    expect(res.text).toContain(reply);
    expect(res.text).toContain('"input_tokens":0');
    expect(store.cartItems.size).toBe(0);
  });

  it('ships forward-only multi-restaurant migration with checkout_groups, RLS, atomic RPC, and pgTAP tests', () => {
    const migrationPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20261226200000_multi_restaurant_checkout.sql',
    );
    const pgtapPath = path.join(REPO_ROOT, 'supabase/tests/multi_restaurant_checkout_test.sql');

    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(pgtapPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    expect(sql).toContain('create table if not exists public.checkout_groups');
    expect(sql).toContain('enable row level security');
    expect(sql).toContain('checkout_groups_select_own');
    expect(sql).toContain('place_multi_order_atomic');
    expect(sql).toContain('from public, anon, authenticated');
    expect(sql).toContain('to service_role');
    expect(sql).toContain('alter column restaurant_id drop not null');
    expect(sql).not.toMatch(/\bdrop\s+table\b/i);
    expect(sql).not.toMatch(/\btruncate\b/i);

    const pgtapSql = readFileSync(pgtapPath, 'utf8');
    expect(pgtapSql).toContain('col_is_null(');
    expect(pgtapSql).not.toContain('col_is_nullable(');
    expect(pgtapSql).toContain('place_multi_order_atomic');

    const rlsSql = readFileSync(
      path.join(REPO_ROOT, 'supabase/tests/rls_and_isolation_test.sql'),
      'utf8',
    );
    expect(rlsSql).toContain('rowsecurity = false');
    expect(rlsSql).toContain('tables_are(');
    expect(rlsSql).toContain('checkout_groups_select_own');
  });
});
