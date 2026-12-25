import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DatasetDishSchema,
  DatasetIntentSchema,
  DatasetRestaurantSchema,
  EXPECTED_DATASET_COUNTS,
  integerRupeesToPaise,
  type DatasetDish,
  type DatasetIntent,
  type DatasetRestaurant,
  type DishSeedRow,
  type RestaurantSeedRow,
} from '@twiggy/shared';
import { z } from 'zod';

export interface ValidatedDataset {
  restaurants: DatasetRestaurant[];
  dishes: DatasetDish[];
  intents: DatasetIntent[];
  restaurantRows: RestaurantSeedRow[];
  dishRows: DishSeedRow[];
  summary: DatasetSummary;
}

export interface DatasetSummary {
  restaurantCount: number;
  dishCount: number;
  intentCount: number;
  cityCounts: Record<string, number>;
  closedRestaurantIds: string[];
  duplicateDishNameExtraRows: number;
  duplicateDishNameGroups: number;
  spiceLevelZeroCount: number;
  overnightHoursRestaurantCount: number;
  minPricePaise: number;
  maxPricePaise: number;
  nonStandardDescriptionIds: string[];
}

export class DatasetValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatasetValidationError';
  }
}

function isOvernightHours(openHours: string): boolean {
  const [start, end] = openHours.split('-');
  if (!start || !end) return false;
  return end < start;
}

export function validateAndTransformDataset(input: {
  rawRestaurants: unknown;
  rawDishes: unknown;
  rawIntents?: unknown;
}): ValidatedDataset {
  const restaurantsResult = z.array(DatasetRestaurantSchema).safeParse(input.rawRestaurants);
  if (!restaurantsResult.success) {
    const first = restaurantsResult.error.issues[0];
    throw new DatasetValidationError(
      `Invalid restaurants.json at ${first?.path.join('.') || 'root'}: ${first?.message}`,
    );
  }

  const dishesResult = z.array(DatasetDishSchema).safeParse(input.rawDishes);
  if (!dishesResult.success) {
    const first = dishesResult.error.issues[0];
    throw new DatasetValidationError(
      `Invalid dishes.json at ${first?.path.join('.') || 'root'}: ${first?.message}`,
    );
  }

  let intents: DatasetIntent[] = [];
  if (input.rawIntents !== undefined) {
    const intentsResult = z.array(DatasetIntentSchema).safeParse(input.rawIntents);
    if (!intentsResult.success) {
      const first = intentsResult.error.issues[0];
      throw new DatasetValidationError(
        `Invalid intents.json at ${first?.path.join('.') || 'root'}: ${first?.message}`,
      );
    }
    intents = intentsResult.data;
  }

  const restaurants = restaurantsResult.data;
  const dishes = dishesResult.data;

  // Enforce unique restaurant IDs.
  const restaurantIds = new Set<string>();
  for (const restaurant of restaurants) {
    if (restaurantIds.has(restaurant.id)) {
      throw new DatasetValidationError(`Duplicate restaurant ID detected: ${restaurant.id}`);
    }
    restaurantIds.add(restaurant.id);
  }

  // Enforce unique dish IDs and valid restaurant_id foreign keys.
  const dishIds = new Set<string>();
  for (const dish of dishes) {
    if (dishIds.has(dish.id)) {
      throw new DatasetValidationError(`Duplicate dish ID detected: ${dish.id}`);
    }
    dishIds.add(dish.id);

    if (!restaurantIds.has(dish.restaurant_id)) {
      throw new DatasetValidationError(
        `Dish ${dish.id} references unknown restaurant_id: ${dish.restaurant_id}`,
      );
    }
  }

  // Transform strictly — descriptions are preserved verbatim as untrusted data.
  const restaurantRows: RestaurantSeedRow[] = restaurants.map((restaurant) => ({
    id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    description: restaurant.description,
    lat: restaurant.lat,
    lng: restaurant.lng,
    rating: restaurant.rating,
    open_hours: restaurant.open_hours,
    is_open: restaurant.is_open,
    price_band: restaurant.price_band,
  }));

  const dishRows: DishSeedRow[] = dishes.map((dish) => ({
    id: dish.id,
    restaurant_id: dish.restaurant_id,
    name: dish.name,
    price_paise: integerRupeesToPaise(dish.price),
    veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly,
    spice_level: dish.spice_level,
    allergens: [...dish.allergens],
    prep_minutes: dish.prep_minutes,
    rating: dish.rating,
    is_available: true,
  }));

  const cityCounts: Record<string, number> = {};
  const closedRestaurantIds: string[] = [];
  const nonStandardDescriptionIds: string[] = [];
  let overnightHoursRestaurantCount = 0;

  for (const restaurant of restaurants) {
    cityCounts[restaurant.city] = (cityCounts[restaurant.city] ?? 0) + 1;
    if (!restaurant.is_open) closedRestaurantIds.push(restaurant.id);
    if (isOvernightHours(restaurant.open_hours)) overnightHoursRestaurantCount += 1;

    const standardDesc = `${restaurant.cuisine} favourites in ${restaurant.city}, cooked fresh.`;
    if (restaurant.description !== standardDesc) {
      nonStandardDescriptionIds.push(restaurant.id);
    }
  }

  const nameCounts = new Map<string, number>();
  let spiceLevelZeroCount = 0;
  let minPricePaise = Number.POSITIVE_INFINITY;
  let maxPricePaise = 0;

  for (const row of dishRows) {
    const key = `${row.restaurant_id}|${row.name}`;
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    if (row.spice_level === 0) spiceLevelZeroCount += 1;
    if (row.price_paise < minPricePaise) minPricePaise = row.price_paise;
    if (row.price_paise > maxPricePaise) maxPricePaise = row.price_paise;
  }

  let duplicateDishNameGroups = 0;
  let duplicateDishNameExtraRows = 0;
  for (const count of nameCounts.values()) {
    if (count > 1) {
      duplicateDishNameGroups += 1;
      duplicateDishNameExtraRows += count - 1;
    }
  }

  return {
    restaurants,
    dishes,
    intents,
    restaurantRows,
    dishRows,
    summary: {
      restaurantCount: restaurantRows.length,
      dishCount: dishRows.length,
      intentCount: intents.length,
      cityCounts,
      closedRestaurantIds,
      duplicateDishNameExtraRows,
      duplicateDishNameGroups,
      spiceLevelZeroCount,
      overnightHoursRestaurantCount,
      minPricePaise: Number.isFinite(minPricePaise) ? minPricePaise : 0,
      maxPricePaise,
      nonStandardDescriptionIds,
    },
  };
}

