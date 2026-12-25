import { z } from 'zod';
import {
  CART_STATUSES,
  CUISINES,
  DISH_VEG_TYPES,
  KNOWN_ALLERGENS,
  MCP_TOOL_NAMES,
  MESSAGE_ROLES,
  ORDER_STATUSES,
  PAISE_PER_RUPEE,
  SUPPORTED_CITIES,
  USER_DIETS,
} from '../constants/index.js';

export const CitySchema = z.enum(SUPPORTED_CITIES);
export const DietSchema = z.enum(USER_DIETS);
export const DishVegTypeSchema = z.enum(DISH_VEG_TYPES);
export const AllergenSchema = z.enum(KNOWN_ALLERGENS);
export const CuisineSchema = z.enum(CUISINES);
export const CartStatusSchema = z.enum(CART_STATUSES);
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export const MessageRoleSchema = z.enum(MESSAGE_ROLES);
export const McpToolNameSchema = z.enum(MCP_TOOL_NAMES);

export const OpenHoursSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM-HH:MM format');

// --- Raw dataset schemas (source JSON files under data/) ---

export const DatasetRestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/, 'Expected restaurant ID format R001'),
  name: z.string().trim().min(1),
  city: CitySchema,
  cuisine: CuisineSchema,
  description: z.string().min(1),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  rating: z.number().finite().min(0).max(5),
  open_hours: OpenHoursSchema,
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export const DatasetDishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/, 'Expected dish ID format D0001'),
  restaurant_id: z.string().regex(/^R\d{3}$/, 'Expected restaurant ID format R001'),
  name: z.string().trim().min(1),
  veg_type: DishVegTypeSchema,
  jain_friendly: z.boolean(),
  // Dataset contains spice_level 0 even though data/README.md notes 1 to 5.
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().finite().min(0).max(5),
});

export const DatasetIntentSchema = z.object({
  id: z.number().int().positive(),
  profile: z.object({
    diet: DietSchema,
    allergens: z.array(AllergenSchema),
    city: CitySchema,
    budget: z.number().int().positive().optional(),
  }),
  text: z.string().trim().min(1),
  expect: z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])),
});

/**
 * Converts a non-negative integer rupee value from the dataset into exact
 * integer paise without floating-point arithmetic.
 */
export function integerRupeesToPaise(rupees: number): number {
  if (!Number.isSafeInteger(rupees) || rupees < 0) {
    throw new RangeError(`Expected a non-negative safe integer rupee amount, got ${rupees}`);
  }
  const paise = rupees * PAISE_PER_RUPEE;
  if (!Number.isSafeInteger(paise)) {
    throw new RangeError(`Rupee amount overflows safe integer paise range: ${rupees}`);
  }
  return paise;
}

// --- API response & contract schemas ---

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
    database: DependencyCheckSchema,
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
