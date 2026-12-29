import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { GenieRecommendationItem } from '@twiggy/shared';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import {
  computeRemainingOrderBudgetInr,
  extractActiveConstraints,
  extractLastRecommendations,
} from '../../src/genie/conversationState.js';
import { createGenieMcpSession } from '../../src/genie/mcpClient.js';
import {
  MCP_TEST_USER_A,
  MCP_TEST_USER_B,
  createInMemoryCommerceClient,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

let activeServer: Server | null = null;
const FIXED_NOW = new Date('2026-12-28T07:30:00Z');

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

function rec(
  rank: number,
  dish_id: string,
  dish_name: string,
  restaurant_id: string,
  restaurant_name: string,
  price_inr: number,
): GenieRecommendationItem {
  return {
    rank,
    dish_id,
    dish_name,
    restaurant_id,
    restaurant_name,
    price_inr,
    estimated_eta_minutes: 25,
    rating: 4.5,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 1,
    allergens: [],
    reason: rank === 1 ? 'Best match' : 'Better value',
    is_alternative: rank > 1,
    is_best_pick: rank === 1,
  };
}

async function setupMemoryApp() {
  const store = seedMcpCommerceStore(FIXED_NOW);
  store.dishes.set('D9201', {
    id: 'D9201',
    restaurant_id: 'R001',
    name: 'Plain Idli',
    price_paise: 15000,
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    spice_level: 1,
    prep_minutes: 10,
    rating: 4.5,
    is_available: true,
  });
  store.dishes.set('D9202', {
    id: 'D9202',
    restaurant_id: 'R002',
    name: 'Jeera Rice',
    price_paise: 18000,
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    spice_level: 1,
    prep_minutes: 12,
    rating: 4.4,
    is_available: true,
  });
  store.dishes.set('D9203', {
    id: 'D9203',
    restaurant_id: 'R002',
    name: 'Mango Lassi',
    price_paise: 9000,
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    spice_level: 0,
    prep_minutes: 5,
    rating: 4.6,
    is_available: true,
  });
  const adminClient = createInMemoryCommerceClient(store);
  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    MULTI_RESTAURANT_CART: 'true',
  });
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start' as const, id: 't1' },
          { type: 'text-delta' as const, id: 't1', delta: 'Ready.' },
          { type: 'text-end' as const, id: 't1' },
          {
            type: 'finish' as const,
            finishReason: { unified: 'stop' as const, raw: 'stop' },
            usage: {
              inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
          },
        ],
      }),
    }),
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
        modelOverride: model,
        modelNameOverride: 'mock-gemini',
        now: () => FIXED_NOW,
        createMcpSession: (userId) =>
          createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
      },
    },
  });

  activeServer = await new Promise<Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

  return { app, store };
}

