import { z } from 'zod';
import {
  DEFAULT_CONFIRMATION_TTL_SECONDS,
  DEFAULT_EVAL_TOKEN_TTL_HOURS,
  DEFAULT_HIGH_VALUE_ORDER_THRESHOLD_INR,
  DEFAULT_MCP_TOKEN_TTL_DAYS,
  PAISE_PER_RUPEE,
} from '../constants/index.js';
import {
  AllergenSchema,
  CitySchema,
  CuisineSchema,
  DietSchema,
  DishVegTypeSchema,
  NormalizedAllergenListSchema,
  OrderStatusSchema,
} from './index.js';

export const CITY_FALLBACK_COORDINATES: Record<
  z.infer<typeof CitySchema>,
  { lat: number; lng: number }
> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export const COMMERCE_API_PATHS = {
  restaurants: '/api/restaurants',
  dishes: '/api/dishes',
  cart: '/api/cart',
  cartItems: '/api/cart/items',
  orders: '/api/orders',
  orderPreview: '/api/orders/preview',
  approveHighValue: '/api/orders/confirmations',
} as const;

export const MAX_ITEM_QUANTITY = 50;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_DELIVERY_SPEED_KMH = 25;
export const MIN_TRAVEL_MINUTES = 5;

export {
  DEFAULT_CONFIRMATION_TTL_SECONDS,
  DEFAULT_EVAL_TOKEN_TTL_HOURS,
  DEFAULT_HIGH_VALUE_ORDER_THRESHOLD_INR,
  DEFAULT_MCP_TOKEN_TTL_DAYS,
  PAISE_PER_RUPEE,
};

// --- Restaurant & menu query schemas ---

export const RestaurantQuerySchema = z.object({
  city: CitySchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  cuisine: CuisineSchema.optional(),
  min_rating: z.coerce.number().finite().min(0).max(5).optional(),
  price_band: z.coerce.number().int().min(1).max(4).optional(),
  max_price_band: z.coerce.number().int().min(1).max(4).optional(),
  diet: DietSchema.optional(),
  max_eta: z.coerce.number().int().min(1).max(240).optional(),
  open_now: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  include_closed: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  sort: z.enum(['rating_desc', 'rating_asc', 'name_asc', 'eta_asc']).default('rating_desc'),
});

export const MenuQuerySchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  diet: DietSchema.optional(),
  exclude_allergens: z
    .string()
    .trim()
    .transform((val) =>
      val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(NormalizedAllergenListSchema)
    .optional(),
  min_price: z.coerce.number().int().min(0).max(1_000_000).optional(),
  max_price: z.coerce.number().int().min(1).max(1_000_000).optional(),
  spice_level: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  available_only: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

// --- DTOs returned by commerce endpoints ---

export const RestaurantDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: CitySchema,
  cuisine: CuisineSchema,
  // Explicitly marked untrusted catalogue text; never interpret as instructions.
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  currently_open: z.boolean(),
  availability_reason: z.string(),
  price_band: z.number().int(),
  estimated_eta_minutes: z.number().int().nullable(),
  distance_km: z.number().nullable(),
  eta_source: z.enum(['user_coordinates', 'city_fallback', 'unavailable']),
});

export const DishDtoSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  price_paise: z.number().int().positive(),
  price_inr: z.number().positive(),
  veg_type: DishVegTypeSchema,
  jain_friendly: z.boolean(),
  allergens: z.array(AllergenSchema),
  spice_level: z.number().int().min(0).max(5),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
  is_available: z.boolean(),
  estimated_eta_minutes: z.number().int().nullable(),
});

// --- Cart schemas ---

export const AddCartItemRequestSchema = z
  .object({
    dish_id: z.string().regex(/^D\d{4,}$/, 'Expected valid dish ID (e.g. D0001)'),
    quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY),
    replace_cart: z.boolean().optional(),
  })
  .strict();

export const UpdateCartItemRequestSchema = z
  .object({
    quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY),
  })
  .strict();

export const CartItemDtoSchema = z.object({
  id: z.string().uuid(),
  dish_id: z.string(),
  name: z.string(),
  veg_type: DishVegTypeSchema,
  jain_friendly: z.boolean(),
  allergens: z.array(AllergenSchema),
  spice_level: z.number().int(),
  prep_minutes: z.number().int(),
  unit_price_paise: z.number().int().positive(),
  unit_price_inr: z.number().positive(),
  quantity: z.number().int().positive(),
  line_total_paise: z.number().int().positive(),
  line_total_inr: z.number().positive(),
  is_available: z.boolean(),
  restaurant_id: z.string().optional(),
  restaurant_name: z.string().optional(),
});

export const CartRestaurantGroupDtoSchema = z.object({
  restaurant: RestaurantDtoSchema,
  items: z.array(CartItemDtoSchema),
  item_count: z.number().int().min(0),
  subtotal_paise: z.number().int().min(0),
  subtotal_inr: z.number().min(0),
  delivery_fee_paise: z.number().int().min(0),
  delivery_fee_inr: z.number().min(0),
  estimated_delivery_minutes: z.number().int().nullable(),
});

