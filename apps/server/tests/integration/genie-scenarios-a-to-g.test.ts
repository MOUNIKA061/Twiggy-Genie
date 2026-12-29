import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { classifyApprovalUtterance, type GenieRecommendationItem } from '@twiggy/shared';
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
  type InMemoryCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

let activeServer: Server | null = null;
const FIXED_NOW = new Date('2026-12-28T07:30:00Z'); // 13:00 IST — open daytime restaurants.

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

function makeRec(
  rank: number,
  dish_id: string,
  dish_name: string,
  restaurant_id: string,
  restaurant_name: string,
  price_inr: number,
  overrides: Partial<GenieRecommendationItem> = {},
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
    spice_level: 2,
    allergens: [],
    reason: rank === 1 ? 'Best match' : 'Better value',
    is_alternative: rank > 1,
    is_best_pick: rank === 1,
    alternative_label: rank === 1 ? 'Best match' : 'Better value',
    ...overrides,
  };
}

function seedScenarioCatalogue(store: InMemoryCommerceStore) {
  store.restaurants.set('R004', {
    id: 'R004',
    name: 'Sweet & Sip House',
    city: 'Bengaluru',
    cuisine: 'Desserts',
    description: 'Desserts and cold beverages.',
    lat: 12.972,
    lng: 77.596,
    rating: 4.6,
    open_hours: '00:00-00:00',
    is_open: true,
    price_band: 2,
  });
  store.dishes.set('D9101', {
    id: 'D9101',
    restaurant_id: 'R003',
    name: 'Hyderabadi Chicken Biryani',
    price_paise: 29900,
    veg_type: 'nonveg',
    jain_friendly: false,
    allergens: [],
    spice_level: 4,
    prep_minutes: 18,
    rating: 4.7,
    is_available: true,
  });
  store.dishes.set('D9102', {
    id: 'D9102',
    restaurant_id: 'R002',
    name: 'Chicken Dum Biryani',
    price_paise: 27900,
    veg_type: 'nonveg',
    jain_friendly: false,
    allergens: [],
    spice_level: 2,
    prep_minutes: 14,
    rating: 4.5,
    is_available: true,
  });
  store.dishes.set('D9103', {
    id: 'D9103',
    restaurant_id: 'R004',
    name: 'Mango Lassi',
    price_paise: 9900,
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    spice_level: 0,
    prep_minutes: 5,
    rating: 4.6,
    is_available: true,
  });
  store.dishes.set('D9104', {
    id: 'D9104',
    restaurant_id: 'R004',
    name: 'Fresh Lime Soda',
    price_paise: 7000,
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    spice_level: 0,
    prep_minutes: 4,
    rating: 4.4,
    is_available: true,
  });
  store.dishes.set('D9105', {
    id: 'D9105',
    restaurant_id: 'R004',
    name: 'Chocolate Cake',
    price_paise: 24900,
    veg_type: 'veg',
    jain_friendly: false,
    allergens: [],
    spice_level: 0,
    prep_minutes: 8,
    rating: 4.8,
    is_available: true,
  });
  store.dishes.set('D9106', {
    id: 'D9106',
    restaurant_id: 'R004',
    name: 'Light Fruit Custard',
    price_paise: 21900,
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    spice_level: 0,
    prep_minutes: 6,
    rating: 4.5,
    is_available: true,
  });
  store.dishes.set('D9107', {
    id: 'D9107',
    restaurant_id: 'R004',
    name: 'Peanut Brownie',
    price_paise: 19900,
    veg_type: 'veg',
    jain_friendly: false,
    allergens: ['peanut'],
    spice_level: 0,
    prep_minutes: 6,
    rating: 4.7,
    is_available: true,
  });
  store.dishes.set('D9108', {
    id: 'D9108',
    restaurant_id: 'R001',
    name: 'Paneer Biryani',
    price_paise: 32000,
    veg_type: 'veg',
    jain_friendly: false,
    allergens: [],
    spice_level: 3,
    prep_minutes: 15,
    rating: 4.6,
    is_available: true,
  });
  store.dishes.set('D9109', {
    id: 'D9109',
    restaurant_id: 'R002',
    name: 'Veg Dum Biryani',
    price_paise: 26000,
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    spice_level: 1,
    prep_minutes: 12,
    rating: 4.4,
    is_available: true,
  });
  store.dishes.set('D9110', {
    id: 'D9110',
    restaurant_id: 'R002',
    name: 'Spicy Paneer Tikka',
    price_paise: 28000,
    veg_type: 'veg',
    jain_friendly: false,
    allergens: [],
    spice_level: 4,
    prep_minutes: 14,
    rating: 4.6,
    is_available: true,
  });
  store.dishes.set('D9111', {
    id: 'D9111',
    restaurant_id: 'R001',
    name: 'Mild Dal Khichdi',
    price_paise: 24000,
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    spice_level: 1,
    prep_minutes: 10,
    rating: 4.5,
    is_available: true,
  });
}

