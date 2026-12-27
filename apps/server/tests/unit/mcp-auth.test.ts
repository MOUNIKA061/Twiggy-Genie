import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { mapToolError } from '../../src/mcp/errors.js';
import { buildAllowedMcpHosts, buildAllowedMcpOrigins } from '../../src/mcp/transport.js';
import { generateRawMcpToken } from '../../src/services/mcpToken.service.js';
import { AppError } from '../../src/utils/errors.js';
import {
  MCP_TEST_USER_A,
  createInMemoryCommerceClient,
  issueStoredMcpToken,
  seedMcpCommerceStore,
} from '../helpers/inMemoryCommerceDb.js';

describe('MCP authentication & transport guards', () => {
  it('builds host and origin allowlists strictly from config and non-prod Inspector origins', () => {
    const prodEnv = parseEnv({
      NODE_ENV: 'production',
      LOG_LEVEL: 'silent',
      FRONTEND_URL: 'https://app.twiggy.example',
      PUBLIC_BACKEND_URL: 'https://api.twiggy.example',
      ADDITIONAL_ALLOWED_ORIGINS: 'https://approved-preview.vercel.app',
      MCP_ALLOWED_ORIGINS: 'https://inspector.twiggy.example',
      MCP_ALLOWED_HOSTS: 'internal.railway.app',
    });

    const prodHosts = buildAllowedMcpHosts(prodEnv);
    expect(prodHosts).toContain('api.twiggy.example');
    expect(prodHosts).toContain('internal.railway.app');

    const prodOrigins = buildAllowedMcpOrigins(prodEnv);
    expect(prodOrigins.has('https://app.twiggy.example')).toBe(true);
    expect(prodOrigins.has('https://api.twiggy.example')).toBe(true);
    expect(prodOrigins.has('https://inspector.twiggy.example')).toBe(true);
    expect(prodOrigins.has('https://approved-preview.vercel.app')).toBe(false);
    expect(prodOrigins.has('http://localhost:6274')).toBe(false);
    expect(prodOrigins.has('https://evil.example')).toBe(false);

    const devEnv = parseEnv({ NODE_ENV: 'development', LOG_LEVEL: 'silent' });
    expect(buildAllowedMcpOrigins(devEnv).has('http://localhost:6274')).toBe(true);
  });

  it('rejects missing, malformed, unknown, expired, revoked, and service-role tokens on /mcp', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const serviceRoleSecret = 'sb_secret_super_sensitive_key_123456';

    const expired = generateRawMcpToken();
    issueStoredMcpToken(store, MCP_TEST_USER_A, expired.rawToken, {
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });

    const revoked = generateRawMcpToken();
    issueStoredMcpToken(store, MCP_TEST_USER_A, revoked.rawToken, {
      revokedAt: new Date().toISOString(),
    });

    const env = parseEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      SUPABASE_SECRET_KEY: serviceRoleSecret,
    });

    const app = createApp({
      env,
      routeDependencies: {
        getAdminClient: () => adminClient,
      },
    });

    const rpcBody = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

    const missing = await request(app).post('/mcp').send(rpcBody);
    expect(missing.status).toBe(401);
    expect(missing.headers['www-authenticate']).toContain('Bearer');
    expect(missing.body.error.data.code).toBe('AUTHENTICATION_REQUIRED');

    const malformed = await request(app)
      .post('/mcp')
      .set('Authorization', 'Basic dXNlcjpwYXNz')
      .send(rpcBody);
    expect(malformed.status).toBe(401);
    expect(malformed.body.error.data.code).toBe('INVALID_AUTH_HEADER');

    const unknown = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${generateRawMcpToken().rawToken}`)
      .send(rpcBody);
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.data.code).toBe('INVALID_MCP_TOKEN');

    const serviceRole = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${serviceRoleSecret}`)
      .send(rpcBody);
    expect(serviceRole.status).toBe(401);
    expect(serviceRole.body.error.data.code).toBe('INVALID_MCP_TOKEN');

    const expiredRes = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${expired.rawToken}`)
      .send(rpcBody);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.data.code).toBe('MCP_TOKEN_EXPIRED');

    const revokedRes = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${revoked.rawToken}`)
      .send(rpcBody);
    expect(revokedRes.status).toBe(401);
    expect(revokedRes.body.error.data.code).toBe('MCP_TOKEN_REVOKED');
  });

  it('rejects disallowed Origin and Host headers with 403', async () => {
    const store = seedMcpCommerceStore();
    const adminClient = createInMemoryCommerceClient(store);
    const valid = generateRawMcpToken();
    issueStoredMcpToken(store, MCP_TEST_USER_A, valid.rawToken);

    const env = parseEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    const app = createApp({
      env,
      routeDependencies: {
        getAdminClient: () => adminClient,
      },
    });

    const badOrigin = await request(app)
      .post('/mcp')
      .set('Origin', 'https://attacker.example')
      .set('Authorization', `Bearer ${valid.rawToken}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(badOrigin.status).toBe(403);

    const nullOrigin = await request(app)
      .post('/mcp')
      .set('Origin', 'null')
      .set('Authorization', `Bearer ${valid.rawToken}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(nullOrigin.status).toBe(403);

    const badHost = await request(app)
      .post('/mcp')
      .set('Host', 'evil-rebind.example')
      .set('Authorization', `Bearer ${valid.rawToken}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(badHost.status).toBe(403);
  });

  it('sanitizes unexpected errors and maps missing migration codes cleanly', () => {
    const appErr = mapToolError(
      new AppError({ statusCode: 422, code: 'DIET_CONFLICT', message: 'Not veg' }),
      'req-1',
    );
    expect(appErr).toEqual({ code: 'DIET_CONFLICT', message: 'Not veg', request_id: 'req-1' });

    const missingRpc = mapToolError({ code: 'PGRST202', message: 'secret sql detail' }, 'req-2');
    expect(missingRpc.code).toBe('DATABASE_MIGRATION_MISSING');
    expect(missingRpc.message).not.toContain('secret sql detail');

    const unexpected = mapToolError(new Error('postgres://admin:pass@db/twiggy'), 'req-3');
    expect(unexpected.code).toBe('INTERNAL_TOOL_ERROR');
    expect(unexpected.message).not.toContain('pass@db');
  });
});
