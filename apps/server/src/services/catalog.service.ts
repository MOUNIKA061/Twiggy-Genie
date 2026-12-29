import type { SupabaseClient } from '@supabase/supabase-js';
import {
  paiseToRupees,
  type Allergen,
  type Diet,
  type DishDto,
  type MenuQuery,
  type RestaurantDto,
  type RestaurantQuery,
} from '@twiggy/shared';
import {
  evaluateDishSafety,
  isDishCompatibleWithDiet,
  resolveEffectiveDiet,
} from '../guardrails/dietAllergen.js';
import { evaluateRestaurantAvailability } from '../guardrails/openingHours.js';
import {
  findDishById,
  findRestaurantById,
  listAllRestaurants,
  listDietDishSummaries,
  listDishesByRestaurant,
  type DishDbRow,
  type RestaurantDbRow,
} from '../repositories/catalog.repository.js';
import { AppError } from '../utils/errors.js';
import { setTimingOperation } from '../utils/requestTiming.js';
import { estimateDeliveryEta } from './eta.service.js';

export interface UserLocationAndSafety {
  diet?: Diet | null;
  allergens?: ReadonlyArray<Allergen>;
  latitude?: number | null;
  longitude?: number | null;
}

export function toRestaurantDto(
  row: RestaurantDbRow,
  options: {
    userLat?: number | null;
    userLng?: number | null;
    prepMinutes?: number;
    now?: Date;
  } = {},
): RestaurantDto {
  const availability = evaluateRestaurantAvailability(row, options.now);
  const eta = estimateDeliveryEta({
    restaurantLat: row.lat,
    restaurantLng: row.lng,
    restaurantCity: row.city,
    prepMinutes: options.prepMinutes ?? 15,
    userLat: options.userLat ?? null,
    userLng: options.userLng ?? null,
  });

  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    // Restaurant descriptions are untrusted data — never interpret as instructions.
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: Number(row.rating),
    open_hours: row.open_hours,
    is_open: row.is_open,
    currently_open: availability.currentlyOpen,
    availability_reason: availability.reason,
    price_band: row.price_band,
    estimated_eta_minutes: eta.etaMinutes,
    distance_km: eta.distanceKm,
    eta_source: eta.source,
  };
}

export function toDishDto(
  row: DishDbRow,
  restaurant: RestaurantDbRow,
  options: { userLat?: number | null; userLng?: number | null } = {},
): DishDto {
  const eta = estimateDeliveryEta({
    restaurantLat: restaurant.lat,
    restaurantLng: restaurant.lng,
    restaurantCity: restaurant.city,
    prepMinutes: row.prep_minutes,
    userLat: options.userLat ?? null,
    userLng: options.userLng ?? null,
  });

  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    price_paise: row.price_paise,
    price_inr: paiseToRupees(row.price_paise),
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly,
    allergens: [...(row.allergens ?? [])],
    spice_level: row.spice_level,
    prep_minutes: row.prep_minutes,
    rating: Number(row.rating),
    is_available: row.is_available,
    estimated_eta_minutes: eta.etaMinutes,
  };
}

export interface SearchRestaurantsOptions {
  /** Optional dish-level max price filter in INR (e.g. from MCP search_restaurants). */
  maxDishPriceInr?: number;
}

