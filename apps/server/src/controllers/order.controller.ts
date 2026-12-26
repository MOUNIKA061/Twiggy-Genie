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
        const orders = await listOrders(resolveAdminClient(), req.auth.userId);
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
        const order = await getOrder(resolveAdminClient(), req.auth.userId, orderId);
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
        );
        res.status(200).json(buildSuccessResponse(order, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },
  };
}
