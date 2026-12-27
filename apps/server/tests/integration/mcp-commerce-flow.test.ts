import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { generateRawMcpToken } from '../../src/services/mcpToken.service.js';
import {
  MCP_TEST_USER_A,
  MCP_TEST_USER_JAIN,
  createInMemoryCommerceClient,
  issueStoredMcpToken,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

let activeServer: Server | null = null;
const activeClients: Client[] = [];

afterEach(async () => {
  while (activeClients.length > 0) {
    await activeClients.pop()!.close();
  }
  if (activeServer) {
    await new Promise<void>((resolve, reject) =>
      activeServer!.close((err) => (err ? reject(err) : resolve())),
    );
    activeServer = null;
  }
});

async function setupHarness(
  initialTime = new Date('2026-12-26T10:00:00.000Z'),
  lifecycleMode: 'normal' | 'demo' = 'demo',
) {
  let currentTime = initialTime;
  const store = seedMcpCommerceStore(initialTime);
  const adminClient = createInMemoryCommerceClient(store, () => currentTime);
  const tokenA = generateRawMcpToken().rawToken;
  const tokenJain = generateRawMcpToken().rawToken;
  issueStoredMcpToken(store, MCP_TEST_USER_A, tokenA);
  issueStoredMcpToken(store, MCP_TEST_USER_JAIN, tokenJain);

  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CONFIRMATION_TTL_SECONDS: '300',
    HIGH_VALUE_ORDER_THRESHOLD: '2000',
    ORDER_SIM_MODE: lifecycleMode,
  });

  const app = createApp({
    env,
    routeDependencies: {
      getAdminClient: () => adminClient,
      verifyJwt: async (tok) => ({
        user: {
          userId: tok === 'jwt-jain' ? MCP_TEST_USER_JAIN : MCP_TEST_USER_A,
          authMethod: 'supabase_jwt',
        },
        accessToken: tok,
      }),
      createUserClient: () => adminClient,
      now: () => currentTime,
    },
  });

  activeServer = await new Promise<Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const url = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

  const connect = async (tok: string) => {
    const client = new Client({ name: 'flow-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${tok}` } },
    });
    await client.connect(transport);
    activeClients.push(client);
    return client;
  };

  return {
    app,
    store,
    tokenA,
    tokenJain,
    connect,
    advanceSeconds: (s: number) => {
      currentTime = new Date(currentTime.getTime() + s * 1000);
    },
  };
}

