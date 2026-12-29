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

async function makeLoopApp() {
  const store = seedMcpCommerceStore();
  const adminClient = createInMemoryCommerceClient(store);
  const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
  let llmCalls = 0;
  const usage = {
    inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 10, text: 10, reasoning: 0 },
  };
  const model = new MockLanguageModelV4({
    doStream: async () => {
      llmCalls += 1;
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start' as const, id: 't1' },
            { type: 'text-delta' as const, id: 't1', delta: 'Here are two eligible choices.' },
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
        user: { userId: MCP_TEST_USER_A, authMethod: 'supabase_jwt' },
        accessToken: tok,
      }),
      createUserClient: () => adminClient,
      genie: {
        modelOverride: model,
        modelNameOverride: 'mock-gemini',
        createMcpSession: (userId) =>
          createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
      },
    },
  });

  activeServer = await new Promise<Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

  return { app, store, getLlmCalls: () => llmCalls };
}

describe('Continuous conversational ordering loop (zero-LLM fast paths & safety)', () => {
  it('completes select -> qty -> finish preview -> approve -> duplicate block -> track with zero redundant LLM calls', async () => {
    const h = await makeLoopApp();
    // Add a safe allergen-free second veg dish for selection testing (D0002 is Peanut Chutney Dosa!).
    h.store.dishes.set('D9002', {
      id: 'D9002',
      restaurant_id: 'R001',
      name: 'Idli Sambar',
      price_paise: 22000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 1,
      prep_minutes: 10,
      rating: 4.5,
      is_available: true,
    });

    // 1. Greeting: 0 LLM calls, 0 MCP tools
    const g = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Hello' });
    const gEvents = parseSseEvents(g.text);
    const convId = gEvents.find((e) => e.type === 'conversation')?.conversationId as string;
    const gDone = gEvents.find((e) => e.type === 'done') as {
      metrics: { provider: string; input_tokens: number; tool_call_count: number };
    };
    expect(gDone.metrics.provider).toBe('fast_path');
    expect(gDone.metrics.input_tokens).toBe(0);
    expect(gDone.metrics.tool_call_count).toBe(0);
    expect(h.getLlmCalls()).toBe(0);

    // 2. Empty-cart "Make it two" clarifies instead of guessing or crashing
    const emptyQty = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: 'Make it two' });
    expect(emptyQty.text).toContain('cart is empty');

    // Seed two saved recommendations in conversation metadata (D0001 and D0002).
    h.store.messages.set('msg-recs-seed', {
      id: 'msg-recs-seed',
      conversation_id: convId,
      role: 'assistant',
      content: 'Two options ready',
      metadata: {
        recommendations: [
          {
            rank: 1,
            dish_id: 'D0001',
            dish_name: 'Masala Dosa',
            restaurant_id: 'R001',
            restaurant_name: 'Dosa Hub',
            price_inr: 250,
            estimated_eta_minutes: 25,
            rating: 4.6,
            veg_type: 'veg',
            jain_friendly: true,
            spice_level: 2,
            allergens: [],
            reason: 'Best match',
            is_alternative: false,
            is_best_pick: true,
          },
          {
            rank: 2,
            dish_id: 'D9002',
            dish_name: 'Idli Sambar',
            restaurant_id: 'R001',
            restaurant_name: 'Dosa Hub',
            price_inr: 220,
            estimated_eta_minutes: 22,
            rating: 4.5,
            veg_type: 'veg',
            jain_friendly: true,
            spice_level: 1,
            allergens: [],
            reason: 'Better value',
            is_alternative: true,
          },
        ],
      },
      created_at: new Date().toISOString(),
    });

    // 3. Direct "Second one" adds D9002 deterministically with 0 LLM calls
    const sel = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: 'Second one' });
    expect(sel.text).toContain('Idli Sambar');
    expect(h.getLlmCalls()).toBe(0);
    expect([...h.store.cartItems.values()].map((i) => `${i.dish_id}:${i.quantity}`)).toEqual([
      'D9002:1',
    ]);

    // 4. "Make it two" updates quantity deterministically to 2
    const qty = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: 'Make it two' });
    expect(qty.text).toContain('to **2**');
    expect([...h.store.cartItems.values()][0]?.quantity).toBe(2);

    // 5. "That's all" triggers deterministic preview without placing an order
    const fin = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: "That's all" });
    const finEvents = parseSseEvents(fin.text);
    const approval = finEvents.find((e) => e.type === 'approval_required') as
      { preview: { confirmation_id: string; total_inr: number } } | undefined;
    expect(approval?.preview.confirmation_id).toBeTruthy();
    expect(h.store.orders.size).toBe(0);
    expect(h.getLlmCalls()).toBe(0);

    // 6. Explicit approval places order once; duplicate approval returns 409
    const confId = approval!.preview.confirmation_id;
    const place1 = await request(h.app)
      .post(`/api/conversations/${convId}/approve`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: confId, action: 'confirm_order' });
    expect(place1.status).toBe(200);
    expect(h.store.orders.size).toBe(1);

    const place2 = await request(h.app)
      .post(`/api/conversations/${convId}/approve`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: confId, action: 'confirm_order' });
    expect(place2.status).toBe(409);

    // 7. Tracking works after cart is cleared (0 LLM calls)
    const tr = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: 'Where is my order?' });
    expect(tr.text).toContain('PLACED');
    expect(h.getLlmCalls()).toBe(0);
  });

  it('asks a single natural clarification without raw dish IDs when cart has multiple items and user says "Make it two"', async () => {
    const h = await makeLoopApp();
    h.store.dishes.set('D9002', {
      id: 'D9002',
      restaurant_id: 'R001',
      name: 'Idli Sambar',
      price_paise: 22000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 1,
      prep_minutes: 10,
      rating: 4.5,
      is_available: true,
    });
    await request(h.app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    await request(h.app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9002', quantity: 1 });

    const res = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Make it two' });
    expect(res.text).toContain('Masala Dosa or Idli Sambar');
    expect(res.text).not.toContain('D0001');
    expect(res.text).not.toContain('D9002');
  });

  it('delivers soft-preference warning AND assistant recommendations in the same response without altering profile', async () => {
    const h = await makeLoopApp();
    (
      h.store.profiles.get(MCP_TEST_USER_A) as { preferences?: Record<string, unknown> }
    ).preferences = { avoid_desserts: true };

    const res = await request(h.app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'I want chocolate cake' });
    expect(res.status).toBe(200);
    expect(res.text).toContain("You mentioned you're avoiding desserts");
    expect(res.text).toContain('Here are two eligible choices.');
    expect(
      (h.store.profiles.get(MCP_TEST_USER_A) as { preferences?: { avoid_desserts?: boolean } })
        .preferences?.avoid_desserts,
    ).toBe(true);
    expect(h.store.orders.size).toBe(0);
  });
});