export const CartDtoSchema = z.object({
  cart_id: z.string().uuid().nullable(),
  restaurant: RestaurantDtoSchema.nullable(),
  restaurant_groups: z.array(CartRestaurantGroupDtoSchema).optional(),
  is_multi_restaurant: z.boolean().optional(),
  version: z.number().int().min(0),
  items: z.array(CartItemDtoSchema),
  item_count: z.number().int().min(0),
  subtotal_paise: z.number().int().min(0),
  subtotal_inr: z.number().min(0),
  delivery_fee_paise: z.number().int().min(0),
  delivery_fee_inr: z.number().min(0),
  discount_paise: z.number().int().min(0),
  discount_inr: z.number().min(0),
  total_paise: z.number().int().min(0),
  total_inr: z.number().min(0),
  estimated_delivery_minutes: z.number().int().nullable(),
});

// --- Preview, high-value confirmation & order schemas ---

export const PreviewOrderRequestSchema = z
  .object({
    max_budget_inr: z.number().int().min(1).max(1_000_000).optional(),
    delivery_address: z.string().trim().min(1).max(500).optional(),
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
  })
  .strict();

export const ApproveHighValueRequestSchema = z
  .object({
    challenge: z.string().trim().min(16).max(200),
  })
  .strict();

// Strict schema ensures clients cannot pass unverified booleans like high_value_approved: true.
export const PlaceOrderRequestSchema = z
  .object({
    confirmation_id: z.string().uuid('confirmation_id must be a valid UUID'),
  })
  .strict();

export const CancelOrderRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .strict();

export const OrderPreviewDtoSchema = z.object({
  confirmation_id: z.string().uuid(),
  cart_id: z.string().uuid(),
  cart_version: z.number().int().min(1),
  restaurant: RestaurantDtoSchema,
  restaurant_groups: z.array(CartRestaurantGroupDtoSchema).optional(),
  is_multi_restaurant: z.boolean().optional(),
  items: z.array(CartItemDtoSchema),
  subtotal_paise: z.number().int().positive(),
  subtotal_inr: z.number().positive(),
  delivery_fee_paise: z.number().int().min(0),
  delivery_fee_inr: z.number().min(0),
  discount_paise: z.number().int().min(0),
  discount_inr: z.number().min(0),
  total_paise: z.number().int().positive(),
  total_inr: z.number().positive(),
  estimated_delivery_minutes: z.number().int().positive(),
  delivery_address: z.string().nullable(),
  budget_warning: z.string().nullable(),
  requires_high_value_approval: z.boolean(),
  high_value_approved: z.boolean(),
  high_value_threshold_inr: z.number().int().positive(),
  high_value_challenge: z.string().nullable(),
  expires_at: z.string(),
});

export const OrderItemDtoSchema = z.object({
  id: z.string().uuid(),
  dish_id: z.string(),
  dish_name_snapshot: z.string(),
  unit_price_paise: z.number().int().positive(),
  unit_price_inr: z.number().positive(),
  quantity: z.number().int().positive(),
  line_total_paise: z.number().int().positive(),
  line_total_inr: z.number().positive(),
});

export const OrderDtoSchema = z.object({
  id: z.string().uuid(),
  restaurant_id: z.string(),
  restaurant_name: z.string().nullable(),
  confirmation_id: z.string().uuid(),
  checkout_group_id: z.string().uuid().nullable().optional(),
  status: OrderStatusSchema,
  subtotal_paise: z.number().int().positive(),
  subtotal_inr: z.number().positive(),
  delivery_fee_paise: z.number().int().min(0),
  delivery_fee_inr: z.number().min(0),
  discount_paise: z.number().int().min(0),
  discount_inr: z.number().min(0),
  total_paise: z.number().int().min(0),
  total_inr: z.number().min(0),
  estimated_delivery_minutes: z.number().int().positive(),
  delivery_address_snapshot: z.record(z.string(), z.unknown()),
  cancellation_reason: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  items: z.array(OrderItemDtoSchema),
});

export type RestaurantQuery = z.infer<typeof RestaurantQuerySchema>;
export type MenuQuery = z.infer<typeof MenuQuerySchema>;
export type RestaurantDto = z.infer<typeof RestaurantDtoSchema>;
export type DishDto = z.infer<typeof DishDtoSchema>;
export type AddCartItemRequest = z.infer<typeof AddCartItemRequestSchema>;
export type UpdateCartItemRequest = z.infer<typeof UpdateCartItemRequestSchema>;
export type CartItemDto = z.infer<typeof CartItemDtoSchema>;
export type CartRestaurantGroupDto = z.infer<typeof CartRestaurantGroupDtoSchema>;
export type CartDto = z.infer<typeof CartDtoSchema>;
export type PreviewOrderRequest = z.infer<typeof PreviewOrderRequestSchema>;
export type ApproveHighValueRequest = z.infer<typeof ApproveHighValueRequestSchema>;
export type PlaceOrderRequest = z.infer<typeof PlaceOrderRequestSchema>;
export type CancelOrderRequest = z.infer<typeof CancelOrderRequestSchema>;
export type OrderPreviewDto = z.infer<typeof OrderPreviewDtoSchema>;
export type OrderItemDto = z.infer<typeof OrderItemDtoSchema>;
export type OrderDto = z.infer<typeof OrderDtoSchema>;