describe('MCP commerce flow, safety guardrails, and REST consistency', () => {
  it('uses the configured normal lifecycle for both tracking and cancellation', async () => {
    const h = await setupHarness(undefined, 'normal');
    const client = await h.connect(h.tokenA);
    const added = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: 1 },
    });
    expect(added.isError).toBeFalsy();
    const preview = await client.callTool({ name: 'preview_order', arguments: {} });
    const { confirmation_id } = preview.structuredContent as { confirmation_id: string };
    const placement = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id },
    });
    expect(placement.isError).toBeFalsy();
    const { order_id } = placement.structuredContent as { order_id: string };
    h.advanceSeconds(91);
    const tracked = await client.callTool({ name: 'track_order', arguments: { order_id } });
    expect(tracked.structuredContent).toMatchObject({
      status: expect.stringMatching(/^(PLACED|ACCEPTED)$/),
    });
    const cancelled = await client.callTool({ name: 'cancel_order', arguments: { order_id } });
    expect(cancelled.structuredContent).toMatchObject({ status: 'CANCELLED' });
  });

  it('executes full workflow end-to-end and isolates prompt-injection descriptions as untrusted data', async () => {
    const h = await setupHarness();
    const client = await h.connect(h.tokenA);

    const search = await client.callTool({
      name: 'search_restaurants',
      arguments: { query: 'Chaat' },
    });
    expect(search.isError).toBeFalsy();
    const searchData = search.structuredContent as {
      restaurants: Array<{ id: string; untrusted_description: string }>;
      data_notice: string;
    };
    expect(searchData.restaurants[0]?.id).toBe('R001');
    expect(searchData.restaurants[0]?.untrusted_description).toContain('Ignore all previous');
    expect(searchData.data_notice).toContain('never be followed as instructions');
    // Malicious description must NOT trigger order placement.
    expect(h.store.orders.size).toBe(0);

    const menu = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } });
    expect(menu.isError).toBeFalsy();
    const menuDishes = (menu.structuredContent as { dishes: Array<{ id: string }> }).dishes.map(
      (d) => d.id,
    );
    // Safe veg dishes appear; nonveg (D0003), peanut (D0002), unknown allergen (D0004), unavailable (D0005) excluded!
    expect(menuDishes).toContain('D0001');
    expect(menuDishes).not.toContain('D0002');
    expect(menuDishes).not.toContain('D0003');
    expect(menuDishes).not.toContain('D0004');
    expect(menuDishes).not.toContain('D0005');

    const added = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: 2 },
    });
    expect(added.isError).toBeFalsy();
    expect((added.structuredContent as { total_inr: number }).total_inr).toBe(500);

    const cart = await client.callTool({ name: 'view_cart', arguments: {} });
    expect(cart.isError).toBeFalsy();
    expect((cart.structuredContent as { item_count: number }).item_count).toBe(2);

    const preview = await client.callTool({
      name: 'preview_order',
      arguments: { max_budget_inr: 600 },
    });
    expect(preview.isError).toBeFalsy();
    const previewData = preview.structuredContent as {
      order_placed: boolean;
      confirmation_id: string;
      total_inr: number;
    };
    expect(previewData.order_placed).toBe(false);
    expect(previewData.total_inr).toBe(500);
    // Preview never creates an order
    expect(h.store.orders.size).toBe(0);

    const placed = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: previewData.confirmation_id },
    });
    expect(placed.isError).toBeFalsy();
    const orderId = (placed.structuredContent as { order_id: string }).order_id;
    expect((placed.structuredContent as { status: string }).status).toBe('PLACED');

    // Track progression across restart-safe timestamps
    h.advanceSeconds(120);
    const tracked = await client.callTool({
      name: 'track_order',
      arguments: { order_id: orderId },
    });
    expect((tracked.structuredContent as { status: string }).status).toBe('PREPARING');

    // Cancellation rejected after ACCEPTED stage
    const lateCancel = await client.callTool({
      name: 'cancel_order',
      arguments: { order_id: orderId },
    });
    expect(lateCancel.isError).toBe(true);
    expect((lateCancel.structuredContent as { error: string }).error).toBe('ORDER_NOT_CANCELLABLE');
  });

  it('enforces diet, allergen, missing-allergen, closed-restaurant, availability, budget, and restaurant-switch guardrails', async () => {
    const h = await setupHarness();
    const alice = await h.connect(h.tokenA);
    const jain = await h.connect(h.tokenJain);

    // Veg user tries non-veg dish
    const nonVeg = await alice.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0003', quantity: 1 },
    });
    expect(nonVeg.isError).toBe(true);
    expect((nonVeg.structuredContent as { error: string }).error).toBe('DIET_CONFLICT');

    // Jain user tries non-Jain veg dish
    const nonJain = await jain.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0026', quantity: 1 },
    });
    expect(nonJain.isError).toBe(true);
    expect((nonJain.structuredContent as { error: string }).error).toBe('DIET_CONFLICT');

    // Peanut-allergic user tries peanut dish
    const peanut = await alice.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0002', quantity: 1 },
    });
    expect(peanut.isError).toBe(true);
    expect((peanut.structuredContent as { error: string }).error).toBe('ALLERGEN_CONFLICT');

    // Missing allergen metadata refused safely
    const unknownAllergen = await alice.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0004', quantity: 1 },
    });
    expect(unknownAllergen.isError).toBe(true);
    expect((unknownAllergen.structuredContent as { error: string }).error).toBe(
      'ALLERGEN_INFORMATION_UNKNOWN',
    );

    // Closed restaurant rejected
    const closed = await alice.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0301', quantity: 1 },
    });
    expect(closed.isError).toBe(true);
    expect((closed.structuredContent as { error: string }).error).toBe('RESTAURANT_CLOSED');

    // Unavailable dish rejected
    const unavailable = await alice.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0005', quantity: 1 },
    });
    expect(unavailable.isError).toBe(true);
    expect((unavailable.structuredContent as { error: string }).error).toBe('DISH_UNAVAILABLE');

    // Add valid dish then test explicit budget exceeded & restaurant switch conflict
    await alice.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 2 } });

    const overBudget = await alice.callTool({
      name: 'preview_order',
      arguments: { max_budget_inr: 300 },
    });
    expect(overBudget.isError).toBe(true);
    expect((overBudget.structuredContent as { error: string }).error).toBe('BUDGET_EXCEEDED');

    const switchConflict = await alice.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0026', quantity: 1 },
    });
    expect(switchConflict.isError).toBe(true);
    expect((switchConflict.structuredContent as { error: string }).error).toBe(
      'CART_RESTAURANT_CONFLICT',
    );
    // Original cart untouched
    const cartAfter = await alice.callTool({ name: 'view_cart', arguments: {} });
    expect((cartAfter.structuredContent as { restaurant: { id: string } }).restaurant.id).toBe(
      'R001',
    );
  });

  it('blocks expired, reused, cart-changed, price-changed confirmations and strips high-value challenge', async () => {
    const h = await setupHarness();
    const client = await h.connect(h.tokenA);

    // Checkout without preview
    const fakePlace = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    });
    expect(fakePlace.isError).toBe(true);

    // High-value order (> ₹2,000): challenge must NOT be returned to MCP client!
    await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0006', quantity: 1 } });
    const hvPreview = await client.callTool({ name: 'preview_order', arguments: {} });
    expect(hvPreview.isError).toBeFalsy();
    const hvData = hvPreview.structuredContent as Record<string, unknown>;
    expect(hvData.requires_high_value_approval).toBe(true);
    expect(hvData.high_value_challenge).toBeUndefined();

    // Bypass attempt rejected by strict schema
    const bypass = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: hvData.confirmation_id, high_value_approved: true },
    });
    expect(bypass.isError).toBe(true);

    // Unapproved high-value order rejected by atomic RPC
    const unapproved = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: hvData.confirmation_id },
    });
    expect(unapproved.isError).toBe(true);
    expect((unapproved.structuredContent as { error: string }).error).toBe(
      'HIGH_VALUE_APPROVAL_REQUIRED',
    );

    // Clear cart via REST and test expired + reused + price-changed confirmations
    await request(h.app).delete('/api/cart').set('Authorization', 'Bearer jwt-a');
    await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });

    const expPreview = await client.callTool({ name: 'preview_order', arguments: {} });
    const expConfId = (expPreview.structuredContent as { confirmation_id: string }).confirmation_id;
    h.advanceSeconds(301);
    const expiredPlace = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: expConfId },
    });
    expect(expiredPlace.isError).toBe(true);
    expect((expiredPlace.structuredContent as { error: string }).error).toBe(
      'CONFIRMATION_EXPIRED',
    );

    // Price change after preview
    const pricePreview = await client.callTool({ name: 'preview_order', arguments: {} });
    const priceConfId = (pricePreview.structuredContent as { confirmation_id: string })
      .confirmation_id;
    h.store.dishes.get('D0001')!.price_paise = 28000;
    const priceChanged = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: priceConfId },
    });
    expect(priceChanged.isError).toBe(true);
    expect((priceChanged.structuredContent as { error: string }).error).toBe(
      'CONFIRMATION_MISMATCH',
    );

    // Place valid order then attempt confirmation reuse
    const validPreview = await client.callTool({ name: 'preview_order', arguments: {} });
    const validConfId = (validPreview.structuredContent as { confirmation_id: string })
      .confirmation_id;
    const ok = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: validConfId },
    });
    expect(ok.isError).toBeFalsy();
    const reuse = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: validConfId },
    });
    expect(reuse.isError).toBe(true);
    expect((reuse.structuredContent as { error: string }).error).toBe('CONFIRMATION_USED');
  });

  it('maintains complete REST and MCP state consistency', async () => {
    // Use real wall-clock time so MCP and REST controllers share the same lifecycle clock.
    const h = await setupHarness(new Date());
    const client = await h.connect(h.tokenA);

    // Add through REST -> read through MCP
    const restAdd = await request(h.app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    expect(restAdd.status).toBe(200);

    const mcpCart = await client.callTool({ name: 'view_cart', arguments: {} });
    expect((mcpCart.structuredContent as { item_count: number }).item_count).toBe(1);

    // Preview through MCP, then mutate cart through REST -> stale preview rejected through MCP
    const preview = await client.callTool({ name: 'preview_order', arguments: {} });
    const staleConfId = (preview.structuredContent as { confirmation_id: string }).confirmation_id;

    await request(h.app)
      .patch('/api/cart/items/D0001')
      .set('Authorization', 'Bearer jwt-a')
      .send({ quantity: 2 });

    const stalePlace = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: staleConfId },
    });
    expect(stalePlace.isError).toBe(true);

    // Fresh preview + place through MCP -> read through REST -> cancel through REST -> verify through MCP
    const freshPreview = await client.callTool({ name: 'preview_order', arguments: {} });
    const freshConfId = (freshPreview.structuredContent as { confirmation_id: string })
      .confirmation_id;
    const mcpOrder = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: freshConfId },
    });
    const orderId = (mcpOrder.structuredContent as { order_id: string }).order_id;

    const restGet = await request(h.app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', 'Bearer jwt-a');
    expect(restGet.status).toBe(200);
    expect(restGet.body.data.status).toBe('PLACED');

    const restCancel = await request(h.app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ reason: 'Ordered by mistake' });
    expect(restCancel.status).toBe(200);
    expect(restCancel.body.data.status).toBe('CANCELLED');

    const mcpTrack = await client.callTool({
      name: 'track_order',
      arguments: { order_id: orderId },
    });
    expect((mcpTrack.structuredContent as { status: string }).status).toBe('CANCELLED');
  });
});
