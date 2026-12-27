import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import {
  MCP_TEST_USER_A,
  MCP_TEST_USER_B,
  createInMemoryCommerceClient,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

function makeMultiApp(store: ReturnType<typeof seedMcpCommerceStore>, multiEnabled = true) {
  const adminClient = createInMemoryCommerceClient(store);
  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    MULTI_RESTAURANT_CART: multiEnabled ? 'true' : 'false',
  });
  return createApp({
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
    },
  });
}

describe('Phase 8.1 multi-restaurant cart, grouped checkout, atomic rollback & isolation', () => {
  it('supports adding dishes from 3 restaurants without clearing, updates/removes independently, and places grouped orders atomically', async () => {
    const store = seedMcpCommerceStore();
    // Add safe veg dishes on R002 and R004 (open)
    store.restaurants.set('R004', {
      id: 'R004',
      name: 'Sweet House 4',
      city: 'Bengaluru',
      cuisine: 'Desserts',
      description: 'Fresh sweets.',
      lat: 12.97,
      lng: 77.59,
      rating: 4.8,
      open_hours: '00:00-00:00',
      is_open: true,
      price_band: 2,
    });
    store.dishes.set('D9101', {
      id: 'D9101',
      restaurant_id: 'R002',
      name: 'Paneer Curry',
      price_paise: 24000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 2,
      prep_minutes: 15,
      rating: 4.5,
      is_available: true,
    });
    store.dishes.set('D9201', {
      id: 'D9201',
      restaurant_id: 'R004',
      name: 'Gulab Jamun',
      price_paise: 9000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 0,
      prep_minutes: 8,
      rating: 4.9,
      is_available: true,
    });

    const app = makeMultiApp(store);

    const a1 = await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    expect(a1.status).toBe(200);

    const a2 = await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9101', quantity: 1 });
    expect(a2.status).toBe(200);
    expect(a2.body.data.is_multi_restaurant).toBe(true);
    expect(a2.body.data.restaurant_groups).toHaveLength(2);

    const a3 = await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9201', quantity: 2 });
    expect(a3.status).toBe(200);
    expect(a3.body.data.restaurant_groups).toHaveLength(3);
    expect(a3.body.data.total_inr).toBe(250 + 240 + 180);

    // Update qty on R004 without disturbing R001 or R002
    const u = await request(app)
      .patch('/api/cart/items/D9201')
      .set('Authorization', 'Bearer jwt-a')
      .send({ quantity: 1 });
    expect(u.status).toBe(200);
    expect(u.body.data.total_inr).toBe(250 + 240 + 90);

    // Combined budget rejection across multi-restaurant total
    const over = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({ max_budget_inr: 500 });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('BUDGET_EXCEEDED');

    // Valid combined preview
    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({ max_budget_inr: 700 });
    expect(prev.status).toBe(200);
    expect(prev.body.data.is_multi_restaurant).toBe(true);
    expect(prev.body.data.restaurant_groups).toHaveLength(3);
    const confId = prev.body.data.confirmation_id as string;

    // Concurrent duplicate checkout requests -> exactly ONE succeeds, second gets 409!
    const [p1, p2] = await Promise.all([
      request(app)
        .post('/api/orders')
        .set('Authorization', 'Bearer jwt-a')
        .send({ confirmation_id: confId }),
      request(app)
        .post('/api/orders')
        .set('Authorization', 'Bearer jwt-a')
        .send({ confirmation_id: confId }),
    ]);
    const statuses = [p1.status, p2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Exactly 3 independent per-restaurant orders created under one shared checkout_group_id!
    const userOrders = [...store.orders.values()].filter((o) => o.user_id === MCP_TEST_USER_A);
    expect(userOrders).toHaveLength(3);
    expect(new Set(userOrders.map((o) => o.checkout_group_id)).size).toBe(1);

    // Historical price preservation: changing live menu price does NOT alter order snapshot!
    store.dishes.get('D0001')!.price_paise = 99900;
    const snap = store.orderItems.find((i) => i.dish_id === 'D0001');
    expect(snap?.unit_price_paise).toBe(25000);

    // Cross-user isolation: User B cannot view User A's orders
    const bView = await request(app)
      .get(`/api/orders/${userOrders[0]!.id}`)
      .set('Authorization', 'Bearer jwt-b');
    expect(bView.status).toBe(404);

    // Independent cancellation: cancel ONLY R001 order; R002 & R004 stay PLACED!
    const r1Order = userOrders.find((o) => o.restaurant_id === 'R001')!;
    const cancelRes = await request(app)
      .post(`/api/orders/${r1Order.id}/cancel`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ reason: 'Cancel just R001' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');
    expect(
      userOrders.filter((o) => o.restaurant_id !== 'R001').every((o) => o.status === 'PLACED'),
    ).toBe(true);
  });

  it('rolls back completely leaving zero partial orders if one restaurant closes before checkout', async () => {
    const store = seedMcpCommerceStore();
    store.dishes.set('D9101', {
      id: 'D9101',
      restaurant_id: 'R002',
      name: 'Paneer Curry',
      price_paise: 24000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 2,
      prep_minutes: 15,
      rating: 4.5,
      is_available: true,
    });
    const app = makeMultiApp(store);

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9101', quantity: 1 });

    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    expect(prev.status).toBe(200);

    // Close R002 after preview -> MUST roll back ENTIRE grouped checkout!
    store.restaurants.get('R002')!.is_open = false;

    const place = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prev.body.data.confirmation_id });
    expect(place.status).toBe(409);
    expect(place.body.error.code).toBe('RESTAURANT_CLOSED');
    expect(store.orders.size).toBe(0);
    expect(store.cartItems.size).toBe(2);
  });

  it('rejects allergen conflict in second restaurant and enforces high-value approval across combined total', async () => {
    const store = seedMcpCommerceStore();
    store.dishes.set('D9101', {
      id: 'D9101',
      restaurant_id: 'R002',
      name: 'Feast Platter',
      price_paise: 190000, // ₹1,900 + ₹250 = ₹2,150 (> ₹2,000 combined!)
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 1,
      prep_minutes: 20,
      rating: 4.8,
      is_available: true,
    });
    const app = makeMultiApp(store);

    // Peanut dish on R001 rejected
    const bad = await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0002', quantity: 1 });
    expect(bad.status).toBe(422);

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9101', quantity: 1 });

    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    expect(prev.status).toBe(200);
    expect(prev.body.data.requires_high_value_approval).toBe(true);

    // Placing without high-value Step 1 approval fails
    const blocked = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prev.body.data.confirmation_id });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('HIGH_VALUE_APPROVAL_REQUIRED');
    expect(store.orders.size).toBe(0);
  });

  it('preserves existing multi-restaurant carts, pending confirmations, and grouped orders when MULTI_RESTAURANT_CART is rolled back to false', async () => {
    const store = seedMcpCommerceStore();
    store.restaurants.set('R004', {
      id: 'R004',
      name: 'Sweet House 4',
      city: 'Bengaluru',
      cuisine: 'Desserts',
      description: 'Fresh sweets.',
      lat: 12.97,
      lng: 77.59,
      rating: 4.8,
      open_hours: '00:00-00:00',
      is_open: true,
      price_band: 2,
    });
    store.dishes.set('D9101', {
      id: 'D9101',
      restaurant_id: 'R002',
      name: 'Paneer Curry',
      price_paise: 24000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 2,
      prep_minutes: 15,
      rating: 4.5,
      is_available: true,
    });
    store.dishes.set('D9201', {
      id: 'D9201',
      restaurant_id: 'R004',
      name: 'Gulab Jamun',
      price_paise: 9000,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      spice_level: 0,
      prep_minutes: 8,
      rating: 4.9,
      is_available: true,
    });

    // Step 1: With flag ON, place one grouped 2-restaurant order.
    const appOn = makeMultiApp(store, true);
    await request(appOn)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    await request(appOn)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9101', quantity: 1 });
    const prev1 = await request(appOn)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const placed1 = await request(appOn)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prev1.body.data.confirmation_id });
    expect(placed1.status).toBe(201);
    const priorOrders = [...store.orders.values()].filter((o) => o.user_id === MCP_TEST_USER_A);
    expect(priorOrders).toHaveLength(2);

    // Step 2: Build a second active multi-restaurant cart + pending confirmation before rollback.
    await request(appOn)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    await request(appOn)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9101', quantity: 1 });
    const pendingPreview = await request(appOn)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    expect(pendingPreview.status).toBe(200);
    expect(pendingPreview.body.data.is_multi_restaurant).toBe(true);

    // Step 3: Restart backend with MULTI_RESTAURANT_CART=false sharing the same database state.
    const appOff = makeMultiApp(store, false);

    // Existing grouped orders remain readable, trackable, and independently cancellable.
    const listRes = await request(appOff).get('/api/orders').set('Authorization', 'Bearer jwt-a');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.orders).toHaveLength(2);

    const trackRes = await request(appOff)
      .get(`/api/orders/${priorOrders[0]!.id}`)
      .set('Authorization', 'Bearer jwt-a');
    expect(trackRes.status).toBe(200);

    const cancelRes = await request(appOff)
      .post(`/api/orders/${priorOrders[0]!.id}/cancel`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ reason: 'Rollback check' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');
    expect(store.orders.get(priorOrders[1]!.id)?.status).toBe('PLACED');

    // Existing multi-restaurant cart items are NOT silently deleted.
    const cartRes = await request(appOff).get('/api/cart').set('Authorization', 'Bearer jwt-a');
    expect(cartRes.status).toBe(200);
    expect(cartRes.body.data.is_multi_restaurant).toBe(true);
    expect(cartRes.body.data.restaurant_groups).toHaveLength(2);

    // Adding a 3rd restaurant under flag OFF returns clear conflict recovery message (no wipe).
    const conflictRes = await request(appOff)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D9201', quantity: 1 });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error.code).toBe('CART_RESTAURANT_CONFLICT');
    expect(conflictRes.body.error.message).toMatch(/multiple restaurants/i);
    expect(store.cartItems.size).toBe(2);

    // Pending multi-restaurant confirmation still completes atomically (never drops a restaurant).
    const confirmPending = await request(appOff)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: pendingPreview.body.data.confirmation_id });
    expect(confirmPending.status).toBe(201);
    const totalAfter = [...store.orders.values()].filter((o) => o.user_id === MCP_TEST_USER_A);
    expect(totalAfter).toHaveLength(4);
    expect(new Set(totalAfter.map((o) => o.checkout_group_id)).size).toBe(2);
  });

  it('places a 1-restaurant order cleanly when MULTI_RESTAURANT_CART=true (carts.restaurant_id is null)', async () => {
    const store = seedMcpCommerceStore();
    const app = makeMultiApp(store, true);

    const add = await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    expect(add.status).toBe(200);
    expect(add.body.data.is_multi_restaurant).toBe(false);

    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    expect(prev.status).toBe(200);

    const placed = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prev.body.data.confirmation_id });
    expect(placed.status).toBe(201);
    expect(placed.body.data.status).toBe('PLACED');
    expect(placed.body.data.checkout_group_id).toBeTruthy();
    const history = await request(app).get('/api/orders').set('Authorization', 'Bearer jwt-a');
    expect(history.body.data.orders).toEqual([
      expect.objectContaining({
        id: placed.body.data.id,
        checkout_group_id: placed.body.data.checkout_group_id,
      }),
    ]);

    const replay = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: prev.body.data.confirmation_id });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe('CONFIRMATION_USED');
  });
});
