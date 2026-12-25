import type { SupabaseClient } from '@supabase/supabase-js';
import { MenuQuerySchema, RestaurantQuerySchema } from '@twiggy/shared';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { isSupabaseConfigured, type EnvConfig } from '../config/env.js';
import { createAnonSupabaseClient } from '../db/supabase.js';
import { getRequestId } from '../middleware/requestId.js';
import { findProfileByUserId } from '../repositories/profile.repository.js';
import {
  getDishWithAlternatives,
  getRestaurantById,
  getRestaurantMenu,
  searchRestaurants,
  type UserLocationAndSafety,
} from '../services/catalog.service.js';
import { AppError, buildSuccessResponse } from '../utils/errors.js';

const RestaurantIdParamSchema = z
  .string()
  .regex(/^R\d{3,}$/, 'Expected valid restaurant ID (e.g. R001)');
const DishIdParamSchema = z.string().regex(/^D\d{4,}$/, 'Expected valid dish ID (e.g. D0001)');

export interface CatalogControllerOptions {
  env: EnvConfig;
  getAnonClient?: () => SupabaseClient;
}

export function createCatalogController(options: CatalogControllerOptions) {
  const resolveClient = (req: Request): SupabaseClient => {
    if (req.supabase) return req.supabase;
    if (options.getAnonClient) return options.getAnonClient();
    if (!isSupabaseConfigured(options.env)) {
      throw new AppError({
        statusCode: 503,
        code: 'DATABASE_NOT_CONFIGURED',
        message: 'Supabase database credentials are not configured',
      });
    }
    return createAnonSupabaseClient(options.env);
  };

  const resolveUserContext = async (req: Request): Promise<UserLocationAndSafety> => {
    if (!req.auth || !req.supabase) return {};
    try {
      const profile = await findProfileByUserId(req.supabase, req.auth.userId);
      if (!profile) return {};
      return {
        diet: profile.diet,
        allergens: profile.allergens,
        latitude: profile.latitude,
        longitude: profile.longitude,
      };
    } catch {
      return {};
    }
  };

  return {
    async listRestaurants(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const query = RestaurantQuerySchema.parse(req.query);
        const userContext = await resolveUserContext(req);
        const result = await searchRestaurants(resolveClient(req), query, userContext);
        res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async getRestaurant(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const restaurantId = RestaurantIdParamSchema.parse(req.params.id);
        const userContext = await resolveUserContext(req);
        const result = await getRestaurantById(resolveClient(req), restaurantId, userContext);
        res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async getMenu(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const restaurantId = RestaurantIdParamSchema.parse(req.params.id);
        const query = MenuQuerySchema.parse(req.query);
        const userContext = await resolveUserContext(req);
        const result = await getRestaurantMenu(
          resolveClient(req),
          restaurantId,
          query,
          userContext,
        );
        res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async getDish(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const dishId = DishIdParamSchema.parse(req.params.id);
        const userContext = await resolveUserContext(req);
        const result = await getDishWithAlternatives(resolveClient(req), dishId, userContext);
        res.status(200).json(buildSuccessResponse(result, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },
  };
}
