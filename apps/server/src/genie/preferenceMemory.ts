import type { Cuisine, OrderDto } from '@twiggy/shared';
import { resolveMealContext, type MealPeriod } from './mealContext.js';

export interface DishPreferenceStat {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  count: number;
  weighted_score: number;
  last_ordered_at: string;
  last_unit_price_inr: number;
}

export interface RestaurantPreferenceStat {
  restaurant_id: string;
  restaurant_name: string;
  cuisine?: Cuisine;
  count: number;
  weighted_score: number;
  last_ordered_at: string;
}

export interface CuisinePreferenceStat {
  cuisine: Cuisine;
  count: number;
  weighted_score: number;
}

export interface ExtractedPreferenceMemory {
  eligible_order_count: number;
  cancelled_order_count: number;
  frequent_dishes: DishPreferenceStat[];
  recent_dishes: DishPreferenceStat[];
  frequent_restaurants: RestaurantPreferenceStat[];
  preferred_cuisines: CuisinePreferenceStat[];
  typical_spice_level: number | null;
  typical_spend_inr: { min: number; median: number; max: number } | null;
  meal_time_patterns: Partial<Record<MealPeriod, number>>;
  usual_dish: DishPreferenceStat | null;
}

export interface PreferenceLookupMetadata {
  restaurantCuisineById?: ReadonlyMap<string, Cuisine>;
  dishSpiceById?: ReadonlyMap<string, number>;
}

const RECENCY_HALF_LIFE_DAYS = 14;
const MS_PER_DAY = 86_400_000;

function recencyWeight(createdAtIso: string, nowMs: number): number {
  const createdMs = new Date(createdAtIso).getTime();
  if (!Number.isFinite(createdMs)) return 0.5;
  const daysAgo = Math.max(0, (nowMs - createdMs) / MS_PER_DAY);
  return Math.round(Math.exp((-Math.LN2 * daysAgo) / RECENCY_HALF_LIFE_DAYS) * 1000) / 1000;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 100) / 100;
}

/**
 * Lightweight, deterministic preference memory extracted strictly from actual
 * persisted order history (zero vector databases, zero embeddings, zero paid APIs).
 *
 * Rules:
 * - CANCELLED orders are strictly excluded from positive preference signals.
 * - Frequency and recency (14-day half-life) distinguish a usual meal from a one-off.
 * - Preferences are soft ranking signals only — explicit user requests, saved diet,
 *   allergens, availability, and budget ALWAYS take precedence.
 * - Returns an empty profile for cold-start users (never invents preferences).
 */
