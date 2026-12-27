import { z } from 'zod';
import {
  CART_STATUSES,
  CUISINES,
  DEFAULT_MCP_TOKEN_TTL_DAYS,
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

const ALLERGEN_ALIASES: Record<string, (typeof KNOWN_ALLERGENS)[number]> = {
  dairy: 'dairy',
  milk: 'dairy',
  egg: 'egg',
  eggs: 'egg',
  gluten: 'gluten',
  wheat: 'gluten',
  peanut: 'peanut',
  peanuts: 'peanut',
  shellfish: 'shellfish',
  soy: 'soy',
  soya: 'soy',
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
};

/**
 * Normalizes caller-supplied allergen strings (e.g. "peanuts", "Tree Nuts")
 * to the canonical singular snake_case values enforced by PostgreSQL CHECK constraints.
 */
export function normalizeAllergen(raw: string): (typeof KNOWN_ALLERGENS)[number] | null {
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return ALLERGEN_ALIASES[key] ?? null;
}

export const NormalizedAllergenSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value, ctx) => {
    const normalized = normalizeAllergen(value);
    if (!normalized) {
      ctx.addIssue({
        code: 'custom',
        message: `Unsupported allergen "${value}". Supported: ${KNOWN_ALLERGENS.join(', ')}`,
      });
      return z.NEVER;
    }
    return normalized;
  });

export const NormalizedAllergenListSchema = z
  .array(NormalizedAllergenSchema)
  .max(KNOWN_ALLERGENS.length * 2)
  .transform((values) => [...new Set(values)]);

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

/**
 * Converts integer paise back to integer rupees (rounded down only when exact division expected).
 */
export function paiseToRupees(paise: number): number {
  return paise / PAISE_PER_RUPEE;
}

// --- Profile schemas ---

export const SoftPreferencesSchema = z
  .object({
    avoid_desserts: z.boolean().optional(),
    low_sugar: z.boolean().optional(),
    less_oily_or_fried: z.boolean().optional(),
    light_meals: z.boolean().optional(),
    preferred_cuisines: z.array(CuisineSchema).max(CUISINES.length).optional(),
    avoid_cuisines: z.array(CuisineSchema).max(CUISINES.length).optional(),
    preferred_spice_level: z.enum(['mild', 'medium', 'spicy']).nullable().optional(),
    preferred_meal_categories: z
      .array(z.enum(['breakfast', 'main', 'snack', 'dessert', 'beverage']))
      .max(5)
      .optional(),
    preferred_delivery_minutes: z.number().int().min(5).max(180).nullable().optional(),
    delivery_instructions: z.string().trim().max(300).nullable().optional(),
    language: z.enum(['en-IN', 'hi-IN']).optional(),
    voice_output: z.boolean().optional(),
  })
  .strict();

export const ProfileResponseSchema = z.object({
  user_id: z.string().uuid(),
  display_name: z.string().nullable(),
  city: CitySchema.nullable(),
  diet: DietSchema.nullable(),
  allergens: z.array(AllergenSchema),
  default_budget_paise: z.number().int().positive().nullable(),
  default_budget_inr: z.number().int().positive().nullable(),
  address: z.string().nullable(),
  latitude: z.number().finite().min(-90).max(90).nullable(),
  longitude: z.number().finite().min(-180).max(180).nullable(),
  preferences: SoftPreferencesSchema.default({}),
  is_eval_user: z.boolean(),
  is_complete: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/**
 * Strict schema rejects protected fields (user_id, is_eval_user, timestamps)
 * to prevent mass-assignment attacks.
 */
export const UpdateProfileRequestSchema = z
  .object({
    display_name: z.string().trim().min(1).max(100).nullable().optional(),
    city: CitySchema.nullable().optional(),
    diet: DietSchema.nullable().optional(),
    allergens: NormalizedAllergenListSchema.optional(),
    default_budget_inr: z.number().int().min(1).max(1_000_000).nullable().optional(),
    address: z.string().trim().min(1).max(500).nullable().optional(),
    latitude: z.number().finite().min(-90).max(90).nullable().optional(),
    longitude: z.number().finite().min(-180).max(180).nullable().optional(),
    preferences: SoftPreferencesSchema.optional(),
  })
  .strict();

export function isProfileComplete(profile: { city: string | null; diet: string | null }): boolean {
  return Boolean(profile.city && profile.diet);
}

// --- MCP token management schemas ---

export const CreateMcpTokenRequestSchema = z
  .object({
    label: z.string().trim().min(1, 'Token name is required').max(80),
    expires_in_days: z.number().int().min(1).max(365).default(DEFAULT_MCP_TOKEN_TTL_DAYS),
  })
  .strict();

export const McpTokenMetadataSchema = z.object({
  id: z.string().uuid(),
  label: z.string(),
  token_prefix: z.string(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  last_used_at: z.string().nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
});

export const CreateMcpTokenResponseSchema = z.object({
  token: z.string().min(1),
  metadata: McpTokenMetadataSchema,
});

export const McpTokenListResponseSchema = z.object({
  tokens: z.array(McpTokenMetadataSchema),
});

export const RevokeMcpTokenResponseSchema = z.object({
  id: z.string().uuid(),
  revoked_at: z.string(),
});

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

export const EvalTokenRequestSchema = z
  .object({
    diet: DietSchema,
    allergens: NormalizedAllergenListSchema.default([]),
    city: CitySchema,
    budget: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict();

export const EvalTokenResponseSchema = z.object({
  token: z.string().min(1),
});
