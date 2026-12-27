import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createGenieMcpSession } from '../../src/genie/mcpClient.js';
import { loadActivePendingApproval } from '../../src/genie/approvalController.js';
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

async function setupApprovalApp() {
  let currentTime = new Date();
  const store = seedMcpCommerceStore(currentTime);
  const adminClient = createInMemoryCommerceClient(store, () => currentTime);
  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CONFIRMATION_TTL_SECONDS: '300',
    HIGH_VALUE_ORDER_THRESHOLD: '2000',
  });

  // Start ephemeral HTTP server so Genie approvalController invokes the REAL /mcp endpoint.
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
      now: () => currentTime,
      genie: {
        createMcpSession: (userId) =>
          createGenieMcpSession({
            env,
            adminClient,
            userId,
            mcpEndpointUrl: mcpUrl,
            now: currentTime,
          }),
      },
    },
  });

  activeServer = await new Promise<Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

  // Create owned conversations for User A and User B.
  const convA = await adminClient
    .from('conversations')
    .insert({ user_id: MCP_TEST_USER_A, title: 'Alice order chat' })
    .select('id')
    .single();
  const convB = await adminClient
    .from('conversations')
    .insert({ user_id: MCP_TEST_USER_B, title: 'Bob order chat' })
    .select('id')
    .single();

  return {
    app,
    store,
    convAId: convA.data!.id as string,
    convBId: convB.data!.id as string,
    advanceSeconds: (s: number) => {
      currentTime = new Date(currentTime.getTime() + s * 1000);
    },
  };
}

describe('Genie trusted approval controller & conversation isolation', () => {
  it('enforces ownership, prevents duplicate/concurrent confirms, and executes place_order through real MCP', async () => {
    const h = await setupApprovalApp();

    // Cross-user conversation read/rename/delete blocked with 404.
    expect(
      (
        await request(h.app)
          .get(`/api/conversations/${h.convAId}`)
          .set('Authorization', 'Bearer jwt-b')
      ).status,
    ).toBe(404);
    expect(
      (
        await request(h.app)
          .patch(`/api/conversations/${h.convAId}`)
          .set('Authorization', 'Bearer jwt-b')
          .send({ title: 'Hijack' })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(h.app)
          .delete(`/api/conversations/${h.convAId}`)
          .set('Authorization', 'Bearer jwt-b')
      ).status,
    ).toBe(404);

    // User A adds item and creates preview.
    await request(h.app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });
    const prevRes = await request(h.app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const confId = prevRes.body.data.confirmation_id as string;

    // User B cannot approve User A's confirmation.
    const crossApprove = await request(h.app)
      .post(`/api/conversations/${h.convBId}/approve`)
      .set('Authorization', 'Bearer jwt-b')
      .send({ confirmation_id: confId, action: 'confirm_order' });
    expect(crossApprove.status).toBe(404);
    expect(h.store.orders.size).toBe(0);

    // Concurrent double-click confirm creates ONLY ONE order.
    const [r1, r2] = await Promise.all([
      request(h.app)
        .post(`/api/conversations/${h.convAId}/approve`)
        .set('Authorization', 'Bearer jwt-a')
        .send({ confirmation_id: confId, action: 'confirm_order' }),
      request(h.app)
        .post(`/api/conversations/${h.convAId}/approve`)
        .set('Authorization', 'Bearer jwt-a')
        .send({ confirmation_id: confId, action: 'confirm_order' }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(h.store.orders.size).toBe(1);

    // Ephemeral Genie MCP token was immediately revoked after place_order.
    const activeGenieTokens = [...h.store.tokens.values()].filter(
      (t) => t.label === 'genie-ephemeral' && !t.revoked_at,
    );
    expect(activeGenieTokens).toHaveLength(0);
  });

  it('requires TWO distinct steps for high-value orders (> ₹2,000), rejects expired/stale/declined previews', async () => {
    const h = await setupApprovalApp();

    // High-value dish D0006 (₹2,500)
    await request(h.app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0006', quantity: 1 });
    const hvPrev = await request(h.app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const hvConfId = hvPrev.body.data.confirmation_id as string;

    // Single confirm_order MUST fail until separate approve_high_value step occurs.
    const blocked = await request(h.app)
      .post(`/api/conversations/${h.convAId}/approve`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: hvConfId, action: 'confirm_order' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('HIGH_VALUE_APPROVAL_REQUIRED');
    expect(h.store.orders.size).toBe(0);

    // Separate step 1: approve_high_value
    const step1 = await request(h.app)
      .post(`/api/conversations/${h.convAId}/approve`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: hvConfId, action: 'approve_high_value' });
    expect(step1.status).toBe(200);
    expect(step1.body.data.high_value_approved).toBe(true);
    expect(h.store.orders.size).toBe(0); // Still not placed!

    // Mutate cart after preview -> stale approval rejected
    await request(h.app)
      .patch('/api/cart/items/D0006')
      .set('Authorization', 'Bearer jwt-a')
      .send({ quantity: 2 });
    const stale = await request(h.app)
      .post(`/api/conversations/${h.convAId}/approve`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: hvConfId, action: 'confirm_order' });
    expect(stale.status).toBe(409);

    // Decline flow revokes confirmation and creates no order
    const declinePrev = await request(h.app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const declineConfId = declinePrev.body.data.confirmation_id as string;
    const declined = await request(h.app)
      .post(`/api/conversations/${h.convAId}/approve`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: declineConfId, action: 'decline_order' });
    expect(declined.status).toBe(200);
    expect(declined.body.data.state).toBe('REJECTED');

    // Expired confirmation rejected
    const expPrev = await request(h.app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const expConfId = expPrev.body.data.confirmation_id as string;
    h.advanceSeconds(301);
    const expired = await request(h.app)
      .post(`/api/conversations/${h.convAId}/approve`)
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: expConfId, action: 'confirm_order' });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe('CONFIRMATION_EXPIRED');
    expect(h.store.orders.size).toBe(0);
  });

  it('rebuilds pending approval previews with real dish names, delivery fee, and ETA (never raw IDs or placeholders)', async () => {
    const h = await setupApprovalApp();
    const adminClient = createInMemoryCommerceClient(h.store);

    await request(h.app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 2 });

    const prevRes = await request(h.app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    expect(prevRes.status).toBe(200);
    const original = prevRes.body.data;

    const rebuilt = await loadActivePendingApproval(
      adminClient,
      MCP_TEST_USER_A,
      h.convAId,
      original.confirmation_id as string,
      2000,
    );

    expect(rebuilt).not.toBeNull();
    expect(rebuilt!.restaurant_name).toBe(original.restaurant.name);
    expect(rebuilt!.items[0]?.name).toBe('Masala Dosa');
    expect(rebuilt!.items[0]?.name).not.toBe('D0001');
    expect(rebuilt!.items[0]?.quantity).toBe(2);
    expect(rebuilt!.subtotal_inr).toBe(original.subtotal_inr);
    expect(rebuilt!.delivery_fee_inr).toBe(original.delivery_fee_inr);
    expect(rebuilt!.total_inr).toBe(original.total_inr);
    expect(rebuilt!.estimated_delivery_minutes).toBe(original.estimated_delivery_minutes);
  });
});
