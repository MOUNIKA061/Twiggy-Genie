import {
  AllergenSchema,
  CitySchema,
  CuisineSchema,
  DietSchema,
  DishVegTypeSchema,
  McpDishIdSchema,
  McpRestaurantIdSchema,
  McpUuidSchema,
  OpenHoursSchema,
  OrderStatusSchema,
} from '@twiggy/shared';
import { z } from 'zod';

const amount = z.number().nonnegative();
const count = z.number().int().nonnegative();
const eta = count.nullable();
const allergens = z.array(AllergenSchema);
const restaurant = z.object({
  id: McpRestaurantIdSchema,
  name: z.string(),
  city: CitySchema,
  cuisine: CuisineSchema,
  rating: amount,
  price_band: count,
  open_hours: OpenHoursSchema,
  is_open: z.boolean(),
  currently_open: z.boolean(),
  availability_reason: z.string().nullable(),
  estimated_eta_minutes: eta,
  distance_km: amount.nullable(),
  eta_source: z.string(),
  untrusted_description: z.string().nullable().optional(),
});
const totals = {
  subtotal_inr: amount,
  delivery_fee_inr: amount,
  total_inr: amount,
  estimated_delivery_minutes: eta,
};
const restaurantGroups = z
  .array(
    z.object({
      restaurant,
      item_count: count,
      subtotal_inr: amount,
      delivery_fee_inr: amount,
      estimated_delivery_minutes: eta,
    }),
  )
  .optional();
const orderItem = z.object({
  dish_id: McpDishIdSchema,
  name: z.string(),
  quantity: count,
  unit_price_inr: amount,
  line_total_inr: amount,
});
const cartItem = orderItem.extend({
  restaurant_id: McpRestaurantIdSchema.optional(),
  restaurant_name: z.string().optional(),
  veg_type: DishVegTypeSchema,
  jain_friendly: z.boolean(),
  allergens,
});
const cart = z.object({
  cart_id: McpUuidSchema.nullable(),
  version: count,
  is_multi_restaurant: z.boolean(),
  restaurant: restaurant.nullable(),
  restaurant_groups: restaurantGroups,
  items: z.array(cartItem),
  item_count: count,
  ...totals,
});
const order = z.object({
  order_id: McpUuidSchema,
  status: OrderStatusSchema,
  restaurant_id: McpRestaurantIdSchema,
  restaurant_name: z.string().nullable(),
  total_inr: amount,
});
const cancellation = {
  cancelled_at: z.string().nullable(),
  cancellation_reason: z.string().nullable(),
};

/** Successful structured payloads already returned by the eight public tools. */
export const mcpOutputSchemas = {
  search_restaurants: z.object({
    restaurants: z.array(restaurant),
    total_matches: count,
    returned_count: count,
    applied_filters: z.object({
      city: CitySchema.nullable(),
      diet: DietSchema.nullable(),
      saved_diet_enforced: DietSchema.nullable(),
      saved_allergens_enforced: allergens,
      max_price_inr: amount.nullable(),
    }),
    data_notice: z.string(),
  }),
  get_menu: z.object({
    restaurant,
    dishes: z.array(
      z.object({
        id: McpDishIdSchema,
        name: z.string(),
        price_inr: amount,
        veg_type: DishVegTypeSchema,
        jain_friendly: z.boolean(),
        spice_level: count,
        allergens,
        prep_minutes: count,
        rating: amount,
        is_available: z.boolean(),
        estimated_eta_minutes: eta,
      }),
    ),
    dish_count: count,
    applied_safety: z.object({
      saved_diet_enforced: DietSchema.nullable(),
      saved_allergens_enforced: allergens,
      additional_allergens_excluded: allergens,
    }),
    data_notice: z.string(),
  }),
  add_to_cart: cart,
  view_cart: cart.extend({
    empty: z.boolean(),
    budget_warning: z.string().nullable(),
    items: z.array(cartItem.extend({ is_available: z.boolean() })),
  }),
  preview_order: z.object({
    order_placed: z.literal(false),
    confirmation_id: McpUuidSchema,
    cart_id: McpUuidSchema,
    cart_version: count,
    is_multi_restaurant: z.boolean(),
    restaurant,
    restaurant_groups: restaurantGroups,
    items: z.array(orderItem),
    ...totals,
    delivery_address: z.string().nullable(),
    expires_at: z.string(),
    requires_high_value_approval: z.boolean(),
    high_value_threshold_inr: amount,
    high_value_approved: z.boolean(),
    warnings: z.array(z.string()),
    next_step: z.string(),
  }),
  place_order: order.extend({
    checkout_group_id: McpUuidSchema.optional(),
    ...totals,
    created_at: z.string(),
    items: z.array(orderItem),
  }),
  track_order: order.extend({
    estimated_delivery_minutes: eta,
    created_at: z.string(),
    updated_at: z.string(),
    ...cancellation,
    items: z.array(orderItem),
  }),
  cancel_order: order.extend(cancellation),
};
