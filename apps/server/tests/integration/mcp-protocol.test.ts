import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { MCP_TOOL_NAMES } from '@twiggy/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { generateRawMcpToken } from '../../src/services/mcpToken.service.js';
import {
  MCP_TEST_USER_A,
  createInMemoryCommerceClient,
  issueStoredMcpToken,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

let activeServer: Server | null = null;
let activeClient: Client | null = null;

afterEach(async () => {
  if (activeClient) {
    await activeClient.close();
    activeClient = null;
  }
  if (activeServer) {
    await new Promise<void>((resolve, reject) =>
      activeServer!.close((err) => (err ? reject(err) : resolve())),
    );
    activeServer = null;
  }
});

async function startTestMcpServer() {
  const store = seedMcpCommerceStore();
  const adminClient = createInMemoryCommerceClient(store);
  const token = generateRawMcpToken().rawToken;
  issueStoredMcpToken(store, MCP_TEST_USER_A, token);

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
  const port = (activeServer.address() as AddressInfo).port;
  return { app, url: `http://127.0.0.1:${port}/mcp`, token };
}

describe('MCP Streamable HTTP protocol integration (official @modelcontextprotocol/client)', () => {
  it('connects, discovers all 8 required tools with annotations and schemas, and executes a tool', async () => {
    const { url, token } = await startTestMcpServer();

    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });

    const client = new Client({ name: 'twiggy-protocol-test', version: '1.0.0' });
    activeClient = client;

    await client.connect(transport);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([...MCP_TOOL_NAMES].sort());
    for (const entry of listed.tools) {
      expect(entry.inputSchema.type).toBe('object');
      expect(entry.outputSchema?.type).toBe('object');
      expect(Object.keys(entry.outputSchema?.properties ?? {}).length).toBeGreaterThan(0);
    }

    const byName = new Map(listed.tools.map((t) => [t.name, t]));
    expect(byName.get('search_restaurants')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('get_menu')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('view_cart')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('track_order')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('add_to_cart')?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get('add_to_cart')?.annotations?.idempotentHint).toBe(false);
    expect(byName.get('place_order')?.annotations?.destructiveHint).toBe(true);
    expect(byName.get('place_order')?.annotations?.idempotentHint).toBe(false);
    expect(byName.get('cancel_order')?.annotations?.destructiveHint).toBe(true);

    // Execute search_restaurants over real HTTP Streamable transport
    const res = await client.callTool({
      name: 'search_restaurants',
      arguments: { city: 'Bengaluru', max_price: 300 },
    });
    expect(res.isError).toBeFalsy();
    const payload = res.structuredContent as { restaurants: Array<{ id: string }> };
    expect(payload.restaurants.some((r) => r.id === 'R001')).toBe(true);
    // R003 has only non-veg mutton biryani, excluded for veg+peanut user Alice
    expect(payload.restaurants.some((r) => r.id === 'R003')).toBe(false);

    // Invalid tool arguments return a tool error (never crash server)
    const badArgs = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: -3 },
    });
    expect(badArgs.isError).toBe(true);

    // Unknown tool returns protocol error
    await expect(client.callTool({ name: 'non_existent_tool', arguments: {} })).rejects.toThrow();
  });

  it('supports 2025-era Streamable HTTP initialize, notifications/initialized, ping, and tools/list', async () => {
    const { app, token } = await startTestMcpServer();
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    };

    const initRes = await request(app)
      .post('/mcp')
      .set(headers)
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'legacy-test-client', version: '1.0.0' },
        },
      });

    expect(initRes.status).toBe(200);
    const initJson =
      typeof initRes.body === 'object' && Object.keys(initRes.body).length > 0
        ? initRes.body
        : JSON.parse(
            initRes.text
              .split('\n')
              .find((l) => l.startsWith('data:'))!
              .slice(5)
              .trim(),
          );
    expect(initJson.result.serverInfo.name).toBe('twiggy-genie');

    const notifRes = await request(app)
      .post('/mcp')
      .set(headers)
      .set('MCP-Protocol-Version', '2025-03-26')
      .send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect([200, 202, 204]).toContain(notifRes.status);

    const pingRes = await request(app)
      .post('/mcp')
      .set(headers)
      .set('MCP-Protocol-Version', '2025-03-26')
      .send({ jsonrpc: '2.0', id: 2, method: 'ping' });
    expect(pingRes.status).toBe(200);

    // Unsupported session DELETE/GET in stateless mode returns 405
    const delRes = await request(app).delete('/mcp').set('Authorization', `Bearer ${token}`);
    expect(delRes.status).toBe(405);

    // Malformed JSON rejected cleanly
    const malformedRes = await request(app).post('/mcp').set(headers).send('{ bad json');
    expect(malformedRes.status).toBe(400);
  });

  it('handles CORS preflight OPTIONS for allowed MCP Inspector origin without auth token', async () => {
    const env = parseEnv({ NODE_ENV: 'development', LOG_LEVEL: 'silent' });
    const app = createApp({ env });

    const preflight = await request(app)
      .options('/mcp')
      .set('Origin', 'http://localhost:6274')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Authorization, Content-Type, MCP-Protocol-Version');

    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('http://localhost:6274');
  });
});
