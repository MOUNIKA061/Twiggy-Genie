import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import {
  formatServerTimingHeader,
  getCurrentTiming,
  getTimingSnapshot,
  runWithRequestTiming,
} from '../utils/requestTiming.js';
import { getRequestId } from './requestId.js';

/**
 * Attaches concurrency-safe per-request timing storage (AsyncLocalStorage) and
 * emits structured Pino timing metrics. Adds Server-Timing headers outside
 * production so developers can inspect stage durations in browser DevTools.
 */
export function createTimingMiddleware(logger: Logger, exposeServerTimingHeader: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    runWithRequestTiming(() => {
      const originalEnd = res.end.bind(res);
      let headerSet = false;
      const onFinish = (storeRef: Parameters<typeof getTimingSnapshot>[0]) => {
        if (exposeServerTimingHeader) {
          res.end = function patchedEnd(...args: Parameters<typeof originalEnd>) {
            if (!headerSet && !res.headersSent) {
              headerSet = true;
              res.setHeader('Server-Timing', formatServerTimingHeader(storeRef));
            }
            return originalEnd(...args);
          } as typeof res.end;
        }
        res.on('finish', () => {
          const snap = getTimingSnapshot(storeRef);
          const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path;
          logger.debug(
            {
              requestId: getRequestId(req),
              method: req.method,
              route,
              statusCode: res.statusCode,
              ...snap,
            },
            'Request timing',
          );
        });
      };

      const storeRef = getCurrentTiming();
      if (storeRef) onFinish(storeRef);
      next();
    });
  };
}
