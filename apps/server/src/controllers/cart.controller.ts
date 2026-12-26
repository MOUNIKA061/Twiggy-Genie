import type { SupabaseClient } from '@supabase/supabase-js';
import { AddCartItemRequestSchema, UpdateCartItemRequestSchema } from '@twiggy/shared';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { EnvConfig } from '../config/env.js';
import { createAdminSupabaseClient, isSupabaseAdminConfigured } from '../db/supabase.js';
import { getRequestId } from '../middleware/requestId.js';
import {
  addCartItem,
  clearCart,
  getCart,
  removeCartItem,
  updateCartItemQty,
} from '../services/cart.service.js';
import { AppError, buildSuccessResponse } from '../utils/errors.js';

const DishIdParamSchema = z.string().regex(/^D\d{4,}$/, 'Expected valid dish ID (e.g. D0001)');

export interface CartControllerOptions {
  env: EnvConfig;
  getAdminClient?: () => SupabaseClient;
}

export function createCartController(options: CartControllerOptions) {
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
    async get(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const cart = await getCart(resolveAdminClient(), req.auth.userId);
        res.status(200).json(buildSuccessResponse(cart, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async addItem(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const parsed = AddCartItemRequestSchema.parse(req.body ?? {});
        const cart = await addCartItem(resolveAdminClient(), req.auth.userId, parsed, new Date(), {
          multiRestaurantEnabled: options.env.MULTI_RESTAURANT_CART,
        });
        res.status(200).json(buildSuccessResponse(cart, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async updateItem(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const dishId = DishIdParamSchema.parse(req.params.dishId);
        const parsed = UpdateCartItemRequestSchema.parse(req.body ?? {});
        const cart = await updateCartItemQty(resolveAdminClient(), req.auth.userId, dishId, parsed);
        res.status(200).json(buildSuccessResponse(cart, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async removeItem(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const dishId = DishIdParamSchema.parse(req.params.dishId);
        const cart = await removeCartItem(resolveAdminClient(), req.auth.userId, dishId);
        res.status(200).json(buildSuccessResponse(cart, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async clear(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }
        const cart = await clearCart(resolveAdminClient(), req.auth.userId);
        res.status(200).json(buildSuccessResponse(cart, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },
  };
}