export function extractPreferenceMemory(
  orders: ReadonlyArray<OrderDto>,
  now: Date = new Date(),
  meta: PreferenceLookupMetadata = {},
): ExtractedPreferenceMemory {
  const nowMs = now.getTime();
  const eligible = orders.filter((o) => o.status !== 'CANCELLED');
  const cancelledCount = orders.length - eligible.length;

  if (eligible.length === 0) {
    return {
      eligible_order_count: 0,
      cancelled_order_count: cancelledCount,
      frequent_dishes: [],
      recent_dishes: [],
      frequent_restaurants: [],
      preferred_cuisines: [],
      typical_spice_level: null,
      typical_spend_inr: null,
      meal_time_patterns: {},
      usual_dish: null,
    };
  }

  const dishMap = new Map<string, DishPreferenceStat>();
  const restMap = new Map<string, RestaurantPreferenceStat>();
  const cuisineMap = new Map<Cuisine, CuisinePreferenceStat>();
  const mealPatterns: Partial<Record<MealPeriod, number>> = {};
  const spendTotals: number[] = [];

  let spiceWeightedSum = 0;
  let spiceWeightTotal = 0;

  // Sort most-recent first for deterministic recency ordering.
  const sortedOrders = [...eligible].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );

  for (const order of sortedOrders) {
    const w = recencyWeight(order.created_at, nowMs);
    spendTotals.push(order.total_inr);

    const period = resolveMealContext(new Date(order.created_at)).period;
    mealPatterns[period] = (mealPatterns[period] ?? 0) + 1;

    const restName = order.restaurant_name ?? order.restaurant_id;
    const cuisine = meta.restaurantCuisineById?.get(order.restaurant_id);
    const prevRest = restMap.get(order.restaurant_id);
    if (prevRest) {
      prevRest.count += 1;
      prevRest.weighted_score = Math.round((prevRest.weighted_score + w) * 1000) / 1000;
      if (new Date(order.created_at).getTime() > new Date(prevRest.last_ordered_at).getTime()) {
        prevRest.last_ordered_at = order.created_at;
      }
    } else {
      restMap.set(order.restaurant_id, {
        restaurant_id: order.restaurant_id,
        restaurant_name: restName,
        ...(cuisine ? { cuisine } : {}),
        count: 1,
        weighted_score: w,
        last_ordered_at: order.created_at,
      });
    }

    if (cuisine) {
      const prevCuisine = cuisineMap.get(cuisine);
      if (prevCuisine) {
        prevCuisine.count += 1;
        prevCuisine.weighted_score = Math.round((prevCuisine.weighted_score + w) * 1000) / 1000;
      } else {
        cuisineMap.set(cuisine, { cuisine, count: 1, weighted_score: w });
      }
    }

    for (const item of order.items) {
      const itemWeight = Math.max(1, Math.min(item.quantity, 3)) * w;
      const prevDish = dishMap.get(item.dish_id);
      if (prevDish) {
        prevDish.count += 1;
        prevDish.weighted_score = Math.round((prevDish.weighted_score + itemWeight) * 1000) / 1000;
        if (new Date(order.created_at).getTime() > new Date(prevDish.last_ordered_at).getTime()) {
          prevDish.last_ordered_at = order.created_at;
          prevDish.last_unit_price_inr = item.unit_price_inr;
        }
      } else {
        dishMap.set(item.dish_id, {
          dish_id: item.dish_id,
          name: item.dish_name_snapshot,
          restaurant_id: order.restaurant_id,
          restaurant_name: restName,
          count: 1,
          weighted_score: Math.round(itemWeight * 1000) / 1000,
          last_ordered_at: order.created_at,
          last_unit_price_inr: item.unit_price_inr,
        });
      }

      const spice = meta.dishSpiceById?.get(item.dish_id);
      if (spice !== undefined && Number.isFinite(spice)) {
        spiceWeightedSum += spice * itemWeight;
        spiceWeightTotal += itemWeight;
      }
    }
  }

  const allDishes = [...dishMap.values()];
  const frequentDishes = [...allDishes]
    .sort(
      (a, b) =>
        b.count - a.count ||
        b.weighted_score - a.weighted_score ||
        new Date(b.last_ordered_at).getTime() - new Date(a.last_ordered_at).getTime(),
    )
    .slice(0, 5);

  const recentDishes = [...allDishes]
    .sort((a, b) => new Date(b.last_ordered_at).getTime() - new Date(a.last_ordered_at).getTime())
    .slice(0, 5);

  const frequentRestaurants = [...restMap.values()]
    .sort((a, b) => b.count - a.count || b.weighted_score - a.weighted_score)
    .slice(0, 4);

  const preferredCuisines = [...cuisineMap.values()]
    .sort((a, b) => b.weighted_score - a.weighted_score || b.count - a.count)
    .slice(0, 3);

  const topFrequent = frequentDishes[0] ?? null;
  const usualDish = topFrequent && topFrequent.count >= 2 ? topFrequent : (recentDishes[0] ?? null);

  return {
    eligible_order_count: eligible.length,
    cancelled_order_count: cancelledCount,
    frequent_dishes: frequentDishes,
    recent_dishes: recentDishes,
    frequent_restaurants: frequentRestaurants,
    preferred_cuisines: preferredCuisines,
    typical_spice_level:
      spiceWeightTotal > 0 ? Math.round((spiceWeightedSum / spiceWeightTotal) * 10) / 10 : null,
    typical_spend_inr: {
      min: Math.min(...spendTotals),
      median: median(spendTotals),
      max: Math.max(...spendTotals),
    },
    meal_time_patterns: mealPatterns,
    usual_dish: usualDish,
  };
}

/**
 * Compact prompt-ready representation of inferred preferences (soft signal only).
 */
export function formatPreferenceMemorySummary(memory: ExtractedPreferenceMemory): string {
  if (memory.eligible_order_count === 0) {
    return 'none (new customer — do not invent past preferences)';
  }
  const parts: string[] = [`past_orders=${memory.eligible_order_count}`];
  if (memory.frequent_dishes.length > 0) {
    parts.push(
      `top_dishes=[${memory.frequent_dishes
        .slice(0, 3)
        .map((d) => `${d.name} x${d.count}`)
        .join(', ')}]`,
    );
  }
  if (memory.preferred_cuisines.length > 0) {
    parts.push(`cuisines=[${memory.preferred_cuisines.map((c) => c.cuisine).join(', ')}]`);
  }
  if (memory.frequent_restaurants.length > 0) {
    parts.push(
      `top_restaurants=[${memory.frequent_restaurants
        .slice(0, 2)
        .map((r) => `${r.restaurant_name} x${r.count}`)
        .join(', ')}]`,
    );
  }
  if (memory.typical_spice_level !== null) {
    parts.push(`avg_spice=${memory.typical_spice_level}/5`);
  }
  if (memory.typical_spend_inr) {
    parts.push(
      `spend=₹${memory.typical_spend_inr.min}–₹${memory.typical_spend_inr.max} (median ₹${memory.typical_spend_inr.median})`,
    );
  }
  const mealEntries = Object.entries(memory.meal_time_patterns).sort((a, b) => b[1] - a[1]);
  if (mealEntries.length > 0) {
    parts.push(`meals=${mealEntries.map(([k, v]) => `${k}:${v}`).join(',')}`);
  }
  return parts.join('; ');
}

/**
 * Detects preference-memory / personalization queries so Genie loads order history
 * and can respond using actual past-order frequency & recency.
 */
export function isPreferenceMemoryQuery(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /\b(usual|normally|usually|favourite|favorite|most ordered|often order|like last time|what i ordered|ordered yesterday|would i like|i would like|different from my usual|based on my orders|my taste|my preference)\b/.test(
    m,
  );
}
