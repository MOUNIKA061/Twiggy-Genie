import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { resetProviderCircuitBreakers } from '../../src/genie/providers.js';
import {
  MCP_TEST_USER_A,
  createInMemoryCommerceClient,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

afterEach(() => {
  resetProviderCircuitBreakers();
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

describe('Phase 6.2 hybrid fast paths, negated cancel & streaming failover guard', () => {
  it('blocks accidental cancellation on negated requests ("Don\'t cancel my order") with 0 LLM tokens', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let llmCalls = 0;
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        llmCalls += 1;
        throw new Error('LLM should not run on negated cancel guard');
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

    // Place an active order first
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const placed = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prev.body.data.confirmation_id });
    const orderId = placed.body.data.id as string;

    const chatRes = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: "Don't cancel my order" });

    expect(chatRes.status).toBe(200);
    expect(llmCalls).toBe(0);
    expect(chatRes.text).toContain('**not** cancelled');

    // Order remains untouched in PLACED status!
    const orderCheck = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', 'Bearer jwt-a');
    expect(orderCheck.body.data.status).toBe('PLACED');
  });

  it('serves "Show my cart" via deterministic fast path (0 LLM tokens) reflecting real DB cart total', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let llmCalls = 0;
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        llmCalls += 1;
        throw new Error('LLM should not run for view cart fast path');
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

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 2 });

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Show my cart' });

    expect(res.status).toBe(200);
    expect(llmCalls).toBe(0);
    const events = parseSseEvents(res.text);
    expect(events.some((e) => e.type === 'cart_updated')).toBe(true);
    const done = events.find((e) => e.type === 'done') as {
      metrics: { provider: string; input_tokens: number };
    };
    expect(done.metrics.provider).toBe('fast_path');
    expect(done.metrics.input_tokens).toBe(0);
  });

  it('does NOT fail over if the primary provider already streamed text before failing', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let groqCalled = 0;
    const partialFail = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start' as const, id: 't1' },
            { type: 'text-delta' as const, id: 't1', delta: 'Partial answer...' },
            {
              type: 'error' as const,
              error: new Error('HTTP 429 rate limit mid-stream'),
            },
          ],
        }),
      }),
    });
    const groqFallback = new MockLanguageModelV4({
      doStream: async () => {
        groqCalled += 1;
        throw new Error('Must NOT fail over after streaming started');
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
        genie: {
          providersOverride: [
            { provider: 'gemini', model: partialFail, modelName: 'gemini-3.5-flash-lite' },
            { provider: 'groq', model: groqFallback, modelName: 'openai/gpt-oss-20b' },
          ],
          createMcpSession: async () => ({
            client: {} as never,
            listTools: async () => ({ tools: [] }),
            callTool: async () => ({ isError: false, structuredContent: {}, text: '' }),
            close: async () => {},
          }),
        },
      },
    });

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Find something tasty' });

    expect(res.status).toBe(200);
    expect(groqCalled).toBe(0);
    const events = parseSseEvents(res.text);
    expect(events.some((e) => e.type === 'provider_fallback')).toBe(false);
    expect(events.some((e) => e.type === 'error' && e.code === 'AI_RATE_LIMITED')).toBe(true);
  });
});
