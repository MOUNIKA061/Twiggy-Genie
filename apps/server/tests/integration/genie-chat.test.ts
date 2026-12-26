import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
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

describe('Genie POST /api/chat SSE streaming, MCP tool execution & safety', () => {
  it('returns 503 AI_NOT_CONFIGURED honestly when GEMINI_API_KEY/MODEL are missing', async () => {
    const store = seedMcpCommerceStore();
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

    const unauth = await request(app).post('/api/chat').send({ message: 'Hi' });
    expect(unauth.status).toBe(401);

    const noAi = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Find veg food' });
    expect(noAi.status).toBe(503);
    expect(noAi.body.error.code).toBe('AI_NOT_CONFIGURED');
  });

  it('streams tool traces, recommendations, cart updates, and approval_required while blocking place_order from LLM and revoking ephemeral MCP token', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });

    const seenToolNames: string[] = [];
    let step = 0;

    const mockModel = new MockLanguageModelV4({
      doStream: async (options) => {
        if (Array.isArray(options.tools)) {
          for (const t of options.tools) {
            if (!seenToolNames.includes(t.name)) seenToolNames.push(t.name);
          }
        }

        step += 1;
        const usage = {
          inputTokens: { total: 120, noCache: 120, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 40, text: 40, reasoning: 0 },
        };

        if (step === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: 'tool-call' as const,
                  toolCallId: 'tc-1',
                  toolName: 'get_menu',
                  input: JSON.stringify({ restaurant_id: 'R001', max_price: 300 }),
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

        if (step === 2) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: 'tool-call' as const,
                  toolCallId: 'tc-2',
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

        if (step === 3) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: 'tool-call' as const,
                  toolCallId: 'tc-3',
                  toolName: 'preview_order',
                  input: JSON.stringify({}),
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

        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start' as const, id: 'txt-1' },
              { type: 'text-delta' as const, id: 'txt-1', delta: 'Your preview is ready. ' },
              { type: 'text-delta' as const, id: 'txt-1', delta: 'Please click Confirm.' },
              { type: 'text-end' as const, id: 'txt-1' },
              {
                type: 'finish' as const,
                finishReason: { unified: 'stop' as const, raw: 'stop' },
                usage,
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
          modelOverride: mockModel,
          modelNameOverride: 'gemini-2.5-flash',
          createMcpSession: (userId) =>
            createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
        },
      },
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Get me Masala Dosa from R001 and prepare a preview' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');

    const events = parseSseEvents(res.text);
    const types = events.map((e) => e.type);

    expect(types).toContain('conversation');
    expect(types).toContain('tool_start');
    expect(types).toContain('tool_result');
    expect(types).toContain('recommendations');
    expect(types).toContain('cart_updated');
    expect(types).toContain('approval_required');
    expect(types).toContain('text_delta');
    expect(types).toContain('done');

    // CRITICAL: place_order MUST NEVER be exposed to the LLM!
    expect(seenToolNames).toContain('search_restaurants');
    expect(seenToolNames).toContain('get_menu');
    expect(seenToolNames).toContain('add_to_cart');
    expect(seenToolNames).toContain('preview_order');
    expect(seenToolNames).toContain('update_cart_item');
    expect(seenToolNames).not.toContain('place_order');

    // No order placed during chat turn — waits for explicit UI approval!
    expect(store.orders.size).toBe(0);

    // Ephemeral MCP token was created AND revoked immediately after turn ended.
    expect(store.tokens.size).toBe(1);
    const [onlyToken] = [...store.tokens.values()];
    expect(onlyToken?.label).toBe('genie-ephemeral');
    expect(onlyToken?.revoked_at).toBeTruthy();

    // Conversation persisted with user & assistant messages.
    expect(store.conversations.size).toBe(1);
    expect(store.messages.size).toBe(2);
    const approvalEvent = events.find((e) => e.type === 'approval_required') as {
      preview: Record<string, unknown>;
    };
    expect(approvalEvent.preview.high_value_challenge).toBeUndefined();
  });

  it('emits sanitized error SSE event when the AI provider throws', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });

    const failingModel = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('HTTP 429 rate limit exceeded');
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
          modelOverride: failingModel,
          modelNameOverride: 'gemini-2.5-flash',
          createMcpSession: (userId) =>
            createGenieMcpSession({ env, adminClient, userId, mcpEndpointUrl: mcpUrl }),
        },
      },
    });

    activeServer = await new Promise<Server>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    mcpUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}/mcp`;

    const res = await request(app)
      .post('/api/chat')
      .set('Authorization', 'Bearer jwt-a')
      .send({ message: 'Find dinner' });

    expect(res.status).toBe(200);
    const events = parseSseEvents(res.text);
    const errEvent = events.find((e) => e.type === 'error');
    expect(errEvent?.code).toBe('AI_RATE_LIMITED');

    // Ephemeral token still cleaned up on failure!
    const active = [...store.tokens.values()].filter((t) => !t.revoked_at);
    expect(active).toHaveLength(0);
  });
});
