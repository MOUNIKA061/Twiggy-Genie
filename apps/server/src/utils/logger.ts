import { createRequire } from 'node:module';
import pino, { type Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';

const require = createRequire(import.meta.url);

export interface CreateLoggerOptions {
  /** Optional override for unit tests simulating an --omit=dev production runtime. */
  isPrettyAvailable?: () => boolean;
}

export function canResolvePinoPretty(): boolean {
  try {
    require.resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

export function createLogger(
  env: Pick<EnvConfig, 'LOG_LEVEL' | 'NODE_ENV'>,
  options: CreateLoggerOptions = {},
): Logger {
  const baseOptions: pino.LoggerOptions = {
    level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.body.password',
        'res.headers["set-cookie"]',
        '*.token',
        '*.rawToken',
        '*.token_hash',
        '*.tokenHash',
        '*.accessToken',
        '*.refreshToken',
        '*.password',
        '*.email',
        '*.address',
        '*.apiKey',
        '*.secretKey',
        '*.SUPABASE_SECRET_KEY',
        '*.GEMINI_API_KEY',
        '*.GROQ_API_KEY',
      ],
      censor: '[REDACTED]',
    },
    base: {
      service: 'twiggy-server',
    },
  };

  // Production and test always use structured JSON / silent output without dev-only deps.
  // In development, only enable pino-pretty when it is actually installed so an --omit=dev
  // container never crashes even if NODE_ENV is unset or overridden to "development".
  const checkPretty = options.isPrettyAvailable ?? canResolvePinoPretty;
  if (env.NODE_ENV === 'development' && checkPretty()) {
    return pino({
      ...baseOptions,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      },
    });
  }

  return pino(baseOptions);
}
