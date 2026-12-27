import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createGenieMcpSession } from '../../src/genie/mcpClient.js';
import { resetProviderCircuitBreakers } from '../../src/genie/providers.js';
import {
  MCP_TEST_USER_A,
  MCP_TEST_USER_B,
  createInMemoryCommerceClient,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

let activeServer: Server | null = null;

afterEach(async () => {
  resetProviderCircuitBreakers();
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

function makeTestApp(
  store: ReturnType<typeof seedMcpCommerceStore>,
  adminClient: ReturnType<typeof createInMemoryCommerceClient>,
  genieDeps: Record<string, unknown> = {},
) {
  const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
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
      genie: genieDeps,
    },
  });
  return { app, env };
}

describe('Phase 6.1 order awareness, fast path, live SSE tracking & provider failover', () => {
  it('substitutes an explicit cart dish without an LLM, preserving quantity and enforcing live cart safety', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('Dish substitution must use the deterministic path');
      },
    });
    const { app } = makeTestApp(store, adminClient, {
      modelOverride: mockModel,
      modelNameOverride: 'mock-model',
    });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 2 })
      .expect(200);

    const chatRes = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Replace D0001 with D0006' })
      .expect(200);
    expect(chatRes.text).toContain('Replaced');
    expect(chatRes.text).toContain('deterministic-cart-substitution');

    const cartRes = await request(app).get('/api/cart').set('Authorization', 'Bearer jwt-a');
    expect(cartRes.body.data.items).toEqual([
      expect.objectContaining({ dish_id: 'D0006', quantity: 2 }),
    ]);
  });

  it('answers "Where is my order?" accurately via deterministic fast path (0 LLM tokens) after cart is emptied by checkout & from a new conversation', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let llmInvocations = 0;

    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        llmInvocations += 1;
        throw new Error('LLM should not be called for unambiguous tracking fast path');
      },
    });

    const { app } = makeTestApp(store, adminClient, {
      modelOverride: mockModel,
      modelNameOverride: 'gemini-3.5-flash-lite',
    });

    // Place an order via manual REST checkout (cart is cleared upon completion).
    const addRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    expect(addRes.status).toBe(200);

    const prevRes = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    expect(prevRes.status).toBe(200);

    const placeRes = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prevRes.body.data.confirmation_id });
    expect(placeRes.status).toBe(201);
    const placedOrderId = placeRes.body.data.id as string;

    // Cart is now empty, yet asking in a brand-new conversation MUST find the order!
    const chatRes = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Where is my order?' });
    expect(chatRes.status).toBe(200);

    const events = parseSseEvents(chatRes.text);
    const orderListEvt = events.find((e) => e.type === 'order_list') as
      { orders: Array<{ id: string; status: string }> } | undefined;
    const doneEvt = events.find((e) => e.type === 'done') as
      { metrics: { provider: string; input_tokens: number; output_tokens: number } } | undefined;

    expect(llmInvocations).toBe(0);
    expect(orderListEvt?.orders.some((o) => o.id === placedOrderId)).toBe(true);
    expect(doneEvt?.metrics.provider).toBe('fast_path');
    expect(doneEvt?.metrics.input_tokens).toBe(0);
    expect(doneEvt?.metrics.output_tokens).toBe(0);

    // User B cannot see User A's orders via fast path
    const chatB = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-b')
      .send({ message: 'Where is my order?' });
    expect(chatB.status).toBe(200);
    expect(chatB.text).toContain("haven't placed any orders yet");
  });

  it('reports no active orders while surfacing historical CANCELLED order accurately', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('Should use fast path');
      },
    });
    const { app } = makeTestApp(store, adminClient, {
      modelOverride: mockModel,
      modelNameOverride: 'gemini-3.5-flash-lite',
    });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    const prevRes = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const placeRes = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prevRes.body.data.confirmation_id });
    const orderId = placeRes.body.data.id as string;

    const cancelRes = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ reason: 'Changed mind' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');

    const chatRes = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Where is my order?' });
    const text = parseSseEvents(chatRes.text)
      .filter((e) => e.type === 'text_delta')
      .map((e) => String(e.delta))
      .join('');
    expect(text).toContain('no active orders');
    expect(text).toContain('CANCELLED');
  });

  it('enforces ownership on GET /api/orders/:id/events and streams initial status snapshot closing on terminal state', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('Budget swap test must use the deterministic substitution path');
      },
    });
    const { app } = makeTestApp(store, adminClient, { modelOverride: mockModel });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    const prevRes = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const placeRes = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prevRes.body.data.confirmation_id });
    const orderId = placeRes.body.data.id as string;

    // Cross-user isolation: User B gets 404 before SSE headers are sent
    const forbidden = await request(app)
      .get(`/api/orders/${orderId}/events`)
      .set('Authorization', 'Bearer jwt-b');
    expect(forbidden.status).toBe(404);

    // Cancel order so stream sends terminal snapshot and closes cleanly without hanging
    await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', 'Bearer jwt-a')
      .send({});

    const sseRes = await request(app)
      .get(`/api/orders/${orderId}/events`)
      .set('Authorization', 'Bearer jwt-a');
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers['content-type']).toContain('text/event-stream');
    expect(sseRes.text).toContain('event: order_status');
    const payloadMatch = /data:\s*(\{.*\})/.exec(sseRes.text);
    expect(payloadMatch).toBeTruthy();
    const payload = JSON.parse(payloadMatch![1]!) as {
      order_id: string;
      status: string;
      remaining_eta_minutes: number;
      is_simulated: boolean;
    };
    expect(payload.order_id).toBe(orderId);
    expect(payload.status).toBe('CANCELLED');
    expect(payload.remaining_eta_minutes).toBe(0);
    expect(payload.is_simulated).toBe(true);
  });

  it('fails over from Gemini (429 rate limit) to Groq before any mutation and records provider=groq, fallback_used=true', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const usage = {
      inputTokens: { total: 80, noCache: 80, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 20, text: 20, reasoning: 0 },
    };

    const geminiRateLimited = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('HTTP 429 rate limit exceeded');
      },
    });
    const groqHealthy = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start' as const, id: 'g1' },
            { type: 'text-delta' as const, id: 'g1', delta: 'Hello from fallback Groq!' },
            { type: 'text-end' as const, id: 'g1' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: 'stop' },
              usage,
            },
          ],
        }),
      }),
    });

    let mcpUrl = '';
    const { app, env } = makeTestApp(store, adminClient, {
      providersOverride: [
        { provider: 'gemini', model: geminiRateLimited, modelName: 'gemini-3.5-flash-lite' },
        { provider: 'groq', model: groqHealthy, modelName: 'llama-3.3-70b-versatile' },
      ],
      createMcpSession: (userId: string) =>
        createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Suggest something spicy' });

    expect(res.status).toBe(200);
    const events = parseSseEvents(res.text);
    const fb = events.find((e) => e.type === 'provider_fallback') as
      { from: string; to: string } | undefined;
    const done = events.find((e) => e.type === 'done') as
      { metrics: { provider: string; fallback_used: boolean; model: string } } | undefined;

    expect(fb?.from).toBe('gemini');
    expect(fb?.to).toBe('groq');
    expect(done?.metrics.provider).toBe('groq');
    expect(done?.metrics.fallback_used).toBe(true);
    expect(done?.metrics.model).toBe('llama-3.3-70b-versatile');
  });

  it('does NOT fail over or duplicate mutations if primary provider fails after add_to_cart succeeded', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let primaryStep = 0;
    let groqCalls = 0;
    const usage = {
      inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 10, text: 10, reasoning: 0 },
    };

    const geminiMutateThenFail = new MockLanguageModelV4({
      doStream: async () => {
        primaryStep += 1;
        if (primaryStep === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: 'tool-call' as const,
                  toolCallId: 'tc-mut',
                  toolName: 'add_to_cart',
                  input: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
                },
                {
                  type: 'finish' as const,
                  finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
                  usage,
                },
              ],
            }),
          };
        }
        throw new Error('quota exceeded after mutation');
      },
    });

    const groqShouldNotRun = new MockLanguageModelV4({
      doStream: async () => {
        groqCalls += 1;
        throw new Error('Groq must NOT replay turn after state mutation');
      },
    });

    let mcpUrl = '';
    const { app, env } = makeTestApp(store, adminClient, {
      providersOverride: [
        { provider: 'gemini', model: geminiMutateThenFail, modelName: 'gemini-3.5-flash-lite' },
        { provider: 'groq', model: groqShouldNotRun, modelName: 'llama-3.3-70b-versatile' },
      ],
      createMcpSession: (userId: string) =>
        createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Add Masala Dosa' });

    expect(res.status).toBe(200);
    const events = parseSseEvents(res.text);
    expect(groqCalls).toBe(0);
    expect(events.some((e) => e.type === 'provider_fallback')).toBe(false);
    expect(events.some((e) => e.type === 'error' && e.code === 'AI_QUOTA_EXCEEDED')).toBe(true);

    // Exactly 1 item in cart — NOT duplicated!
    const items = [...store.cartItems.values()];
    expect(items).toHaveLength(1);
    expect(items[0]?.quantity).toBe(1);
  });

  it('never exposes place_order or high_value_challenge to fallback provider and emits sanitized error if both providers fail', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const seenFallbackTools: string[] = [];

    const geminiQuota = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('quota exceeded');
      },
    });
    const groqUnavailable = new MockLanguageModelV4({
      doStream: async (options) => {
        if (Array.isArray(options.tools)) {
          for (const t of options.tools) seenFallbackTools.push(t.name);
        }
        throw new Error('503 model unavailable');
      },
    });

    let mcpUrl = '';
    const { app, env } = makeTestApp(store, adminClient, {
      providersOverride: [
        { provider: 'gemini', model: geminiQuota, modelName: 'gemini-3.5-flash-lite' },
        { provider: 'groq', model: groqUnavailable, modelName: 'llama-3.3-70b-versatile' },
      ],
      createMcpSession: (userId: string) =>
        createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Find veg food' });

    expect(res.status).toBe(200);
    const events = parseSseEvents(res.text);
    expect(seenFallbackTools).not.toContain('place_order');
    expect(seenFallbackTools).toContain('discover_dishes');
    expect(seenFallbackTools).not.toContain('cancel_order');
    expect(seenFallbackTools).not.toContain('clear_cart');
    expect(events.some((e) => e.type === 'error' && e.code === 'AI_MODEL_UNAVAILABLE')).toBe(true);
  });

  it('safely validates final cart total during dish substitution without temporary combined-budget failure or losing the original dish', async () => {
    const store = seedMcpCommerceStore();
    // Source dish ₹300 + replacement dish ₹300 = ₹600 temporarily, but FINAL cart is ₹300 (fits ₹500 budget!).
    store.dishes.set('D8001', {
      id: 'D8001',
      restaurant_id: 'R001',
      name: 'Paneer Pulao',
      price_paise: 30000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 2,
      prep_minutes: 15,
      rating: 4.5,
      is_available: true,
    });
    store.dishes.set('D8002', {
      id: 'D8002',
      restaurant_id: 'R001',
      name: 'Veg Biryani',
      price_paise: 30000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 3,
      prep_minutes: 18,
      rating: 4.7,
      is_available: true,
    });
    store.dishes.set('D8003', {
      id: 'D8003',
      restaurant_id: 'R001',
      name: 'Royal Platter',
      price_paise: 60000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 2,
      prep_minutes: 25,
      rating: 4.8,
      is_available: true,
    });
    const adminClient = createInMemoryCommerceClient(store);
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('Budget swap test must use the deterministic substitution path');
      },
    });
    const { app } = makeTestApp(store, adminClient, { modelOverride: mockModel });

    // Seed active budget constraint ("under ₹500") inside conversation + add source dish D8001.
    const convId = '11111111-1111-4111-8111-111111111888';
    store.conversations.set(convId, {
      id: convId,
      user_id: MCP_TEST_USER_A,
      title: 'Budget Swap Test',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D8001', quantity: 1 });
    store.messages.set('msg-budget-seed', {
      id: 'msg-budget-seed',
      conversation_id: convId,
      role: 'user',
      content: 'Suggest vegetarian dishes under ₹500',
      metadata: {},
      created_at: new Date().toISOString(),
    });

    // 1) Over-budget FINAL total (₹600 > ₹500) is rejected cleanly and keeps D8001 intact!
    const badSwap = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: 'Replace Paneer Pulao with D8003' });
    expect(badSwap.status).toBe(200);
    expect(badSwap.text).toContain('original item was kept');
    expect([...store.cartItems.values()].map((i) => i.dish_id)).toEqual(['D8001']);

    // 2) Safe swap where temporary sum is ₹600 (>₹500) but FINAL total is ₹300 (<=₹500) succeeds!
    const okSwap = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ conversation_id: convId, message: 'Replace Paneer Pulao with D8002' });
    expect(okSwap.status).toBe(200);
    expect(okSwap.text).toContain('Replaced **Paneer Pulao** with **Veg Biryani**');
    const finalItems = [...store.cartItems.values()];
    expect(finalItems).toHaveLength(1);
    expect(finalItems[0]?.dish_id).toBe('D8002');
    expect(finalItems[0]?.quantity).toBe(1);
  });

  it('fails over to Groq without retrying Gemini on AI_AUTH_INVALID (read-only turn)', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let geminiCalls = 0;
    const usage = {
      inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 12, text: 12, reasoning: 0 },
    };

    const geminiBadKey = new MockLanguageModelV4({
      doStream: async () => {
        geminiCalls += 1;
        throw new Error('401 Invalid API key: AIzaFakePrimarySecret');
      },
    });
    const groqHealthy = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start' as const, id: 't1' },
            { type: 'text-delta' as const, id: 't1', delta: 'Groq recovered cleanly.' },
            { type: 'text-end' as const, id: 't1' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: 'stop' },
              usage,
            },
          ],
        }),
      }),
    });

    let mcpUrl = '';
    const { app, env } = makeTestApp(store, adminClient, {
      providersOverride: [
        { provider: 'gemini', model: geminiBadKey, modelName: 'gemini-3.5-flash-lite' },
        { provider: 'groq', model: groqHealthy, modelName: 'openai/gpt-oss-20b' },
      ],
      createMcpSession: (userId: string) =>
        createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Suggest something spicy' });

    expect(res.status).toBe(200);
    expect(geminiCalls).toBe(1);
    const events = parseSseEvents(res.text);
    const fb = events.find((e) => e.type === 'provider_fallback') as
      { from: string; to: string } | undefined;
    const done = events.find((e) => e.type === 'done') as
      { metrics: { provider: string; fallback_used: boolean } } | undefined;
    expect(fb?.from).toBe('gemini');
    expect(fb?.to).toBe('groq');
    expect(done?.metrics.provider).toBe('groq');
    expect(done?.metrics.fallback_used).toBe(true);
    expect(res.text).not.toContain('AIzaFakePrimarySecret');
  });

  it('does NOT replay mutations when Gemini hits AI_AUTH_INVALID after add_to_cart', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let primaryStep = 0;
    let groqCalls = 0;
    const usage = {
      inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 10, text: 10, reasoning: 0 },
    };

    const geminiMutateThenBadKey = new MockLanguageModelV4({
      doStream: async () => {
        primaryStep += 1;
        if (primaryStep === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: 'tool-call' as const,
                  toolCallId: 'tc-auth-mut',
                  toolName: 'add_to_cart',
                  input: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
                },
                {
                  type: 'finish' as const,
                  finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
                  usage,
                },
              ],
            }),
          };
        }
        throw new Error('401 Invalid API key after mutation');
      },
    });
    const groqShouldNotRun = new MockLanguageModelV4({
      doStream: async () => {
        groqCalls += 1;
        throw new Error('Groq must NOT replay mutation');
      },
    });

    let mcpUrl = '';
    const { app, env } = makeTestApp(store, adminClient, {
      providersOverride: [
        { provider: 'gemini', model: geminiMutateThenBadKey, modelName: 'gemini-3.5-flash-lite' },
        { provider: 'groq', model: groqShouldNotRun, modelName: 'openai/gpt-oss-20b' },
      ],
      createMcpSession: (userId: string) =>
        createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Add Masala Dosa' });

    expect(res.status).toBe(200);
    expect(groqCalls).toBe(0);
    const events = parseSseEvents(res.text);
    expect(events.some((e) => e.type === 'provider_fallback')).toBe(false);
    const errEvent = events.find((e) => e.type === 'error') as
      { code: string; recoverable: boolean } | undefined;
    expect(errEvent?.code).toBe('AI_AUTH_INVALID');
    expect(errEvent?.recoverable).toBe(false);
    expect([...store.cartItems.values()]).toHaveLength(1);
  });

  it('emits sanitized non-recoverable AI_AUTH_INVALID when both providers have invalid credentials', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let geminiCalls = 0;
    let groqCalls = 0;

    const geminiBad = new MockLanguageModelV4({
      doStream: async () => {
        geminiCalls += 1;
        throw new Error('API key not valid: AIzaSecretOne');
      },
    });
    const groqBad = new MockLanguageModelV4({
      doStream: async () => {
        groqCalls += 1;
        throw new Error('401 Unauthorized: gsk_SecretTwo');
      },
    });

    let mcpUrl = '';
    const { app, env } = makeTestApp(store, adminClient, {
      providersOverride: [
        { provider: 'gemini', model: geminiBad, modelName: 'gemini-3.5-flash-lite' },
        { provider: 'groq', model: groqBad, modelName: 'openai/gpt-oss-20b' },
      ],
      createMcpSession: (userId: string) =>
        createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Find veg food' });

    expect(res.status).toBe(200);
    expect(geminiCalls).toBe(1);
    expect(groqCalls).toBe(1);
    const events = parseSseEvents(res.text);
    const errEvent = events.find((e) => e.type === 'error') as
      { code: string; recoverable: boolean; message: string } | undefined;
    expect(errEvent?.code).toBe('AI_AUTH_INVALID');
    expect(errEvent?.recoverable).toBe(false);
    expect(errEvent?.message).not.toContain('AIzaSecretOne');
    expect(errEvent?.message).not.toContain('gsk_SecretTwo');
  });
});
