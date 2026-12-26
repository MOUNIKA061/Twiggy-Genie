import pino, { type Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';

export function createLogger(env: Pick<EnvConfig, 'LOG_LEVEL' | 'NODE_ENV'>): Logger {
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

  if (env.NODE_ENV === 'development') {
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
