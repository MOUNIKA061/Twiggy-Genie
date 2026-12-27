import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/utils/logger.js';

describe('createLogger (production safety & redaction)', () => {
  it('initializes structured JSON logger in production without checking or loading pino-pretty', () => {
    const checkPretty = vi.fn(() => {
      throw new Error('pino-pretty must not be resolved in production');
    });

    const logger = createLogger(
      { NODE_ENV: 'production', LOG_LEVEL: 'info' },
      { isPrettyAvailable: checkPretty },
    );
    expect(checkPretty).not.toHaveBeenCalled();
    expect(logger.level).toBe('info');
  });

  it('initializes silent logger in test mode without checking pino-pretty', () => {
    const checkPretty = vi.fn(() => true);

    const logger = createLogger(
      { NODE_ENV: 'test', LOG_LEVEL: 'debug' },
      { isPrettyAvailable: checkPretty },
    );
    expect(checkPretty).not.toHaveBeenCalled();
    expect(logger.level).toBe('silent');
  });

  it('falls back cleanly to structured JSON in development when pino-pretty is unavailable (--omit=dev)', () => {
    const checkPretty = vi.fn(() => false);

    expect(() => {
      const logger = createLogger(
        { NODE_ENV: 'development', LOG_LEVEL: 'info' },
        { isPrettyAvailable: checkPretty },
      );
      expect(logger.level).toBe('info');
    }).not.toThrow();
    expect(checkPretty).toHaveBeenCalledTimes(1);
  });

  it('keeps sensitive-data redaction active in production logging', () => {
    const originalWrite = process.stdout.write.bind(process.stdout);
    const captured: string[] = [];
    process.stdout.write = ((chunk: string | Uint8Array) => {
      captured.push(chunk.toString());
      return true;
    }) as typeof process.stdout.write;

    try {
      const logger = createLogger({ NODE_ENV: 'production', LOG_LEVEL: 'info' });
      logger.info(
        {
          req: {
            headers: {
              authorization: 'Bearer secret-token',
              cookie: 'session=abc',
            },
            body: { password: 'pw' },
          },
          nested: {
            token: 'twg_mcp_raw',
            GEMINI_API_KEY: 'fake-key',
            SUPABASE_SECRET_KEY: 'fake-secret',
          },
        },
        'Redaction check',
      );
    } finally {
      process.stdout.write = originalWrite;
    }

    expect(captured.length).toBeGreaterThan(0);
    const rawLine = captured.join('');
    expect(rawLine).not.toContain('secret-token');
    expect(rawLine).not.toContain('twg_mcp_raw');
    expect(rawLine).not.toContain('fake-key');
    expect(rawLine).not.toContain('fake-secret');
    expect(rawLine).toContain('[REDACTED]');
    const parsed = JSON.parse(rawLine.trim()) as {
      service: string;
      req: { headers: { authorization: string }; body: { password: string } };
      nested: { token: string; GEMINI_API_KEY: string; SUPABASE_SECRET_KEY: string };
    };
    expect(parsed.service).toBe('twiggy-server');
    expect(parsed.req.headers.authorization).toBe('[REDACTED]');
    expect(parsed.req.body.password).toBe('[REDACTED]');
    expect(parsed.nested.token).toBe('[REDACTED]');
    expect(parsed.nested.GEMINI_API_KEY).toBe('[REDACTED]');
    expect(parsed.nested.SUPABASE_SECRET_KEY).toBe('[REDACTED]');
  });
});
