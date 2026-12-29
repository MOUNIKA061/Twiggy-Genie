import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import request from 'supertest';
import { createApp } from '../apps/server/src/app.js';
import { parseEnv } from '../apps/server/src/config/env.js';
import { createGenieMcpSession } from '../apps/server/src/genie/mcpClient.js';
import { resolveMealContext } from '../apps/server/src/genie/mealContext.js';
import { buildGenieTools } from '../apps/server/src/genie/toolAdapter.js';
import { discoveryMenuCache } from '../apps/server/src/utils/cache.js';
import {
  MCP_TEST_USER_A,
  createInMemoryCommerceClient,
  seedMcpCommerceStore,
} from '../apps/server/tests/helpers/inMemoryCommerceDb.js';
import {
  buildLocalVoiceWelcome,
  formatTextForSpeech,
  splitCompletedSentences,
} from '../apps/web/src/lib/voiceFormat.js';

function pct(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

function parseSse(raw: string) {
  return raw
    .split('\n\n')
    .map((b) =>
      b
        .split('\n')
        .find((l) => l.startsWith('data:'))
        ?.slice(5)
        .trim(),
    )
    .filter((d): d is string => Boolean(d))
    .map((d) => JSON.parse(d) as Record<string, unknown>);
}

function summarizeOps(ops: string[]): { total: number; by_target: Record<string, number> } {
  const by_target: Record<string, number> = {};
  for (const op of ops) {
    by_target[op] = (by_target[op] ?? 0) + 1;
  }
  return { total: ops.length, by_target };
}

async function main() {
  const store = seedMcpCommerceStore();
  for (let i = 1; i <= 6; i += 1) {
    const rid = `R0${i}0`;
    store.restaurants.set(rid, {
      id: rid,
      name: `Bench Kitchen ${i}`,
      city: 'Bengaluru',
      cuisine: 'Biryani',
      description: 'Eligible benchmark restaurant',
      lat: 12.97 + i * 0.004,
      lng: 77.59 + i * 0.004,
      rating: 4.1 + i * 0.12,
      open_hours: '00:00-00:00',
      is_open: true,
      price_band: 2,
    });
    store.dishes.set(`D800${i}`, {
      id: `D800${i}`,
      restaurant_id: rid,
      name: `Paneer Biryani ${i}`,
      price_paise: (240 + i * 20) * 100,
      veg_type: 'veg',
      jain_friendly: i % 2 === 0,
      allergens: [],
      spice_level: 2,
      prep_minutes: 10 + i * 2,
      rating: 4.1 + i * 0.12,
      is_available: true,
    });
  }

  const rawClient = createInMemoryCommerceClient(store);
  let opLog: string[] = [];
  const adminClient = new Proxy(rawClient, {
    get(target, prop, receiver) {
      if (prop === 'from') {
        return (table: string) => {
          opLog.push(`table:${table}`);
          return (target.from as (t: string) => unknown)(table);
        };
      }
      if (prop === 'rpc') {
        return (fn: string, ...args: unknown[]) => {
          opLog.push(`rpc:${fn}`);
          return (target.rpc as (f: string, ...a: unknown[]) => unknown)(fn, ...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    MULTI_RESTAURANT_CART: 'true',
    RATE_LIMIT_MAX: '500',
  });
  let llmCalls = 0;
  let mcpCalls = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      llmCalls += 1;
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start' as const, id: 't1' },
            {
              type: 'text-delta' as const,
              id: 't1',
              delta:
                'Recommended Paneer Biryani 2 for ₹280. There is also Paneer Biryani 1 for ₹260.',
            },
            { type: 'text-end' as const, id: 't1' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: 'stop' },
              usage: {
                inputTokens: { total: 420, noCache: 420, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 28, text: 28, reasoning: 0 },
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
        createMcpSession: async (userId) => {
          const real = await createGenieMcpSession({
            env,
            adminClient,
            userId,
            mcpEndpointUrl: mcpUrl,
          });
          return {
            ...real,
            callTool: async (n, a) => {
              mcpCalls += 1;
              return real.callTool(n, a);
            },
          };
        },
      },
    },
  });

  const server: Server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  mcpUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

  try {
    const localGreetMs: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      buildLocalVoiceWelcome('Mounika Rao', { now: new Date('2026-12-28T09:00:00') });
      localGreetMs.push(performance.now() - t0);
    }

    const serverGreetMs: number[] = [];
    const serverGreetTtft: number[] = [];
    let greetOps: ReturnType<typeof summarizeOps> = { total: 0, by_target: {} };
    let greetMcp = 0;
    let greetLlm = 0;
    let convId = '';
    for (let i = 0; i < 6; i += 1) {
      opLog = [];
      mcpCalls = 0;
      llmCalls = 0;
      const t0 = performance.now();
      const res = await request(app)
        .post('/api/chat')
        .set('Authorization', 'Bearer jwt-a')
        .send({ ...(convId ? { conversation_id: convId } : {}), message: 'Hello' });
      if (res.status !== 200) throw new Error(`greeting HTTP ${res.status}: ${res.text}`);
      serverGreetMs.push(performance.now() - t0);
      const evts = parseSse(res.text);
      if (!convId)
        convId = String(evts.find((e) => e.type === 'conversation')?.conversationId ?? '');
      const done = evts.find((e) => e.type === 'done') as { metrics: { ttft_ms: number } };
      serverGreetTtft.push(done.metrics.ttft_ms);
      if (i === 5) {
        greetOps = summarizeOps(opLog);
        greetMcp = mcpCalls;
        greetLlm = llmCalls;
      }
    }

    const dummyMcp = await createGenieMcpSession({
      env,
      adminClient,
      userId: MCP_TEST_USER_A,
      mcpEndpointUrl: mcpUrl,
    });
    const discColdMs: number[] = [];
    const discWarmMs: number[] = [];
    let discColdOps: ReturnType<typeof summarizeOps> = { total: 0, by_target: {} };
    let discWarmOps: ReturnType<typeof summarizeOps> = { total: 0, by_target: {} };
    let evaluatedRestCount = 0;
    const profile = store.profiles.get(MCP_TEST_USER_A)!;

    for (let i = 0; i < 10; i += 1) {
      discoveryMenuCache.clear();
      opLog = [];
      const tools = await buildGenieTools({
        mcpSession: dummyMcp,
        adminClient,
        userId: MCP_TEST_USER_A,
        conversationId: convId,
        mealContext: resolveMealContext(new Date()),
        emit: () => undefined,
        state: {
          recommendations: [],
          lastCart: null,
          pendingApproval: null,
          ordersSeen: [],
          toolTrace: [],
          toolCallCount: 0,
          totalToolDurationMs: 0,
          hasMutatedState: false,
        },
        now: () => new Date(),
        profile,
        toolScope: 'discovery',
      });
      const t0 = performance.now();
      const execRes = await (
        tools.discover_dishes as unknown as {
          execute: (a: Record<string, unknown>) => Promise<Record<string, unknown>>;
        }
      ).execute({ query: 'Paneer Biryani' });
      discColdMs.push(performance.now() - t0);
      if (i === 0) {
        discColdOps = summarizeOps(opLog);
        evaluatedRestCount = Number(execRes.evaluated_restaurants ?? 0);
      }
    }

    for (let i = 0; i < 20; i += 1) {
      opLog = [];
      const tools = await buildGenieTools({
        mcpSession: dummyMcp,
        adminClient,
        userId: MCP_TEST_USER_A,
        conversationId: convId,
        mealContext: resolveMealContext(new Date()),
        emit: () => undefined,
        state: {
          recommendations: [],
          lastCart: null,
          pendingApproval: null,
          ordersSeen: [],
          toolTrace: [],
          toolCallCount: 0,
          totalToolDurationMs: 0,
          hasMutatedState: false,
        },
        now: () => new Date(),
        profile,
        toolScope: 'discovery',
      });
      const t0 = performance.now();
      await (
        tools.discover_dishes as unknown as {
          execute: (a: Record<string, unknown>) => Promise<unknown>;
        }
      ).execute({ query: 'Paneer Biryani' });
      discWarmMs.push(performance.now() - t0);
      if (i === 19) discWarmOps = summarizeOps(opLog);
    }
    await dummyMcp.close();

    const spokenMs: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      const { sentences } = splitCompletedSentences(
        'Recommended **Paneer Biryani 2** for ₹280 (~25m ETA). There is also Paneer Biryani 1 for ₹260.',
      );
      formatTextForSpeech(sentences[0] ?? '');
      spokenMs.push(performance.now() - t0);
    }

    store.messages.set('bench-recs', {
      id: 'bench-recs',
      conversation_id: convId,
      role: 'assistant',
      content: 'Two options',
      metadata: {
        recommendations: [
          {
            rank: 1,
            dish_id: 'D8001',
            dish_name: 'Paneer Biryani 1',
            restaurant_id: 'R010',
            restaurant_name: 'Bench Kitchen 1',
            price_inr: 260,
            estimated_eta_minutes: 22,
            rating: 4.2,
            veg_type: 'veg',
            jain_friendly: false,
            spice_level: 2,
            allergens: [],
            reason: 'Best match',
            is_alternative: false,
            is_best_pick: true,
          },
          {
            rank: 2,
            dish_id: 'D8002',
            dish_name: 'Paneer Biryani 2',
            restaurant_id: 'R020',
            restaurant_name: 'Bench Kitchen 2',
            price_inr: 280,
            estimated_eta_minutes: 24,
            rating: 4.3,
            veg_type: 'veg',
            jain_friendly: true,
            spice_level: 2,
            allergens: [],
            reason: 'Higher rated',
            is_alternative: true,
          },
        ],
      },
      created_at: new Date().toISOString(),
    });

    const cartAddMs: number[] = [];
    let cartAddOps: ReturnType<typeof summarizeOps> = { total: 0, by_target: {} };
    let cartAddMcp = 0;
    let cartAddLlm = 0;
    for (let i = 0; i < 6; i += 1) {
      opLog = [];
      mcpCalls = 0;
      llmCalls = 0;
      const t0 = performance.now();
      const res = await request(app)
        .post('/api/chat')
        .set('Authorization', 'Bearer jwt-a')
        .send({ conversation_id: convId, message: 'First one' });
      if (res.status !== 200) throw new Error(`selection HTTP ${res.status}: ${res.text}`);
      cartAddMs.push(performance.now() - t0);
      if (i === 5) {
        cartAddOps = summarizeOps(opLog);
        cartAddMcp = mcpCalls;
        cartAddLlm = llmCalls;
      }
    }

    const trackMs: number[] = [];
    let trackOps: ReturnType<typeof summarizeOps> = { total: 0, by_target: {} };
    let trackMcp = 0;
    let trackLlm = 0;
    for (let i = 0; i < 6; i += 1) {
      opLog = [];
      mcpCalls = 0;
      llmCalls = 0;
      const t0 = performance.now();
      const res = await request(app)
        .post('/api/chat')
        .set('Authorization', 'Bearer jwt-a')
        .send({ conversation_id: convId, message: 'Where is my order?' });
      if (res.status !== 200) throw new Error(`tracking HTTP ${res.status}: ${res.text}`);
      trackMs.push(performance.now() - t0);
      if (i === 5) {
        trackOps = summarizeOps(opLog);
        trackMcp = mcpCalls;
        trackLlm = llmCalls;
      }
    }

    const llmTurnMs: number[] = [];
    let llmTurnTokens = { in: 0, out: 0 };
    for (let i = 0; i < 5; i += 1) {
      opLog = [];
      mcpCalls = 0;
      llmCalls = 0;
      const t0 = performance.now();
      const res = await request(app)
        .post('/api/chat')
        .set('Authorization', 'Bearer jwt-a')
        .send({ conversation_id: convId, message: 'Suggest paneer biryani' });
      if (res.status !== 200) throw new Error(`llm HTTP ${res.status}: ${res.text}`);
      llmTurnMs.push(performance.now() - t0);
      const done = parseSse(res.text).find((e) => e.type === 'done') as
        { metrics: { input_tokens: number; output_tokens: number } } | undefined;
      if (done) {
        llmTurnTokens = { in: done.metrics.input_tokens, out: done.metrics.output_tokens };
      }
    }

    console.log(
      JSON.stringify(
        {
          environment: 'local-in-process-mocked-db-and-llm-real-mcp-http',
          note: 'Counts represent Supabase client .from()/.rpc() invocations (in-memory mock; Supabase Cloud network RTT & Gemini/Groq inference NOT included).',
          local_greeting_ms: {
            p50: pct(localGreetMs, 50),
            p95: pct(localGreetMs, 95),
            db_ops: 0,
            mcp_calls: 0,
            llm_calls: 0,
          },
          server_greeting_ms: {
            p50: pct(serverGreetMs, 50),
            p95: pct(serverGreetMs, 95),
            ttft_p50: pct(serverGreetTtft, 50),
            db_ops: greetOps,
            mcp_calls: greetMcp,
            llm_calls: greetLlm,
            cost_usd: 0,
          },
          first_spoken_format_ms: { p50: pct(spokenMs, 50), p95: pct(spokenMs, 95) },
          discover_6_restaurants_cold_ms: {
            p50: pct(discColdMs, 50),
            p95: pct(discColdMs, 95),
            evaluated_restaurants: evaluatedRestCount,
            db_ops: discColdOps,
          },
          discover_6_restaurants_warm_cache_ms: {
            p50: pct(discWarmMs, 50),
            p95: pct(discWarmMs, 95),
            db_ops: discWarmOps,
          },
          selection_add_via_real_mcp_ms: {
            p50: pct(cartAddMs, 50),
            p95: pct(cartAddMs, 95),
            db_ops: cartAddOps,
            mcp_calls: cartAddMcp,
            llm_calls: cartAddLlm,
            cost_usd: 0,
          },
          order_tracking_ms: {
            p50: pct(trackMs, 50),
            p95: pct(trackMs, 95),
            db_ops: trackOps,
            mcp_calls: trackMcp,
            llm_calls: trackLlm,
            cost_usd: 0,
          },
          mock_llm_discovery_turn_ms: {
            p50: pct(llmTurnMs, 50),
            p95: pct(llmTurnMs, 95),
            mock_input_tokens: llmTurnTokens.in,
            mock_output_tokens: llmTurnTokens.out,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

void main();