export async function loadAndValidateDatasetFromDisk(dataDir: string): Promise<ValidatedDataset> {
  const [restaurantsRaw, dishesRaw, intentsRaw] = await Promise.all([
    readFile(path.join(dataDir, 'restaurants.json'), 'utf8'),
    readFile(path.join(dataDir, 'dishes.json'), 'utf8'),
    readFile(path.join(dataDir, 'intents.json'), 'utf8'),
  ]);

  const dataset = validateAndTransformDataset({
    rawRestaurants: JSON.parse(restaurantsRaw) as unknown,
    rawDishes: JSON.parse(dishesRaw) as unknown,
    rawIntents: JSON.parse(intentsRaw) as unknown,
  });

  if (dataset.summary.restaurantCount !== EXPECTED_DATASET_COUNTS.restaurants) {
    throw new DatasetValidationError(
      `Expected ${EXPECTED_DATASET_COUNTS.restaurants} restaurants, found ${dataset.summary.restaurantCount}`,
    );
  }
  if (dataset.summary.dishCount !== EXPECTED_DATASET_COUNTS.dishes) {
    throw new DatasetValidationError(
      `Expected ${EXPECTED_DATASET_COUNTS.dishes} dishes, found ${dataset.summary.dishCount}`,
    );
  }
  if (dataset.summary.intentCount !== EXPECTED_DATASET_COUNTS.intents) {
    throw new DatasetValidationError(
      `Expected ${EXPECTED_DATASET_COUNTS.intents} intents, found ${dataset.summary.intentCount}`,
    );
  }

  return dataset;
}