describe('Conversation memory survival across 10 lifecycle conditions', () => {
  it('survives 5 and 10 consecutive turns, text/voice switches, refresh, rec replacement, multi-restaurant adds, conv switch, and user switch', async () => {
    const { app, store } = await setupMemoryApp();
    const send = async (tok: string, message: string, convId?: string, turnId?: string) => {
      const res = await request(app)
        .post('/api/chat')
        .set('Authorization', `Bearer ${tok}`)
        .send({
          ...(convId ? { conversation_id: convId } : {}),
          ...(turnId ? { turn_id: turnId } : {}),
          message,
        });
      return { status: res.status, events: parseSseEvents(res.text), raw: res.text };
    };

    const seedRecs = (convId: string, items: GenieRecommendationItem[]) => {
      const id = `r-${Math.random().toString(36).slice(2)}`;
      store.messages.set(id, {
        id,
        conversation_id: convId,
        role: 'assistant',
        content: 'Updated options',
        metadata: { recommendations: items },
        created_at: FIXED_NOW.toISOString(),
      });
    };

    // Turns 1–5 (mixing text and voice turn_id prefixes).
    const t1 = await send('jwt-a', 'Hello', undefined, 'voice-1');
    const convA = t1.events.find((e) => e.type === 'conversation')?.conversationId as string;
    await send('jwt-a', 'My total budget is ₹500', convA, 'text-2');
    seedRecs(convA, [
      rec(1, 'D9201', 'Plain Idli', 'R001', 'Chaat Hub 1', 150),
      rec(2, 'D9202', 'Jeera Rice', 'R002', 'Spice Corner', 180),
    ]);
    await send('jwt-a', 'First one', convA, 'voice-3');
    await send('jwt-a', 'Make it two', convA, 'text-4');
    const t5 = await send('jwt-a', 'Show my cart', convA, 'voice-5');
    expect(t5.raw).toContain('Plain Idli');
    expect([...store.cartItems.values()][0]?.quantity).toBe(2);

    // Recommendation replacement invalidates previous "First one" / "Second one".
    seedRecs(convA, [
      rec(1, 'D9202', 'Jeera Rice', 'R002', 'Spice Corner', 180),
      rec(2, 'D9203', 'Mango Lassi', 'R002', 'Spice Corner', 90),
    ]);
    const latestRecs = extractLastRecommendations(
      [...store.messages.values()].filter((m) => m.conversation_id === convA),
    );
    expect(latestRecs[0]?.dish_id).toBe('D9202');

    // Turns 6–10: multi-restaurant add, budget change, preview, refresh restore.
    await send('jwt-a', 'Second one', convA, 'voice-6'); // Adds Mango Lassi from R002 (keeps R001!)
    expect([...store.cartItems.values()].map((i) => i.dish_id).sort()).toEqual(['D9201', 'D9203']);
    await send('jwt-a', 'Actually increase my total budget to ₹700', convA, 'text-7');
    const cAfter = extractActiveConstraints(
      [...store.messages.values()].filter((m) => m.conversation_id === convA),
      'Show my cart',
    );
    expect(cAfter.totalOrderBudgetInr).toBe(700);
    expect(computeRemainingOrderBudgetInr(cAfter.totalOrderBudgetInr, 43000)).toBe(270);

    const t8 = await send('jwt-a', 'Show my cart', convA, 'text-8');
    expect(t8.raw).toContain('2 restaurants');
    const t9 = await send('jwt-a', "That's all", convA, 'voice-9');
    const approval = t9.events.find((e) => e.type === 'approval_required') as {
      preview: { confirmation_id: string };
    };
    expect(approval?.preview.confirmation_id).toBeTruthy();

    // Refresh restores messages, recommendations, AND authoritative pending approval.
    const refreshed = await request(app)
      .get(`/api/conversations/${convA}`)
      .set('Authorization', 'Bearer jwt-a');
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.messages.length).toBeGreaterThanOrEqual(10);
    expect(refreshed.body.data.pending_approval?.confirmation_id).toBe(
      approval.preview.confirmation_id,
    );

    // Turn 10: category switch clears stale category constraints.
    const pivoted = extractActiveConstraints(
      [
        {
          id: 'c1',
          conversation_id: convA,
          role: 'user',
          content: 'I want desserts',
          metadata: {},
          created_at: FIXED_NOW.toISOString(),
        },
        {
          id: 'c2',
          conversation_id: convA,
          role: 'user',
          content: 'Actually find biryani instead',
          metadata: {},
          created_at: FIXED_NOW.toISOString(),
        },
      ],
      'Actually find biryani instead',
    );
    expect(pivoted.requiredCategories).not.toContain('dessert');

    // Conversation switching isolates recommendation memory.
    const convBRes = await send('jwt-a', 'Hello', undefined, 'text-b1');
    const convB = convBRes.events.find((e) => e.type === 'conversation')?.conversationId as string;
    const convBRecs = extractLastRecommendations(
      [...store.messages.values()].filter((m) => m.conversation_id === convB),
    );
    expect(convBRecs).toHaveLength(0);

    // Logging out and signing in as User B blocks access to User A's conversation completely.
    const crossUser = await request(app)
      .get(`/api/conversations/${convA}`)
      .set('Authorization', 'Bearer jwt-b');
    expect([403, 404]).toContain(crossUser.status);
  });
});