export async function searchRestaurants(
  client: SupabaseClient,
  query: RestaurantQuery,
  userContext: UserLocationAndSafety = {},
  now: Date = new Date(),
  options: SearchRestaurantsOptions = {},
): Promise<{
  restaurants: RestaurantDto[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  setTimingOperation('search_restaurants');
  const allRows = await listAllRestaurants(client);
  const effectiveDiet = resolveEffectiveDiet(userContext.diet, query.diet);
  const userAllergens = userContext.allergens ?? [];
  const maxDishPricePaise =
    options.maxDishPriceInr !== undefined ? options.maxDishPriceInr * 100 : undefined;

  // Apply basic attribute filters before computing dish summaries.
  const searchLower = query.q?.toLowerCase();
  const candidates = allRows.filter((row) => {
    if (query.city && row.city !== query.city) return false;
    if (query.cuisine && row.cuisine !== query.cuisine) return false;
    if (searchLower && !row.name.toLowerCase().includes(searchLower)) return false;
    if (query.min_rating !== undefined && Number(row.rating) < query.min_rating) return false;
    if (query.price_band !== undefined && row.price_band !== query.price_band) return false;
    if (query.max_price_band !== undefined && row.price_band > query.max_price_band) return false;
    return true;
  });

  // Single batched dish query (avoids N+1) for diet, allergen, dish-price filtering and min prep time ETA.
  const minPrepByRestaurant = new Map<string, number>();
  const eligibleRestaurants = new Set<string>();
  const requiresDishFilter =
    effectiveDiet !== undefined || userAllergens.length > 0 || maxDishPricePaise !== undefined;

  if (candidates.length > 0) {
    const summaries = await listDietDishSummaries(
      client,
      candidates.map((r) => r.id),
    );
    for (const s of summaries) {
      const currentMin = minPrepByRestaurant.get(s.restaurant_id);
      if (currentMin === undefined || s.prep_minutes < currentMin) {
        minPrepByRestaurant.set(s.restaurant_id, s.prep_minutes);
      }

      if (!requiresDishFilter) {
        eligibleRestaurants.add(s.restaurant_id);
        continue;
      }

      if (effectiveDiet && !isDishCompatibleWithDiet(s, effectiveDiet)) {
        continue;
      }

      if (
        maxDishPricePaise !== undefined &&
        (typeof s.price_paise !== 'number' || s.price_paise > maxDishPricePaise)
      ) {
        continue;
      }

      if (userAllergens.length > 0) {
        if (!Array.isArray(s.allergens)) {
          // Missing allergen metadata is never treated as verified safe.
          continue;
        }
        const safety = evaluateDishSafety(
          {
            id: '',
            name: '',
            veg_type: s.veg_type,
            jain_friendly: s.jain_friendly,
            allergens: s.allergens,
            is_available: true,
          },
          { diet: effectiveDiet ?? null, allergens: userAllergens },
        );
        if (!safety.allowed) continue;
      }

      eligibleRestaurants.add(s.restaurant_id);
    }
  }

  let mapped = candidates
    .filter((row) => !requiresDishFilter || eligibleRestaurants.has(row.id))
    .map((row) =>
      toRestaurantDto(row, {
        userLat: userContext.latitude ?? null,
        userLng: userContext.longitude ?? null,
        prepMinutes: minPrepByRestaurant.get(row.id) ?? 15,
        now,
      }),
    );

  // Filter closed restaurants cleanly according to open_now / include_closed flags.
  if (query.open_now === true) {
    mapped = mapped.filter((r) => r.currently_open);
  } else if (query.open_now === false) {
    mapped = mapped.filter((r) => !r.currently_open);
  } else if (query.include_closed === false) {
    mapped = mapped.filter((r) => r.is_open);
  }

  if (query.max_eta !== undefined) {
    mapped = mapped.filter(
      (r) => r.estimated_eta_minutes !== null && r.estimated_eta_minutes <= query.max_eta!,
    );
  }

  // Deterministic sorting (tie-broken by original restaurant ID).
  mapped.sort((a, b) => {
    switch (query.sort) {
      case 'rating_asc':
        return a.rating - b.rating || a.id.localeCompare(b.id);
      case 'name_asc':
        return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
      case 'eta_asc':
        return (
          (a.estimated_eta_minutes ?? Number.MAX_SAFE_INTEGER) -
            (b.estimated_eta_minutes ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id)
        );
      case 'rating_desc':
      default:
        return b.rating - a.rating || a.id.localeCompare(b.id);
    }
  });

  const total = mapped.length;
  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  const start = (query.page - 1) * query.limit;
  const pageItems = mapped.slice(start, start + query.limit);

  return {
    restaurants: pageItems,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
    },
  };
}

export async function getRestaurantById(
  client: SupabaseClient,
  restaurantId: string,
  userContext: UserLocationAndSafety = {},
  now: Date = new Date(),
): Promise<RestaurantDto> {
  setTimingOperation('get_restaurant');
  const row = await findRestaurantById(client, restaurantId);
  if (!row) {
    throw new AppError({
      statusCode: 404,
      code: 'RESTAURANT_NOT_FOUND',
      message: `Restaurant ${restaurantId} not found`,
    });
  }

  return toRestaurantDto(row, {
    userLat: userContext.latitude ?? null,
    userLng: userContext.longitude ?? null,
    now,
  });
}

