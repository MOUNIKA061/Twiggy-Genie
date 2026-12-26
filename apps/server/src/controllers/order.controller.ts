import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ApproveHighValueRequestSchema,
  CancelOrderRequestSchema,
  PlaceOrderRequestSchema,
  PreviewOrderRequestSchema,
} from '@twiggy/shared';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { EnvConfig } from '../config/env.js';
import { createAdminSupabaseClient, isSupabaseAdminConfigured } from '../db/supabase.js';
import { getRequestId } from '../middleware/requestId.js';
import {
  approveHighValueConfirmation,
  cancelOrder,
  getOrder,
  listOrders,
  placeOrder,
  previewOrder,
} from '../services/order.service.js';
import {
  canCancelOrder,
  computeRemainingEtaMinutes,
  TERMINAL_STATUSES,
} from '../simulator/orderLifecycle.js';
import { AppError, buildSuccessResponse } from '../utils/errors.js';

const UuidParamSchema = z.string().uuid('ID must be a valid UUID');

export interface OrderControllerOptions {
  env: EnvConfig;
  logger?: Logger;
  getAdminClient?: () => SupabaseClient;
}

export function createOrderController(options: OrderControllerOptions) {
  const resolveAdminClient = (): SupabaseClient => {
    if (options.getAdminClient) return options.getAdminClient();
    if (!isSupabaseAdminConfigured(options.env)) {
      throw new AppError({
        statusCode: 503,
        code: 'COMMERCE_UNAVAILABLE',
        message: 'Server database credentials are not configured',
      });
    }
    return createAdminSupabaseClient(options.env);
  };
  const lifecycleOpts = {
    mode: options.env.ORDER_SIM_MODE,
    timeMultiplier: options.env.ORDER_SIM_TIME_MULTIPLIER,
  };

  return {
    async preview(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const parsed = PreviewOrderRequestSchema.parse(req.body ?? {});
        const preview = await previewOrder(resolveAdminClient(), req.auth.userId, parsed, {
          confirmationTtlSeconds: options.env.CONFIRMATION_TTL_SECONDS,
          highValueThresholdInr: options.env.HIGH_VALUE_ORDER_THRESHOLD,
        });
        res.status(200).json(buildSuccessResponse(preview, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async approveHighValue(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const confirmationId = UuidParamSchema.parse(req.params.id);
        const parsed = ApproveHighValueRequestSchema.parse(req.body ?? {});
        const result = await approveHighValueConfirmation(
          resolveAdminClient(),
          req.auth.userId,
          confirmationId,
          parsed,
        );
        res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async place(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const parsed = PlaceOrderRequestSchema.parse(req.body ?? {});
        const order = await placeOrder(
          resolveAdminClient(),
          req.auth.userId,
          parsed.confirmation_id,
          new Date(),
          {
            ...(options.logger ? { logger: options.logger } : {}),
            ...(getRequestId(req) ? { requestId: getRequestId(req)! } : {}),
          },
        );
        res.status(201).json(buildSuccessResponse(order, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async list(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const orders = await listOrders(
          resolveAdminClient(),
          req.auth.userId,
          new Date(),
          lifecycleOpts,
        );
        res.status(200).json(buildSuccessResponse({ orders }, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async get(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const orderId = UuidParamSchema.parse(req.params.id);
        const order = await getOrder(
          resolveAdminClient(),
          req.auth.userId,
          orderId,
          new Date(),
          lifecycleOpts,
        );
        res.status(200).json(buildSuccessResponse(order, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async cancel(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const orderId = UuidParamSchema.parse(req.params.id);
        const parsed = CancelOrderRequestSchema.parse(req.body ?? {});
        const order = await cancelOrder(
          resolveAdminClient(),
          req.auth.userId,
          orderId,
          parsed,
          new Date(),
          {
            ...(options.logger ? { logger: options.logger } : {}),
            ...(getRequestId(req) ? { requestId: getRequestId(req)! } : {}),
          },
          lifecycleOpts,
        );
        res.status(200).json(buildSuccessResponse(order, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    /**
     * Authenticated SSE live order tracking stream: GET /api/orders/:id/events
     * Verifies ownership before opening the stream, pushes status transitions &
     * remaining simulated ETA, cleans up timers on disconnect, and closes on terminal state.
     */
    async events(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const orderId = UuidParamSchema.parse(req.params.id);
        const adminClient = resolveAdminClient();
        const userId = req.auth.userId;
        const lifecycleOpts = {
          mode: options.env.ORDER_SIM_MODE,
          timeMultiplier: options.env.ORDER_SIM_TIME_MULTIPLIER,
        };

        // Verify ownership BEFORE sending SSE headers.
        let order = await getOrder(adminClient, userId, orderId, new Date(), lifecycleOpts);

        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        if (typeof res.flushHeaders === 'function') {
          res.flushHeaders();
        }

        const sendSnapshot = (current: typeof order) => {
          if (res.writableEnded || res.destroyed) return;
          const remaining = computeRemainingEtaMinutes(
            current.status,
            current.created_at,
            current.estimated_delivery_minutes,
            new Date(),
            { ...lifecycleOpts, estimatedDeliveryMinutes: current.estimated_delivery_minutes },
          );
          const payload = {
            order_id: current.id,
            status: current.status,
            remaining_eta_minutes: remaining,
            estimated_delivery_minutes: current.estimated_delivery_minutes,
            cancellable: canCancelOrder(current.status),
            is_simulated: true,
            simulation_mode: options.env.ORDER_SIM_MODE,
            updated_at: current.updated_at,
            cancelled_at: current.cancelled_at,
          };
          res.write(`event: order_status\n`);
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        };

        sendSnapshot(order);
        if (TERMINAL_STATUSES.has(order.status)) {
          res.end();
          return;
        }

        let closed = false;
        const interval = setInterval(async () => {
          if (closed || res.writableEnded || res.destroyed) {
            clearInterval(interval);
            return;
          }
          try {
            const latest = await getOrder(adminClient, userId, orderId, new Date(), lifecycleOpts);
            const changed = latest.status !== order.status;
            order = latest;
            if (changed || !TERMINAL_STATUSES.has(latest.status)) {
              sendSnapshot(latest);
            }
            if (TERMINAL_STATUSES.has(latest.status)) {
              clearInterval(interval);
              res.end();
            }
          } catch {
            clearInterval(interval);
            if (!res.writableEnded) res.end();
          }
        }, 5_000);
        interval.unref?.();

        res.on('close', () => {
          closed = true;
          clearInterval(interval);
        });
      } catch (error) {
        if (res.headersSent) {
          res.end();
          return;
        }
        next(error);
      }
    },
  };
}
