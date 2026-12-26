import { z } from 'zod';
import { MAX_ITEM_QUANTITY } from './commerce.js';
import { CitySchema, CuisineSchema, DietSchema, NormalizedAllergenListSchema } from './index.js';

export const MCP_MAX_SEARCH_LIMIT = 50;
export const MCP_DEFAULT_SEARCH_LIMIT = 10;

export const McpRestaurantIdSchema = z
  .string()
  .trim()
  .regex(/^R\d{3,}$/, 'Expected valid restaurant ID (e.g. R001)');

export const McpDishIdSchema = z
  .string()
  .trim()
  .regex(/^D\d{4,}$/, 'Expected valid dish ID (e.g. D0001)');

export const McpUuidSchema = z.string().trim().uuid('Expected a valid UUID');

/**
 * Tool 1: search_restaurants
 * Strict schema rejects unknown fields such as spoofed user_id.
 */
export const McpSearchRestaurantsInputSchema = z
  .object({
    city: CitySchema.optional().describe(
      'City to search in. Defaults to the authenticated user saved city when omitted.',
    ),
    cuisine: CuisineSchema.optional().describe('Filter by restaurant cuisine category.'),
    diet: DietSchema.optional().describe(
      'Dietary requirement. Cannot weaken the authenticated user saved dietary restriction.',
    ),
    max_price: z
      .number()
      .int()
      .min(1)
      .max(1_000_000)
      .optional()
      .describe('Maximum dish price in INR. Only returns restaurants with an eligible dish.'),
    min_rating: z
      .number()
      .finite()
      .min(0)
      .max(5)
      .optional()
      .describe('Minimum restaurant rating (0 to 5).'),
    max_eta: z
      .number()
      .int()
      .min(1)
      .max(240)
      .optional()
      .describe('Maximum estimated delivery time in minutes.'),
    query: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe('Search text to match restaurant names.'),
    open_now: z
      .boolean()
      .optional()
      .describe('When true, return only restaurants currently open in IST.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MCP_MAX_SEARCH_LIMIT)
      .optional()
      .describe(`Maximum number of restaurants to return (default ${MCP_DEFAULT_SEARCH_LIMIT}).`),
  })
  .strict();

/**
 * Tool 2: get_menu
 */
export const McpGetMenuInputSchema = z
  .object({
    restaurant_id: McpRestaurantIdSchema.describe('Restaurant identifier (e.g. R001).'),
    query: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe('Optional search text to filter dish names.'),
    diet: DietSchema.optional().describe(
      'Optional dietary filter. Combined strictly with saved profile diet.',
    ),
    max_price: z
      .number()
      .int()
      .min(1)
      .max(1_000_000)
      .optional()
      .describe('Maximum dish price in INR.'),
    spice_level: z
      .number()
      .int()
      .min(0)
      .max(5)
      .optional()
      .describe('Exact spice level (0 mildest to 5 spiciest).'),
    max_spice: z
      .number()
      .int()
      .min(0)
      .max(5)
      .optional()
      .describe('Maximum spice level (0 mildest to 5 spiciest).'),
    exclude_allergens: NormalizedAllergenListSchema.optional().describe(
      'Additional allergens to exclude; combined safely with saved profile restrictions.',
    ),
    available_only: z
      .boolean()
      .optional()
      .describe('When true (default), return only currently available dishes.'),
  })
  .strict();

/**
 * Tool 3: add_to_cart
 * Rejects client-supplied prices, totals, or user IDs.
 */
export const McpAddToCartInputSchema = z
  .object({
    dish_id: McpDishIdSchema.describe('Dish identifier (e.g. D0001).'),
    quantity: z
      .number()
      .int()
      .min(1)
      .max(MAX_ITEM_QUANTITY)
      .describe(`Positive integer quantity (1 to ${MAX_ITEM_QUANTITY}).`),
    replace_cart: z
      .boolean()
      .optional()
      .describe(
        'Must only be set true after the user explicitly confirms replacing an active cart from a different restaurant.',
      ),
  })
  .strict();

/**
 * Tool 4: view_cart
 * Strictly forbids passing user_id or any other fields.
 */
export const McpViewCartInputSchema = z.object({}).strict();

/**
 * Tool 5: preview_order
 */
export const McpPreviewOrderInputSchema = z
  .object({
    max_budget_inr: z
      .number()
      .int()
      .min(1)
      .max(1_000_000)
      .optional()
      .describe('Optional hard maximum order total in INR.'),
    delivery_address: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe('Optional delivery address override for this preview.'),
  })
  .strict();

/**
 * Tool 6: place_order
 * Strictly forbids unverified flags like high_value_approved: true or spoofed user_id.
 */
export const McpPlaceOrderInputSchema = z
  .object({
    confirmation_id: McpUuidSchema.describe(
      'Valid, unexpired confirmation UUID returned by preview_order after explicit user approval.',
    ),
  })
  .strict();

/**
 * Tool 7: track_order
 */
export const McpTrackOrderInputSchema = z
  .object({
    order_id: McpUuidSchema.describe('Order UUID belonging to the authenticated user.'),
  })
  .strict();

/**
 * Tool 8: cancel_order
 */
export const McpCancelOrderInputSchema = z
  .object({
    order_id: McpUuidSchema.describe('Order UUID belonging to the authenticated user.'),
    reason: z.string().trim().min(1).max(300).optional().describe('Optional cancellation reason.'),
  })
  .strict();
