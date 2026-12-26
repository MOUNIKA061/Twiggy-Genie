import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { generateRawMcpToken } from '../../src/services/mcpToken.service.js';
import {
  MCP_TEST_USER_A,
  MCP_TEST_USER_B,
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

async function connectClient(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'isolation-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  activeClients.push(client);
  return client;
}

describe('MCP multi-user isolation, session security & token revocation', () => {
  it('isolates carts, confirmations, orders, and cancellations across users and blocks revoked tokens immediately', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const tokenA = generateRawMcpToken().rawToken;
    const tokenB = generateRawMcpToken().rawToken;
    const tokenRowA = issueStoredMcpToken(store, MCP_TEST_USER_A, tokenA);
    issueStoredMcpToken(store, MCP_TEST_USER_B, tokenB);

    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    const app = createApp({
      env,
      routeDependencies: {
        getAdminClient: () => adminClient,
      },
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    const url = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const clientA = await connectClient(url, tokenA);
    const clientB = await connectClient(url, tokenB);

    // User A adds Masala Dosa (D0001); User B adds Mutton Biryani (D0051) concurrently.
    const [addA, addB] = await Promise.all([
      clientA.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } }),
      clientB.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0051', quantity: 1 } }),
    ]);

    expect(addA.isError).toBeFalsy();
    expect(addB.isError).toBeFalsy();

    // Concurrent view_cart calls never leak or cross-contaminate identities.
    const [cartA, cartB] = await Promise.all([
      clientA.callTool({ name: 'view_cart', arguments: {} }),
      clientB.callTool({ name: 'view_cart', arguments: {} }),
    ]);

    expect(
      (cartA.structuredContent as { items: Array<{ dish_id: string }> }).items.map(
        (i) => i.dish_id,
      ),
    ).toEqual(['D0001']);
    expect(
      (cartB.structuredContent as { items: Array<{ dish_id: string }> }).items.map(
        (i) => i.dish_id,
      ),
    ).toEqual(['D0051']);

    // User B previews order; User A cannot consume User B's confirmation_id.
    const previewB = await clientB.callTool({ name: 'preview_order', arguments: {} });
    const confirmationIdB = (previewB.structuredContent as { confirmation_id: string })
      .confirmation_id;

    const stealConf = await clientA.callTool({
      name: 'place_order',
      arguments: { confirmation_id: confirmationIdB },
    });
    expect(stealConf.isError).toBe(true);
    expect((stealConf.structuredContent as { error: string }).error).toBe('CONFIRMATION_INVALID');

    // User B places own order; User A cannot track or cancel it.
    const orderB = await clientB.callTool({
      name: 'place_order',
      arguments: { confirmation_id: confirmationIdB },
    });
    expect(orderB.isError).toBeFalsy();
    const orderIdB = (orderB.structuredContent as { order_id: string }).order_id;

    const trackSteal = await clientA.callTool({
      name: 'track_order',
      arguments: { order_id: orderIdB },
    });
    expect(trackSteal.isError).toBe(true);
    expect((trackSteal.structuredContent as { error: string }).error).toBe('ORDER_NOT_FOUND');

    const cancelSteal = await clientA.callTool({
      name: 'cancel_order',
      arguments: { order_id: orderIdB },
    });
    expect(cancelSteal.isError).toBe(true);
    expect((cancelSteal.structuredContent as { error: string }).error).toBe('ORDER_NOT_FOUND');

    // Spoofed user_id in tool args is rejected.
    const spoofed = await clientA.callTool({
      name: 'view_cart',
      arguments: { user_id: MCP_TEST_USER_B },
    });
    expect(spoofed.isError).toBe(true);

    // Revoke User A's token AFTER clientA is already connected.
    tokenRowA.revoked_at = new Date().toISOString();

    await expect(clientA.callTool({ name: 'view_cart', arguments: {} })).rejects.toThrow();

    // User B remains unaffected.
    const trackB = await clientB.callTool({
      name: 'track_order',
      arguments: { order_id: orderIdB },
    });
    expect(trackB.isError).toBeFalsy();
  });
});