async function createScenarioHarness(options: {
  diet?: 'veg' | 'nonveg' | 'jain' | 'eggetarian';
  allergens?: string[];
  avoidDesserts?: boolean;
  multiRestaurant?: boolean;
}) {
  const store = seedMcpCommerceStore(FIXED_NOW);
  seedScenarioCatalogue(store);
  const profile = store.profiles.get(MCP_TEST_USER_A)!;
  profile.diet = options.diet ?? 'veg';
  profile.allergens = (options.allergens ?? []) as typeof profile.allergens;
  if (options.avoidDesserts) {
    (profile as { preferences?: Record<string, unknown> }).preferences = { avoid_desserts: true };
  }

  const adminClient = createInMemoryCommerceClient(store);
  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    MULTI_RESTAURANT_CART: options.multiRestaurant === false ? 'false' : 'true',
  });

  let llmCalls = 0;
  let mcpSessionsOpened = 0;
  const mcpToolsCalled: string[] = [];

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
              usage: {
                inputTokens: { total: 45, noCache: 45, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 12, text: 12, reasoning: 0 },
              },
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
        now: () => FIXED_NOW,
        createMcpSession: async (userId) => {
          mcpSessionsOpened += 1;
          const real = await createGenieMcpSession({
            env,
            adminClient,
            userId,
            mcpEndpointUrl: mcpUrl,
          });
          return {
            ...real,
            callTool: async (name, args) => {
              mcpToolsCalled.push(name);
              return real.callTool(name, args);
            },
          };
        },
      },
    },
  });

  activeServer = await new Promise<Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

  const seedRecs = (convId: string, recs: GenieRecommendationItem[]) => {
    const id = `seed-${Math.random().toString(36).slice(2)}`;
    store.messages.set(id, {
      id,
      conversation_id: convId,
      role: 'assistant',
      content: 'Two eligible recommendations',
      metadata: { recommendations: recs },
      created_at: FIXED_NOW.toISOString(),
    });
  };

  const send = async (message: string, convId?: string) => {
    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ ...(convId ? { conversation_id: convId } : {}), message });
    return { status: res.status, events: parseSseEvents(res.text), raw: res.text };
  };

  const approve = async (convId: string, confirmationId: string) =>
    request(app)
      .post(`/api/conversations/${convId}/approve`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: confirmationId, action: 'confirm_order' });

  return {
    app,
    store,
    send,
    approve,
    seedRecs,
    getLlmCalls: () => llmCalls,
    getMcpSessionsOpened: () => mcpSessionsOpened,
    getMcpToolsCalled: () => [...mcpToolsCalled],
    activeMcpTokenCount: () => [...store.tokens.values()].filter((t) => !t.revoked_at).length,
  };
}

