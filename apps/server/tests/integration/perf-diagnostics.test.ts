import type { SupabaseClient } from '@supabase/supabase-js';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { mapRpcError } from '../../src/services/order.service.js';
import {
  formatServerTimingHeader,
  measureDbCall,
  runWithRequestTiming,
} from '../../src/utils/requestTiming.js';

function createTestEnv(nodeEnv: 'test' | 'production' = 'test') {
  return parseEnv({
    NODE_ENV: nodeEnv,
    PORT: '4000',
    LOG_LEVEL: 'silent',
    FRONTEND_URL: 'http://localhost:5173',
    PUBLIC_BACKEND_URL: 'http://localhost:4000',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    SUPABASE_SECRET_KEY: 'sb_secret_test',
    CONFIRMATION_TTL_SECONDS: '300',
    HIGH_VALUE_ORDER_THRESHOLD: '2000',
  });
}

describe('Phase 4.1 performance timing & diagnostics', () => {
  it('emits Server-Timing header in non-production and omits it in production', async () => {
    const devApp = createApp({ env: createTestEnv('test') });
    const devRes = await request(devApp).get('/health');
    expect(devRes.status).toBe(200);
    expect(devRes.headers['server-timing']).toMatch(/total;dur=\d+(\.\d+)?/);

    const prodApp = createApp({ env: createTestEnv('production') });
    const prodRes = await request(prodApp).get('/health');
    expect(prodRes.status).toBe(200);
    expect(prodRes.headers['server-timing']).toBeUndefined();
  });

  it('isolates DB timing counters across concurrent requests via AsyncLocalStorage', async () => {
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const runA = async () => {
      const { store, result } = runWithRequestTiming(async () => {
        await measureDbCall(() => delay(25));
        await measureDbCall(() => delay(10));
        return true;
      });
      await result;
      return { count: store.dbRequestCount, header: formatServerTimingHeader(store) };
    };

    const runB = async () => {
      const { store, result } = runWithRequestTiming(async () => {
        await measureDbCall(() => delay(15));
        return true;
      });
      await result;
      return { count: store.dbRequestCount, header: formatServerTimingHeader(store) };
    };

    const [a, b] = await Promise.all([runA(), runB()]);
    expect(a.count).toBe(2);
    expect(b.count).toBe(1);
    expect(a.header).toContain('2 queries');
    expect(b.header).toContain('1 queries');
  });

  it('maps missing PostgreSQL RPC errors (PGRST202 / 42883) to 503 DATABASE_MIGRATION_MISSING without leaking SQL', () => {
    const logger = { error: vi.fn() } as unknown as Parameters<typeof mapRpcError>[2] extends {
      logger?: infer L;
    }
      ? L
      : never;

    const pgrstErr = mapRpcError(
      {
        code: 'PGRST202',
        message: 'Could not find function public.place_order_atomic(...) in the schema cache',
      },
      'place_order_atomic',
      { logger, requestId: 'req-123' },
    );

    expect(pgrstErr.statusCode).toBe(503);
    expect(pgrstErr.code).toBe('DATABASE_MIGRATION_MISSING');
    expect(pgrstErr.message).not.toContain('schema cache');

    const pgErr = mapRpcError(
      {
        code: '42883',
        message: 'SELECT * FROM secret_table; function does not exist',
      },
      'cancel_order_atomic',
      { logger, requestId: 'req-456' },
    );
    expect(pgErr.statusCode).toBe(503);
    expect(pgErr.code).toBe('DATABASE_MIGRATION_MISSING');
    expect(pgErr.message).not.toContain('secret_table');
  });

  it('does not leak raw SQL or internal messages for unexpected DB errors in error handler', async () => {
    const fakeAnon = {
      from: () => ({
        select: () => ({
          order: async () => ({
            data: null,
            error: { code: '42P01', message: 'relation "internal_secret_table" does not exist' },
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const app = createApp({
      env: createTestEnv('test'),
      routeDependencies: { getAnonClient: () => fakeAnon },
    });
    const res = await request(app).get('/api/restaurants');

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('DATABASE_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('internal_secret_table');
  });
});
