import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { classifyApprovalUtterance } from '@twiggy/shared';
import {
  MCP_TEST_USER_A,
  createInMemoryCommerceClient,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

describe('P0 checkout snapshot override fix & contextual approval phrases', () => {
  it('succeeds on placeOrder when preview_order used an explicit delivery_address override different from profile.address', async () => {
    const store = seedMcpCommerceStore();
    const prof = store.profiles.get(MCP_TEST_USER_A)!;
    prof.address = 'Old Saved Home 18';
    const adminClient = createInMemoryCommerceClient(store);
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
      },
    });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });

    // Preview overrides delivery_address to a 26-char address != 18-char profile.address
    const previewRes = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({ delivery_address: 'New Override Office St 26!' });
    expect(previewRes.status).toBe(200);
    const confId = previewRes.body.data.confirmation_id as string;

    // MUST succeed (previously failed with CONFIRMATION_MISMATCH!).
    const placeRes = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: confId });
    expect(placeRes.status).toBe(201);
    expect(placeRes.body.data.status).toBe('PLACED');
  });

  it('still rejects placeOrder when saved profile.address actually changes after preview', async () => {
    const store = seedMcpCommerceStore();
    const prof = store.profiles.get(MCP_TEST_USER_A)!;
    prof.address = 'Original Home 12';
    const adminClient = createInMemoryCommerceClient(store);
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
      },
    });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', 'Bearer jwt-a')
      .send({ dish_id: 'D0001', quantity: 1 });

    const previewRes = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', 'Bearer jwt-a')
      .send({});
    const confId = previewRes.body.data.confirmation_id as string;

    // Mutate saved address AFTER preview
    prof.address = 'Different Address 99';

    const placeRes = await request(app)
      .post('/api/orders')
      .set('Authorization', 'Bearer jwt-a')
      .send({ confirmation_id: confId });
    expect(placeRes.status).toBe(409);
    expect(placeRes.body.error.code).toBe('CONFIRMATION_MISMATCH');
  });

  it('recognizes explicit contextual confirmations while rejecting negated/uncertain phrases', () => {
    for (const yes of [
      'Confirm',
      'Yes',
      'Yes, please',
      'Confirm my order',
      'Yes, place it',
      'Go ahead',
      'Place the order',
      'Haan, confirm karo',
    ]) {
      expect(classifyApprovalUtterance(yes, 0.92), `Expected confirm for "${yes}"`).toBe('confirm');
    }

    for (const no of ["Don't confirm", 'Cancel', 'No', 'Wait', 'Nahi']) {
      expect(classifyApprovalUtterance(no, 0.95), `Expected decline for "${no}"`).toBe('decline');
    }

    for (const amb of ['Maybe', 'I think so', 'What is the total?', 'Confirm?']) {
      expect(classifyApprovalUtterance(amb, 0.95), `Expected ambiguous for "${amb}"`).toBe(
        'ambiguous',
      );
    }

    expect(classifyApprovalUtterance('Confirm', 0.4)).toBe('ambiguous');
  });
});
