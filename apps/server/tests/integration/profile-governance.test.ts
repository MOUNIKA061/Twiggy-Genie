import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createGenieMcpSession } from '../../src/genie/mcpClient.js';
import {
  MCP_TEST_USER_A,
  MCP_TEST_USER_B,
  createInMemoryCommerceClient,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

let activeServer: Server | null = null;

afterEach(async () => {
  if (activeServer) {
    await new Promise<void>((resolve, reject) =>
      activeServer!.close((err) => (err ? reject(err) : resolve())),
    );
    activeServer = null;
  }
});

function parseSseEvents(raw: string): Array<{ type: string; [key: string]: unknown }> {
  return raw
    .split('\n\n')
    .map((block) =>
      block
        .split('\n')
        .find((l) => l.startsWith('data:'))
        ?.slice(5)
        .trim(),
    )
    .filter((d): d is string => Boolean(d))
    .map((d) => JSON.parse(d) as { type: string; [key: string]: unknown });
}

function makeApp(hasProfilePreferences = true) {
  const store = seedMcpCommerceStore();
  const adminClient = createInMemoryCommerceClient(store, undefined, { hasProfilePreferences });
  const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
  const usage = {
    inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 12, text: 12, reasoning: 0 },
  };
  let seenLastUserMessage = '';
  const mockModel = new MockLanguageModelV4({
    doStream: async (opts) => {
      const last = [...opts.prompt].reverse().find((m) => m.role === 'user');
      seenLastUserMessage = JSON.stringify(last?.content ?? '');
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start' as const, id: 't1' },
            {
              type: 'text-delta' as const,
              id: 't1',
              delta: 'Here are compatible options matching your safety rules.',
            },
            { type: 'text-end' as const, id: 't1' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: 'stop' },
              usage,
            },
          ],
        }),
      };
    },
  });

  let mcpUrl = '';
  const app = createApp({
    env,
    routeDependencies: {
      getAdminClient: () => adminClient,
      verifyJwt: async (tok) => ({
        user: {
          userId: tok === 'jwt-b' ? MCP_TEST_USER_B : MCP_TEST_USER_A,
          authMethod: 'supabase_jwt',
        },
        accessToken: tok,
      }),
      createUserClient: () => adminClient,
      genie: {
        modelOverride: mockModel,
        modelNameOverride: 'mock-gemini',
        createMcpSession: (userId) =>
          createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
      },
    },
  });

  return {
    app,
    store,
    adminClient,
    getSeenLastUserMessage: () => seenLastUserMessage,
    start: async () => {
      activeServer = await new Promise<Server>((resolve) => {
        const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      });
      mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;
      return mcpUrl;
    },
  };
}

describe('Profile governance, preference conflicts, revocation & MCP isolation', () => {
  it('preserves onboarding writes on the legacy schema and rejects unsaved preference changes', async () => {
    const h = makeApp(false);
    const headers = { Authorization: 'Bearer jwt-a' };
    const saved = await request(h.app)
      .patch('/api/profile')
      .set(headers)
      .send({ display_name: 'Legacy onboarding', diet: 'veg' });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ display_name: 'Legacy onboarding', preferences: {} });

    const unsupported = await request(h.app)
      .patch('/api/profile')
      .set(headers)
      .send({ display_name: 'Must not partially save', preferences: { avoid_desserts: true } });
    expect(unsupported.status).toBe(503);
    expect(unsupported.body.error.code).toBe('PROFILE_PREFERENCES_UNAVAILABLE');
    expect(h.store.profiles.get(MCP_TEST_USER_A)?.display_name).toBe('Legacy onboarding');
  });

  it('handles avoid_desserts conflict accept & decline without modifying profile or authorizing checkout', async () => {
    const h = makeApp();
    await h.start();

    const p = h.store.profiles.get(MCP_TEST_USER_A)!;
    (p as { preferences?: Record<string, unknown> }).preferences = { avoid_desserts: true };

    const t1 = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'I want chocolate cake' });
    expect(t1.status).toBe(200);
    const e1 = parseSseEvents(t1.text);
    const convId = e1.find((e) => e.type === 'conversation')?.conversationId as string;
    const reply1 = e1
      .filter((e) => e.type === 'text_delta')
      .map((e) => String(e.delta))
      .join('');
    expect(reply1).toContain("You mentioned you're avoiding desserts");

    // Accepting the exception forwards dessert request, leaves profile unchanged, places NO order.
    const t2 = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: 'Yes' });
    expect(t2.status).toBe(200);
    expect(h.getSeenLastUserMessage()).toContain('chocolate cake');
    expect(
      (h.store.profiles.get(MCP_TEST_USER_A) as { preferences?: { avoid_desserts?: boolean } })
        .preferences?.avoid_desserts,
    ).toBe(true);
    expect(h.store.orders.size).toBe(0);

    // Separate conversation: declining asks for lighter sweet alternatives, NOT main courses.
    const t3 = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'I want chocolate cake' });
    const conv2Id = parseSseEvents(t3.text).find((e) => e.type === 'conversation')
      ?.conversationId as string;
    await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: conv2Id, message: 'No' });
    expect(h.getSeenLastUserMessage()).toContain('lighter sweet dessert alternatives');
    expect(h.store.orders.size).toBe(0);
  });

  it('requires confirmation before saving permanent soft-preference updates and blocks chat edits to allergies', async () => {
    const h = makeApp();
    await h.start();

    // Hard allergy edit is refused outright.
    const hardRefusal = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Remove my peanut allergy' });
    expect(hardRefusal.text).toContain('Profile');
    expect(h.store.profiles.get(MCP_TEST_USER_A)?.allergens).toContain('peanut');

    // Soft-preference change asks confirmation before persisting.
    const propose = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Change my preferred spice level to mild' });
    const convId = parseSseEvents(propose.text).find((e) => e.type === 'conversation')
      ?.conversationId as string;
    expect(propose.text).toContain('permanently');
    expect(
      (
        h.store.profiles.get(MCP_TEST_USER_A) as {
          preferences?: { preferred_spice_level?: string };
        }
      ).preferences?.preferred_spice_level,
    ).toBeUndefined();

    // Confirming persists the soft preference.
    const confirm = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: 'Yes' });
    expect(confirm.text).toContain('updated your profile');
    expect(
      (
        h.store.profiles.get(MCP_TEST_USER_A) as {
          preferences?: { preferred_spice_level?: string };
        }
      ).preferences?.preferred_spice_level,
    ).toBe('mild');
  });

  it('revokes stale confirmations on profile update and keeps User A isolated from User B', async () => {
    const h = makeApp();
    await h.start();

    await request(h.app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    const preview = await request(h.app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const confId = preview.body.data.confirmation_id as string;

    // Updating default budget via PATCH /api/profile revokes the active confirmation.
    const patch = await request(h.app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer jwt-a')
      .send({ default_budget_inr: 600 });
    expect(patch.status).toBe(200);
    expect(h.store.confirmations.get(confId)?.revoked_at).toBeTruthy();

    // User B cannot read or mutate User A's profile (PATCH applies strictly to JWT owner B).
    const bobGet = await request(h.app).get('/api/profile').set('Authorization', 'Bearer jwt-b');
    expect(bobGet.body.data.user_id).toBe(MCP_TEST_USER_B);
    expect(bobGet.body.data.default_budget_inr).not.toBe(600);

    // Rejects mass-assignment of user_id.
    const badPatch = await request(h.app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer jwt-b')
      .send({ user_id: MCP_TEST_USER_A, default_budget_inr: 999 });
    expect(badPatch.status).toBe(400);
  });
});
