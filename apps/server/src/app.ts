import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import type { EnvConfig } from './config/env.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createHttpLogger } from './middleware/httpLogger.js';
import { notFoundHandler } from './middleware/notFound.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createTimingMiddleware } from './middleware/timing.js';
import { createRoutes, type RouteDependencies } from './routes/index.js';
import { createLogger } from './utils/logger.js';

export interface CreateAppOptions {
  env: EnvConfig;
  logger?: Logger;
  routeDependencies?: RouteDependencies;
  /** Optional hook used by tests to mount isolated fault routes before the 404/error handlers. */
  configureExtraRoutes?: (app: Express) => void;
}

export function createApp({
  env,
  logger,
  routeDependencies,
  configureExtraRoutes,
}: CreateAppOptions): Express {
  const appLogger = logger ?? createLogger(env);
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', env.NODE_ENV === 'production' ? 1 : false);

  app.use(requestIdMiddleware);
  app.use(createTimingMiddleware(appLogger, env.NODE_ENV !== 'production'));
  app.use(createHttpLogger(appLogger));

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // REST CORS is deliberately independent from MCP's dedicated host/origin
  // guard. Preview origins must be listed explicitly; never trust a domain
  // pattern such as *.vercel.app.
  const allowedOrigins = new Set([env.FRONTEND_URL, ...env.ADDITIONAL_ALLOWED_ORIGINS]);
  const restCors = cors({
    origin: (origin, callback) => {
      // Allow server-to-server, curl, and same-origin requests with no Origin header.
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    credentials: true,
  });

  // /mcp defines its own dedicated CORS, Host, and Origin validation policies.
  app.use((req, res, next) => {
    if (req.path === '/mcp' || req.path.startsWith('/mcp/')) {
      next();
      return;
    }
    restCors(req, res, next);
  });

  app.use(
    createRateLimiter({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      limit: env.RATE_LIMIT_MAX_REQUESTS,
    }),
  );

  app.use(express.json({ limit: '100kb' }));

  app.use(createRoutes(env, appLogger, routeDependencies));

  if (configureExtraRoutes) {
    configureExtraRoutes(app);
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(appLogger));

  return app;
}