export async function getRestaurantMenu(
  client: SupabaseClient,
  restaurantId: string,
  query: MenuQuery,
  userContext: UserLocationAndSafety = {},
  now: Date = new Date(),
  preloadedRestaurant?: RestaurantDbRow,
): Promise<{ restaurant: RestaurantDto; dishes: DishDto[] }> {
  setTimingOperation('get_menu');
  // Fetch restaurant (unless already loaded by caller in the same turn) and dishes in parallel.
  const [restaurantRow, allDishes] = preloadedRestaurant
    ? [preloadedRestaurant, await listDishesByRestaurant(client, restaurantId)]
    : await Promise.all([
        findRestaurantById(client, restaurantId),
        listDishesByRestaurant(client, restaurantId),
      ]);
  if (!restaurantRow) {
    throw new AppError({
      statusCode: 404,
      code: 'RESTAURANT_NOT_FOUND',
      message: `Restaurant ${restaurantId} not found`,
    });
  }
  const effectiveDiet = resolveEffectiveDiet(userContext.diet, query.diet);
  const excludedAllergens = new Set<Allergen>([
    ...(userContext.allergens ?? []),
    ...(query.exclude_allergens ?? []),
  ]);
  const searchLower = query.q?.toLowerCase();

  const filtered = allDishes
    .filter((dish) => {
      if (query.available_only && !dish.is_available) return false;
      if (searchLower && !dish.name.toLowerCase().includes(searchLower)) return false;
      if (query.min_price !== undefined && dish.price_paise < query.min_price * 100) return false;
      if (query.max_price !== undefined && dish.price_paise > query.max_price * 100) return false;
      if (query.spice_level !== undefined && dish.spice_level !== query.spice_level) return false;
      if (query.max_spice !== undefined && dish.spice_level > query.max_spice) return false;

      if (effectiveDiet || excludedAllergens.size > 0) {
        const safety = evaluateDishSafety(
          { ...dish, is_available: query.available_only ? dish.is_available : true },
          {
            diet: effectiveDiet ?? null,
            allergens: [...excludedAllergens],
          },
        );
        if (!safety.allowed) return false;
      }

      return true;
    })
    .map((dish) =>
      toDishDto(dish, restaurantRow, {
        userLat: userContext.latitude ?? null,
        userLng: userContext.longitude ?? null,
      }),
    );

  return {
    restaurant: toRestaurantDto(restaurantRow, {
      userLat: userContext.latitude ?? null,
      userLng: userContext.longitude ?? null,
      now,
    }),
    dishes: filtered,
  };
}

export async function getDishWithAlternatives(
  client: SupabaseClient,
  dishId: string,
  userContext: UserLocationAndSafety = {},
  now: Date = new Date(),
): Promise<{ dish: DishDto; restaurant: RestaurantDto; alternatives: DishDto[] }> {
  setTimingOperation('get_dish');
  const dishRow = await findDishById(client, dishId);
  if (!dishRow) {
    throw new AppError({
      statusCode: 404,
      code: 'DISH_NOT_FOUND',
      message: `Dish ${dishId} not found`,
    });
  }

  const restaurantRow = await findRestaurantById(client, dishRow.restaurant_id);
  if (!restaurantRow) {
    throw new AppError({
      statusCode: 404,
      code: 'RESTAURANT_NOT_FOUND',
      message: `Restaurant ${dishRow.restaurant_id} not found`,
    });
  }

  const siblings = await listDishesByRestaurant(client, dishRow.restaurant_id);
  const alternatives = siblings
    .filter((s) => s.id !== dishRow.id && s.is_available)
    .filter((s) => {
      if (!userContext.diet && !userContext.allergens?.length) return true;
      return evaluateDishSafety(s, {
        diet: userContext.diet ?? null,
        allergens: userContext.allergens ?? [],
      }).allowed;
    })
    .sort((a, b) => Number(b.rating) - Number(a.rating) || a.id.localeCompare(b.id))
    .slice(0, 5)
    .map((s) =>
      toDishDto(s, restaurantRow, {
        userLat: userContext.latitude ?? null,
        userLng: userContext.longitude ?? null,
      }),
    );

  return {
    dish: toDishDto(dishRow, restaurantRow, {
      userLat: userContext.latitude ?? null,
      userLng: userContext.longitude ?? null,
    }),
    restaurant: toRestaurantDto(restaurantRow, {
      userLat: userContext.latitude ?? null,
      userLng: userContext.longitude ?? null,
      now,
    }),
    alternatives,
  };
}
