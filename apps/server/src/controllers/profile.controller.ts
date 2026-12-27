import { UpdateProfileRequestSchema } from '@twiggy/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { NextFunction, Request, Response } from 'express';
import { getRequestId } from '../middleware/requestId.js';
import { getOwnProfile, updateOwnProfile } from '../services/profile.service.js';
import { discoveryMenuCache, invalidateUserProfileCache } from '../utils/cache.js';
import { AppError, buildSuccessResponse } from '../utils/errors.js';

export interface ProfileControllerDeps {
  getAdminClient?: () => SupabaseClient;
}

export function createProfileController(deps: ProfileControllerDeps = {}) {
  return {
    async getProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth || !req.supabase) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }

        const profile = await getOwnProfile(req.supabase, req.auth.userId);
        res.status(200).json(buildSuccessResponse(profile, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },

    async updateProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        if (!req.auth || !req.supabase) {
          throw new AppError({
            statusCode: 401,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required',
          });
        }

        const parsed = UpdateProfileRequestSchema.parse(req.body ?? {});
        const adminClient = deps.getAdminClient?.();
        const profile = await updateOwnProfile(req.supabase, req.auth.userId, parsed, adminClient);
        invalidateUserProfileCache(req.auth.userId);
        discoveryMenuCache.clear();
        res.status(200).json(buildSuccessResponse(profile, getRequestId(req)));
      } catch (error) {
        next(error);
      }
    },
  };
}
