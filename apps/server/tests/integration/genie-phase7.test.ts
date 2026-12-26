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

describe('Phase 7 deterministic quantity semantics & turn deduplication integration', () => {
  it('sets absolute qty ("make it two" -> 2, NOT 3), increments ("add two more"), decrements ("remove one"), and asks on ambiguous multi-item cart', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    let llmCalls = 0;
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        llmCalls += 1;
        throw new Error('Deterministic quantity path should not invoke LLM');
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
      .send({ dish_id: 'D0001', quantity: 1 });

    // "Make it two" MUST set qty = 2 (NOT 1 + 2 = 3!)
    const set2 = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Make it two.' });
    expect(set2.status).toBe(200);
    expect([...store.cartItems.values()][0]?.quantity).toBe(2);

    // "Add two more" MUST increment 2 -> 4
    const inc2 = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Add two more' });
    expect(inc2.status).toBe(200);
    expect([...store.cartItems.values()][0]?.quantity).toBe(4);

    // "Remove one" MUST decrement 4 -> 3
    const dec1 = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Remove one' });
    expect(dec1.status).toBe(200);
    expect([...store.cartItems.values()][0]?.quantity).toBe(3);

    // "Actually, make it one" MUST set qty = 1
    const set1 = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Actually, make it one' });
    expect(set1.status).toBe(200);
    expect([...store.cartItems.values()][0]?.quantity).toBe(1);
    expect(llmCalls).toBe(0);

    // Add second safe veg dish from same restaurant -> ambiguous "Make it two" must ask clarification!
    store.dishes.set('D9001', {
      id: 'D9001',
      restaurant_id: 'R001',
      name: 'Plain Idli',
      price_paise: 12000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 1,
      prep_minutes: 8,
      rating: 4.5,
      is_available: true,
    });
    const addSecond = await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9001', quantity: 1 });
    expect(addSecond.status).toBe(200);

    const ambig = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Make it two' });
    expect(ambig.status).toBe(200);
    expect(ambig.text).toContain('multiple items');
    expect([...store.cartItems.values()].every((i) => i.quantity === 1)).toBe(true);
  });

  it('rejects duplicate client turn_id without inserting a second user message', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('Should not be reached on duplicate turn');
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

    // First request creates conversation & persists user message with turn_id
    const r1 = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Show me vegetarian food under ₹300', turn_id: 'voice-dup-001' });
    const convId = parseSseEvents(r1.text).find((e) => e.type === 'conversation')
      ?.conversationId as string;
    const countAfterFirst = [...store.messages.values()].filter(
      (m) => m.conversation_id === convId && m.role === 'user',
    ).length;
    expect(countAfterFirst).toBe(1);

    // Replay same turn_id -> MUST emit DUPLICATE_TURN and NOT insert a second user message
    const r2 = await request(app).post('/api/chat').set('Authorization', 'Bearer jwt-a').send({
      conversation_id: convId,
      message: 'Show me vegetarian food under ₹300',
      turn_id: 'voice-dup-001',
    });
    const evts2 = parseSseEvents(r2.text);
    expect(evts2.some((e) => e.type === 'error' && e.code === 'DUPLICATE_TURN')).toBe(true);
    const countAfterSecond = [...store.messages.values()].filter(
      (m) => m.conversation_id === convId && m.role === 'user',
    ).length;
    expect(countAfterSecond).toBe(1);
  });
});
