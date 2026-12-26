import type { SupabaseClient } from '@supabase/supabase-js';
import type { Allergen, City, Cuisine, DishVegType } from '@twiggy/shared';
import { measureDbCall } from '../utils/requestTiming.js';

export interface RestaurantDbRow {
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

export interface DishDbRow {
  id: string;
  restaurant_id: string;
  name: string;
  price_paise: number;
  veg_type: DishVegType;
  jain_friendly: boolean;
  allergens: Allergen[];
  spice_level: number;
  prep_minutes: number;
  rating: number;
  is_available: boolean;
}

const RESTAURANT_COLUMNS =
  'id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band';
const DISH_COLUMNS =
  'id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating, is_available';

export async function listAllRestaurants(client: SupabaseClient): Promise<RestaurantDbRow[]> {
  const { data, error } = await measureDbCall(() =>
    client.from('restaurants').select(RESTAURANT_COLUMNS).order('id', { ascending: true }),
  );

  if (error) throw error;
  return (data ?? []) as RestaurantDbRow[];
}

export async function findRestaurantById(
  client: SupabaseClient,
  restaurantId: string,
): Promise<RestaurantDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    client.from('restaurants').select(RESTAURANT_COLUMNS).eq('id', restaurantId).maybeSingle(),
  );

  if (error) throw error;
  return data as RestaurantDbRow | null;
}

export async function listDishesByRestaurant(
  client: SupabaseClient,
  restaurantId: string,
): Promise<DishDbRow[]> {
  const { data, error } = await measureDbCall(() =>
    client
      .from('dishes')
      .select(DISH_COLUMNS)
      .eq('restaurant_id', restaurantId)
      .order('id', { ascending: true }),
  );

  if (error) throw error;
  return (data ?? []) as DishDbRow[];
}

export interface DietDishSummaryRow {
  restaurant_id: string;
  veg_type: DishVegType;
  jain_friendly: boolean;
  prep_minutes: number;
  price_paise?: number;
  allergens?: Allergen[] | null;
}

/**
 * Fetches diet-compatible summary rows across restaurants in ONE query (avoids N+1).
 */
export async function listDietDishSummaries(
  client: SupabaseClient,
  restaurantIds: ReadonlyArray<string>,
): Promise<DietDishSummaryRow[]> {
  if (restaurantIds.length === 0) return [];
  const { data, error } = await measureDbCall(() =>
    client
      .from('dishes')
      .select('restaurant_id, veg_type, jain_friendly, prep_minutes, price_paise, allergens')
      .in('restaurant_id', [...restaurantIds])
      .eq('is_available', true),
  );

  if (error) throw error;
  return (data ?? []) as DietDishSummaryRow[];
}

export async function findDishById(
  client: SupabaseClient,
  dishId: string,
): Promise<DishDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    client.from('dishes').select(DISH_COLUMNS).eq('id', dishId).maybeSingle(),
  );

  if (error) throw error;
  return data as DishDbRow | null;
}

export async function findDishesByIds(
  client: SupabaseClient,
  dishIds: ReadonlyArray<string>,
): Promise<DishDbRow[]> {
  if (dishIds.length === 0) return [];
  const { data, error } = await measureDbCall(() =>
    client
      .from('dishes')
      .select(DISH_COLUMNS)
      .in('id', [...dishIds]),
  );

  if (error) throw error;
  return (data ?? []) as DishDbRow[];
}
