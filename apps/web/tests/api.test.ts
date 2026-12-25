import { MCP_TOOL_NAMES, SUPPORTED_CITIES } from '@twiggy/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchHealth, fetchReadiness } from '../src/lib/api.js';

describe('web shared imports and API client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('imports constants from @twiggy/shared', () => {
    expect(SUPPORTED_CITIES).toContain('Hyderabad');
    expect(MCP_TOOL_NAMES).toHaveLength(8);
  });

  it('parses healthy response from /health', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              status: 'ok',
              service: 'twiggy-server',
              version: '0.1.0',
              uptimeSeconds: 12.3,
              timestamp: '2026-12-24T08:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const health = await fetchHealth('http://localhost:4000');
    expect(health.status).toBe('ok');
    expect(health.service).toBe('twiggy-server');
  });

  it('accepts HTTP 503 readiness payload so shell mode displays honestly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              ready: false,
              mode: 'shell',
              dependencies: {
                supabase: { status: 'not_configured', configured: false, message: 'unset' },
                database: { status: 'not_configured', configured: false, message: 'unset' },
                gemini: { status: 'not_configured', configured: false, message: 'unset' },
              },
              timestamp: '2026-12-24T08:00:00.000Z',
            },
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const result = await fetchReadiness('http://localhost:4000');
    expect(result.httpStatus).toBe(503);
    expect(result.data.ready).toBe(false);
    expect(result.data.mode).toBe('shell');
  });
});
