import { API_PATHS } from '@twiggy/shared';
import { Router } from 'express';
import type { EnvConfig } from '../config/env.js';
import { createSystemController } from '../controllers/system.controller.js';

export function createRoutes(env: EnvConfig): Router {
  const router = Router();
  const systemController = createSystemController(env);

  router.get(API_PATHS.health, systemController.health);
  router.get(API_PATHS.ready, systemController.ready);
  router.get(API_PATHS.status, systemController.status);

  return router;
}
