import { z } from 'zod';
import {
  DISH_VEG_TYPES,
  KNOWN_ALLERGENS,
  MCP_TOOL_NAMES,
  SUPPORTED_CITIES,
  USER_DIETS,
} from '../constants/index.js';

export const CitySchema = z.enum(SUPPORTED_CITIES);
export const DietSchema = z.enum(USER_DIETS);
export const DishVegTypeSchema = z.enum(DISH_VEG_TYPES);
export const AllergenSchema = z.enum(KNOWN_ALLERGENS);
export const McpToolNameSchema = z.enum(MCP_TOOL_NAMES);

export const ApiErrorBodySchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});

export const ApiErrorResponseSchema = z.object({
  success: z.literal(false),
  error: ApiErrorBodySchema,
  requestId: z.string().optional(),
  timestamp: z.string(),
});

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  timestamp: z.string(),
});

export const DependencyStatusSchema = z.enum([
  'ready',
  'not_configured',
  'unavailable',
  'degraded',
]);

export const DependencyCheckSchema = z.object({
  status: DependencyStatusSchema,
  configured: z.boolean(),
  message: z.string(),
});

export const ReadyResponseSchema = z.object({
  ready: z.boolean(),
  mode: z.enum(['shell', 'configured']),
  dependencies: z.object({
    supabase: DependencyCheckSchema,
    gemini: DependencyCheckSchema,
  }),
  timestamp: z.string(),
});

export const StatusResponseSchema = z.object({
  service: z.string(),
  version: z.string(),
  phase: z.string(),
  environment: z.enum(['development', 'test', 'production']),
  capabilities: z.object({
    databaseConnected: z.boolean(),
    authenticationEnabled: z.boolean(),
    commerceApiEnabled: z.boolean(),
    mcpServerEnabled: z.boolean(),
    genieAgentEnabled: z.boolean(),
  }),
  contracts: z.object({
    mcpEndpoint: z.string(),
    mcpTools: z.array(McpToolNameSchema),
    evalTokenEndpoint: z.string(),
  }),
  timestamp: z.string(),
});

export const EvalTokenRequestSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().trim().min(1)).default([]),
  city: CitySchema,
  budget: z.number().int().positive().optional(),
});

export const EvalTokenResponseSchema = z.object({
  token: z.string().min(1),
});