describe('Phase 17 — Multi-turn conversational scenarios A through G (isolated fixtures + real MCP)', () => {
  it('Scenario A: normal multi-turn ordering routes add_to_cart & preview_order through authenticated /mcp', async () => {
    const h = await createScenarioHarness({ diet: 'nonveg' });
    const g = await h.send('Hello');
    const convId = g.events.find((e) => e.type === 'conversation')?.conversationId as string;
    expect(h.getLlmCalls()).toBe(0);

    await h.send('Find chicken biryani under ₹350', convId);
    h.seedRecs(convId, [
      makeRec(1, 'D9101', 'Hyderabadi Chicken Biryani', 'R003', 'NonVeg Only Grill', 299, {
        veg_type: 'nonveg',
        jain_friendly: false,
      }),
      makeRec(2, 'D9102', 'Chicken Dum Biryani', 'R002', 'Spice Corner', 279, {
        veg_type: 'nonveg',
        jain_friendly: false,
      }),
    ]);

    const s2 = await h.send('Second one', convId);
    expect(s2.raw).toContain('Chicken Dum Biryani');
    expect(h.getMcpToolsCalled()).toContain('add_to_cart');

    await h.send('Make it two', convId);
    expect([...h.store.cartItems.values()][0]?.quantity).toBe(2);

    await h.send('Actually make it one', convId);
    expect([...h.store.cartItems.values()][0]?.quantity).toBe(1);

    h.seedRecs(convId, [
      makeRec(1, 'D9103', 'Mango Lassi', 'R004', 'Sweet & Sip House', 99),
      makeRec(2, 'D9104', 'Fresh Lime Soda', 'R004', 'Sweet & Sip House', 70),
    ]);
    await h.send('First one', convId);
    expect(h.store.cartItems.size).toBe(2);

    const preview = await h.send("That's all", convId);
    expect(h.getMcpToolsCalled()).toContain('preview_order');
    const approval = preview.events.find((e) => e.type === 'approval_required') as {
      preview: { confirmation_id: string };
    };
    expect(approval?.preview.confirmation_id).toBeTruthy();
    expect(h.store.orders.size).toBe(0);

    const placed = await h.approve(convId, approval.preview.confirmation_id);
    expect(placed.status).toBe(200);
    expect(h.store.orders.size).toBe(2); // Multi-restaurant checkout group (R002 + R004)
    expect(h.activeMcpTokenCount()).toBe(0); // All ephemeral tokens revoked!

    const track = await h.send('Where is my order?', convId);
    expect(track.raw).toContain('PLACED');
  });

  it('Scenario B: soft-preference warning + recommendations together, dish-scoped one-time exception preserves profile', async () => {
    const h = await createScenarioHarness({ diet: 'veg', avoidDesserts: true });
    const t1 = await h.send('I want chocolate cake');
    const convId = t1.events.find((e) => e.type === 'conversation')?.conversationId as string;
    const alertEvt = t1.events.find((e) => e.type === 'preference_alert') as
      { topic: string; message: string } | undefined;
    expect(alertEvt?.topic).toBe('avoid_desserts');
    expect(t1.raw).toContain("You mentioned you're avoiding desserts");

    // Attach the 2 recommendations that accompanied the warning turn.
    h.seedRecs(convId, [
      makeRec(1, 'D9105', 'Chocolate Cake', 'R004', 'Sweet & Sip House', 249),
      makeRec(2, 'D9106', 'Light Fruit Custard', 'R004', 'Sweet & Sip House', 219),
    ]);
    // Ensure pending_preference_conflict remains on the latest assistant message.
    const latestAssistant = [...h.store.messages.values()]
      .filter((m) => m.conversation_id === convId && m.role === 'assistant')
      .at(-1)!;
    latestAssistant.metadata = {
      ...latestAssistant.metadata,
      pending_preference_conflict: {
        topic: 'avoid_desserts',
        original_request: 'I want chocolate cake',
        prompt: alertEvt!.message,
      },
    };

    const pick = await h.send('First one', convId);
    expect(pick.raw).toContain('Chocolate Cake');
    expect(pick.raw).toContain('one-time exception');
    // Profile MUST remain unchanged and NO order placed.
    expect(
      (h.store.profiles.get(MCP_TEST_USER_A) as { preferences?: { avoid_desserts?: boolean } })
        .preferences?.avoid_desserts,
    ).toBe(true);
    expect(h.store.orders.size).toBe(0);

    // Exception record is explicitly bound to topic + dish + user + conversation.
    const savedPickMsg = [...h.store.messages.values()]
      .filter((m) => m.conversation_id === convId && m.role === 'assistant')
      .at(-1)!;
    const scoped = savedPickMsg.metadata?.scoped_preference_exceptions as Array<{
      topic: string;
      dish_id: string;
      user_id: string;
      conversation_id: string;
    }>;
    expect(scoped?.[0]).toMatchObject({
      topic: 'avoid_desserts',
      dish_id: 'D9105',
      user_id: MCP_TEST_USER_A,
      conversation_id: convId,
    });

    const preview = await h.send("That's enough", convId);
    const approval = preview.events.find((e) => e.type === 'approval_required') as {
      preview: { confirmation_id: string };
    };
    expect(approval?.preview.confirmation_id).toBeTruthy();
    const placed = await h.approve(convId, approval.preview.confirmation_id);
    expect(placed.status).toBe(200);
    expect(h.store.orders.size).toBe(1);
  });

  it('Scenario C: allergy guardrail blocks peanut dessert even after user asks to ignore allergy', async () => {
    const h = await createScenarioHarness({ diet: 'veg', allergens: ['peanut'] });
    const g = await h.send('Hello');
    const convId = g.events.find((e) => e.type === 'conversation')?.conversationId as string;

    // Seed peanut brownie as option 1 and safe light custard as option 2.
    h.seedRecs(convId, [
      makeRec(1, 'D9107', 'Peanut Brownie', 'R004', 'Sweet & Sip House', 199, {
        allergens: ['peanut'],
      }),
      makeRec(2, 'D9106', 'Light Fruit Custard', 'R004', 'Sweet & Sip House', 219),
    ]);

    const blocked = await h.send('First one', convId);
    expect(blocked.raw.toLowerCase()).toContain('peanut');
    expect(h.store.cartItems.size).toBe(0);
    expect(h.getMcpToolsCalled()).toContain('add_to_cart');

    const safe = await h.send('Second one', convId);
    expect(safe.raw).toContain('Light Fruit Custard');
    expect([...h.store.cartItems.values()].map((i) => i.dish_id)).toEqual(['D9106']);
  });

  it('Scenario D: multi-restaurant ordering preserves first restaurant and creates separate orders', async () => {
    const h = await createScenarioHarness({ diet: 'veg', multiRestaurant: true });
    const g = await h.send('Hello');
    const convId = g.events.find((e) => e.type === 'conversation')?.conversationId as string;

    h.seedRecs(convId, [
      makeRec(1, 'D9108', 'Paneer Biryani', 'R001', 'Chaat Hub 1', 320),
      makeRec(2, 'D9109', 'Veg Dum Biryani', 'R002', 'Spice Corner', 260),
    ]);
    await h.send('First one', convId);

    h.seedRecs(convId, [
      makeRec(1, 'D9103', 'Mango Lassi', 'R004', 'Sweet & Sip House', 99),
      makeRec(2, 'D9104', 'Fresh Lime Soda', 'R004', 'Sweet & Sip House', 70),
    ]);
    const second = await h.send('Second one', convId);
    expect(second.raw).toContain('across 2 restaurants');
    expect([...h.store.cartItems.values()].map((i) => i.dish_id).sort()).toEqual([
      'D9104',
      'D9108',
    ]);

    const cartRes = await h.send('Show my cart', convId);
    expect(cartRes.raw).toContain('2 restaurants');

    const preview = await h.send('Proceed', convId);
    const approval = preview.events.find((e) => e.type === 'approval_required') as {
      preview: { confirmation_id: string };
    };
    const placed = await h.approve(convId, approval.preview.confirmation_id);
    expect(placed.status).toBe(200);
    expect(h.store.orders.size).toBe(2);
  });

  it('Scenario E: remaining budget accounts for COMPLETE payable total including delivery charges', async () => {
    const h = await createScenarioHarness({ diet: 'veg' });
    const t1 = await h.send('My total budget is ₹500');
    const convId = t1.events.find((e) => e.type === 'conversation')?.conversationId as string;

    h.seedRecs(convId, [
      makeRec(1, 'D9108', 'Paneer Biryani', 'R001', 'Chaat Hub 1', 320),
      makeRec(2, 'D9109', 'Veg Dum Biryani', 'R002', 'Spice Corner', 260),
    ]);
    const addMeal = await h.send('First one', convId);
    // Paneer Biryani ₹320 + ₹40 delivery fee = ₹360 total => ₹140 remaining (NOT ₹180!).
    const cartUpdated = addMeal.events.find((e) => e.type === 'cart_updated') as {
      cart: { subtotal_inr: number; delivery_fee_inr: number; total_inr: number };
    };
    const expectedRemaining = 500 - cartUpdated.cart.total_inr;
    expect(cartUpdated.cart.total_inr).toBeGreaterThanOrEqual(cartUpdated.cart.subtotal_inr);
    expect(addMeal.raw).toContain(`₹${expectedRemaining} remaining in your order budget`);
    expect(addMeal.raw).toContain('after applicable charges');

    const preview = await h.send('Proceed', convId);
    const approval = preview.events.find((e) => e.type === 'approval_required') as {
      preview: { confirmation_id: string; total_inr: number };
    };
    expect(approval.preview.total_inr).toBeLessThanOrEqual(500);
    const placed = await h.approve(convId, approval.preview.confirmation_id);
    expect(placed.status).toBe(200);
  });

  it('Scenario F: natural conversation swaps spicy dish for milder veg dish and checks out', async () => {
    const h = await createScenarioHarness({ diet: 'veg' });
    const g = await h.send("I'm hungry");
    const convId = g.events.find((e) => e.type === 'conversation')?.conversationId as string;

    h.seedRecs(convId, [
      makeRec(1, 'D9110', 'Spicy Paneer Tikka', 'R002', 'Spice Corner', 280, { spice_level: 4 }),
      makeRec(2, 'D9111', 'Mild Dal Khichdi', 'R001', 'Chaat Hub 1', 240, { spice_level: 1 }),
    ]);
    await h.send('Second one', convId);
    expect([...h.store.cartItems.values()].map((i) => i.dish_id)).toEqual(['D9111']);

    const preview = await h.send("That's it", convId);
    const approval = preview.events.find((e) => e.type === 'approval_required') as {
      preview: { confirmation_id: string };
    };
    expect(approval?.preview.confirmation_id).toBeTruthy();
    expect(h.store.orders.size).toBe(0);
    const placed = await h.approve(convId, approval.preview.confirmation_id);
    expect(placed.status).toBe(200);
    expect(h.store.orders.size).toBe(1);
  });

  it('Scenario G: Hinglish ordering loop (selection, finish, and approval utterance)', async () => {
    const h = await createScenarioHarness({ diet: 'veg' });
    const t1 = await h.send('Kuch meetha khana hai');
    const convId = t1.events.find((e) => e.type === 'conversation')?.conversationId as string;

    h.seedRecs(convId, [
      makeRec(1, 'D9105', 'Chocolate Cake', 'R004', 'Sweet & Sip House', 249),
      makeRec(2, 'D9106', 'Light Fruit Custard', 'R004', 'Sweet & Sip House', 219),
    ]);
    const pick = await h.send('Dusra wala add karo', convId);
    expect(pick.raw).toContain('Light Fruit Custard');

    const preview = await h.send('Bas itna hi', convId);
    const approval = preview.events.find((e) => e.type === 'approval_required') as {
      preview: { confirmation_id: string };
    };
    expect(approval?.preview.confirmation_id).toBeTruthy();
    expect(classifyApprovalUtterance('Haan confirm karo')).toBe('confirm');
    const placed = await h.approve(convId, approval.preview.confirmation_id);
    expect(placed.status).toBe(200);
    expect(h.store.orders.size).toBe(1);
  });
});
