import {
  HealthResponseSchema,
  MCP_ENDPOINT_PATH,
  MCP_TOOL_NAMES,
  ReadyResponseSchema,
  SUPPORTED_CITIES,
  StatusResponseSchema,
  USER_DIETS,
} from '@twiggy/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { AppError } from '../../src/utils/errors.js';

function createTestApp(extraEnv: Record<string, string> = {}) {
  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    ...extraEnv,
  });

  return createApp({ env });
}

describe('Twiggy server integration', () => {
  it('allows the configured production frontend to preflight protected REST endpoints', async () => {
    const productionFrontend = 'https://twiggy-genie-omega-puce.vercel.app';
    const app = createTestApp({ FRONTEND_URL: productionFrontend });

    for (const path of ['/api/profile', '/api/cart']) {
      const preflight = await request(app)
        .options(path)
        .set('Origin', productionFrontend)
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'Authorization, Content-Type');

      // CORS must complete before authentication or route handlers run.
      expect(preflight.status).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe(productionFrontend);
      expect(preflight.headers['access-control-allow-methods']).toContain('GET');
      expect(preflight.headers['access-control-allow-methods']).toContain('OPTIONS');
      expect(preflight.headers['access-control-allow-headers']).toContain('Authorization');
      expect(preflight.headers['access-control-allow-headers']).toContain('Content-Type');
      expect(preflight.headers['access-control-allow-credentials']).toBe('true');
    }
  });

  it('does not grant REST CORS headers to a disallowed origin', async () => {
    const app = createTestApp({
      FRONTEND_URL: 'https://twiggy-genie-omega-puce.vercel.app',
    });

    const preflight = await request(app)
      .options('/api/profile')
      .set('Origin', 'https://attacker.example')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'Authorization, Content-Type');

    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('allows only explicit additional REST CORS origins without changing MCP policy', async () => {
    const primaryOrigin = 'https://twiggy-genie-omega-puce.vercel.app';
    const previewOrigin = 'https://twiggy-genie-preview.vercel.app';
    const app = createTestApp({
      FRONTEND_URL: primaryOrigin,
      ADDITIONAL_ALLOWED_ORIGINS: `${previewOrigin}/,http://localhost:5173`,
    });

    const approved = await request(app)
      .options('/api/cart')
      .set('Origin', previewOrigin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Authorization, Content-Type');

    expect(approved.status).toBe(204);
    expect(approved.headers['access-control-allow-origin']).toBe(previewOrigin);
    expect(approved.headers['access-control-allow-methods']).toContain('POST');
    expect(approved.headers['access-control-allow-headers']).toContain('Authorization');
    expect(approved.headers['access-control-allow-headers']).toContain('Content-Type');
    expect(approved.headers['access-control-allow-credentials']).toBe('true');

    const rejected = await request(app)
      .options('/api/cart')
      .set('Origin', 'https://unapproved-preview.vercel.app')
      .set('Access-Control-Request-Method', 'POST');

    expect(rejected.headers['access-control-allow-origin']).toBeUndefined();
    expect(rejected.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('GET /health returns expected liveness payload and security headers', async () => {
    const app = createTestApp();
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.body.success).toBe(true);
    expect(() => HealthResponseSchema.parse(res.body.data)).not.toThrow();
    expect(res.body.data.status).toBe('ok');
  });

  it('GET /ready honestly reports unconfigured dependencies in shell mode', async () => {
    const app = createTestApp();
    const res = await request(app).get('/ready');

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(true);
    const parsed = ReadyResponseSchema.parse(res.body.data);
    expect(parsed.ready).toBe(false);
    expect(parsed.mode).toBe('shell');
    expect(parsed.dependencies.supabase.configured).toBe(false);
    expect(parsed.dependencies.supabase.status).toBe('not_configured');
    expect(parsed.dependencies.database.configured).toBe(false);
    expect(parsed.dependencies.database.status).toBe('not_configured');
    expect(parsed.dependencies.gemini.configured).toBe(false);
    expect(parsed.dependencies.gemini.status).toBe('not_configured');
  });

  it('GET /api/v1/status returns accurate phase status and required contracts', async () => {
    const app = createTestApp();
    const res = await request(app).get('/api/v1/status');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const parsed = StatusResponseSchema.parse(res.body.data);
    expect(parsed.capabilities.databaseConnected).toBe(false);
    expect(parsed.capabilities.authenticationEnabled).toBe(false);
    expect(parsed.capabilities.mcpServerEnabled).toBe(false);
    expect(parsed.contracts.mcpEndpoint).toBe(MCP_ENDPOINT_PATH);
    expect(parsed.contracts.mcpTools).toEqual([...MCP_TOOL_NAMES]);
    expect(SUPPORTED_CITIES).toHaveLength(6);
    expect(USER_DIETS).toEqual(['veg', 'jain', 'eggetarian', 'nonveg']);
  });

  it('returns consistent 404 JSON envelope for unknown API routes', async () => {
    const app = createTestApp();
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.requestId).toBeTruthy();
  });

  it('handles operational and unexpected errors centrally without exposing stack traces', async () => {
    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    const app = createApp({
      env,
      configureExtraRoutes: (instance) => {
        instance.get('/__test__/operational-error', () => {
          throw new AppError({
            statusCode: 400,
            code: 'TEST_BAD_REQUEST',
            message: 'Simulated operational error',
          });
        });

        instance.get('/__test__/unexpected-error', () => {
          throw new Error('sensitive internal database password leaked');
        });
      },
    });

    const operationalRes = await request(app).get('/__test__/operational-error');
    expect(operationalRes.status).toBe(400);
    expect(operationalRes.body.error.code).toBe('TEST_BAD_REQUEST');
    expect(operationalRes.body.error.message).toBe('Simulated operational error');

    const unexpectedRes = await request(app).get('/__test__/unexpected-error');
    expect(unexpectedRes.status).toBe(500);
    expect(unexpectedRes.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(unexpectedRes.body.error.message).toBe('An unexpected error occurred');
    expect(JSON.stringify(unexpectedRes.body)).not.toContain('sensitive internal database');
    expect(JSON.stringify(unexpectedRes.body)).not.toContain('stack');
  });

  it('rejects malformed JSON bodies cleanly with 400', async () => {
    const app = createTestApp();
    const res = await request(app)
      .post('/api/v1/status')
      .set('Content-Type', 'application/json')
      .send('{ invalid json');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('enforces configured rate limit and returns 429', async () => {
    const app = createTestApp({ RATE_LIMIT_MAX_REQUESTS: '2' });

    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).get('/health')).status).toBe(200);
    const limited = await request(app).get('/health');

    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });
});
