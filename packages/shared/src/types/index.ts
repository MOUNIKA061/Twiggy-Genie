import type { z } from 'zod';
import type {
  AllergenSchema,
  ApiErrorResponseSchema,
  CartStatusSchema,
  CitySchema,
  CreateMcpTokenRequestSchema,
  CreateMcpTokenResponseSchema,
  CuisineSchema,
  DatasetDishSchema,
  DatasetIntentSchema,
  DatasetRestaurantSchema,
  DependencyCheckSchema,
  DependencyStatusSchema,
  DietSchema,
  DishVegTypeSchema,
  EvalTokenRequestSchema,
  EvalTokenResponseSchema,
  HealthResponseSchema,
  SoftPreferencesSchema,
  McpTokenListResponseSchema,
  McpTokenMetadataSchema,
  McpToolNameSchema,
  MessageRoleSchema,
  OrderStatusSchema,
  ProfileResponseSchema,
  ReadyResponseSchema,
  RevokeMcpTokenResponseSchema,
  StatusResponseSchema,
  UpdateProfileRequestSchema,
} from '../schemas/index.js';

export type City = z.infer<typeof CitySchema>;
export type Diet = z.infer<typeof DietSchema>;
export type DishVegType = z.infer<typeof DishVegTypeSchema>;
export type Allergen = z.infer<typeof AllergenSchema>;
export type Cuisine = z.infer<typeof CuisineSchema>;
export type CartStatus = z.infer<typeof CartStatusSchema>;
export type OrderStatus = z.infer<typeof OrderStatusSchema>;
export type MessageRole = z.infer<typeof MessageRoleSchema>;
export type McpToolName = z.infer<typeof McpToolNameSchema>;

export type DatasetRestaurant = z.infer<typeof DatasetRestaurantSchema>;
export type DatasetDish = z.infer<typeof DatasetDishSchema>;
export type DatasetIntent = z.infer<typeof DatasetIntentSchema>;

export type SoftPreferences = z.infer<typeof SoftPreferencesSchema>;
export type ProfileResponse = z.infer<typeof ProfileResponseSchema>;
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;

export type CreateMcpTokenRequest = z.infer<typeof CreateMcpTokenRequestSchema>;
export type McpTokenMetadata = z.infer<typeof McpTokenMetadataSchema>;
export type CreateMcpTokenResponse = z.infer<typeof CreateMcpTokenResponseSchema>;
export type McpTokenListResponse = z.infer<typeof McpTokenListResponseSchema>;
export type RevokeMcpTokenResponse = z.infer<typeof RevokeMcpTokenResponseSchema>;

export interface ProfileDbRow {
  user_id: string;
  display_name: string | null;
  city: City | null;
  diet: Diet | null;
  allergens: Allergen[];
  default_budget_paise: number | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  preferences?: SoftPreferences | null;
  is_eval_user: boolean;
  created_at: string;
  updated_at: string;
}

export interface McpTokenDbRow {
  id: string;
  user_id: string;
  label: string;
  token_prefix: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

/**
 * Row shape prepared for seeding into public.restaurants (money is absent on restaurants).
 * Official generated Database types will come from `supabase gen types --remote` when desired.
 */
export interface RestaurantSeedRow {
  id: string;
  name: string;
  city: City;
  cuisine: Cuisine;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

/**
 * Row shape prepared for seeding into public.dishes (rupee price converted to integer paise).
 */
export interface DishSeedRow {
  id: string;
  restaurant_id: string;
  name: string;
  price_paise: number;
  veg_type: DishVegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  prep_minutes: number;
  rating: number;
  is_available: boolean;
}

export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;
export type DependencyCheck = z.infer<typeof DependencyCheckSchema>;

export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ReadyResponse = z.infer<typeof ReadyResponseSchema>;
export type StatusResponse = z.infer<typeof StatusResponseSchema>;

export type EvalTokenRequest = z.infer<typeof EvalTokenRequestSchema>;
export type EvalTokenResponse = z.infer<typeof EvalTokenResponseSchema>;

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  requestId?: string;
  timestamp: string;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;
