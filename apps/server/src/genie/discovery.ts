import type { Allergen, City, Diet, DishVegType, GenieRecommendationItem } from '@twiggy/shared';
import {
  classifyDishMealCategory,
  isDishCategorySuitedForMeal,
  type MealPeriod,
} from './mealContext.js';

export type RecommendationSortMode = 'balanced' | 'highest_rated' | 'fastest' | 'cheapest';

export interface CandidateDish {
  id: string;
  name: string;
  price_inr: number;
  veg_type: DishVegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  rating: number;
  is_available: boolean;
  estimated_eta_minutes: number | null;
  restaurant_id: string;
  restaurant_name: string;
  cuisine?: string;
  city?: City;
}

export interface DiscoveryConstraints {
  maxPriceInr?: number;
  maxEtaMinutes?: number;
  minRating?: number;
  preferredMaxSpice?: number;
  preferredMinSpice?: number;
  savedDiet?: Diet | null;
  savedAllergens?: ReadonlyArray<Allergen>;
  mealPeriod?: MealPeriod;
  /** When true, explicit dish requests (e.g. "I want dosa") override soft meal-period boost. */
  explicitDishRequested?: boolean;
  sortMode?: RecommendationSortMode;
  preferRestaurantDiversity?: boolean;
}

const GENERIC_QUERY_STOPWORDS = new Set([
  'veg',
  'vegetarian',
  'nonveg',
  'non-veg',
  'vegan',
  'jain',
  'eggetarian',
  'food',
  'meal',
  'meals',
  'dish',
  'dishes',
  'item',
  'items',
  'option',
  'options',
  'something',
  'anything',
  'good',
  'best',
  'top',
  'spicy',
  'mild',
  'cheap',
  'cheapest',
  'fast',
  'fastest',
  'quick',
  'budget',
  'under',
  'below',
  'less',
  'than',
  'for',
  'me',
  'some',
  'show',
  'find',
  'suggest',
  'lunch',
  'dinner',
  'breakfast',
  'snack',
  'snacks',
  'evening',
  'late',
  'night',
]);

/**
 * Strips generic dietary/filler words that LLMs (including Gemini and Groq)
 * frequently pass as `query` (e.g. query="vegetarian"), which would otherwise
 * fail substring matching against real dish names like "Masala Dosa".
 */
export function sanitizeDishSearchQuery(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleanedTokens = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && !GENERIC_QUERY_STOPWORDS.has(tok) && !/^\d+$/.test(tok));

  if (cleanedTokens.length === 0) return undefined;
  return cleanedTokens.join(' ');
}

/**
 * Deterministically filters and ranks dishes using DISH-LEVEL ETA
 * (never restaurant-level ETA alone) and actual database prices/ratings.
 *
 * Guarantees:
 * - True superlatives (is_highest_rated, is_fastest, is_cheapest) computed across ALL exact matches.
 * - When sortMode is highest_rated/fastest/cheapest, the true #1 winner is ALWAYS kept in results
 *   even when preferRestaurantDiversity is enabled.
 * - When explicitDishRequested is true and exact matches exist, optionally appends up to 2
 *   genuinely better alternatives from `allPoolCandidates` (cheaper, faster, or higher-rated)
 *   without inventing discounts or silently substituting the requested dish.
 */
export function rankDishCandidates(
  candidates: ReadonlyArray<CandidateDish>,
  constraints: DiscoveryConstraints = {},
  maxResults = 6,
  allPoolCandidates?: ReadonlyArray<CandidateDish>,
): {
  exactMatches: GenieRecommendationItem[];
  relaxedAlternatives: GenieRecommendationItem[];
  blockingReasons: string[];
} {
  const blockedByPrice = new Set<string>();
  const blockedByEta = new Set<string>();
  const exact: CandidateDish[] = [];
  const softFallback: CandidateDish[] = [];

  for (const d of candidates) {
    if (!d.is_available) continue;

    let hardOk = true;
    if (constraints.maxPriceInr !== undefined && d.price_inr > constraints.maxPriceInr) {
      hardOk = false;
      blockedByPrice.add(d.id);
    }

    if (constraints.maxEtaMinutes !== undefined) {
      if (d.estimated_eta_minutes === null || d.estimated_eta_minutes > constraints.maxEtaMinutes) {
        hardOk = false;
        blockedByEta.add(d.id);
      }
    }

    if (constraints.minRating !== undefined && d.rating < constraints.minRating) {
      hardOk = false;
    }

    if (hardOk) {
      exact.push(d);
    } else if (
      constraints.maxPriceInr === undefined ||
      d.price_inr <= constraints.maxPriceInr * 1.15
    ) {
      softFallback.push(d);
    }
  }

  // True superlatives computed strictly across ALL eligible exact matches.
  const highestRating = exact.reduce((max, d) => Math.max(max, d.rating), -1);
  const lowestPrice = exact.reduce(
    (min, d) => Math.min(min, d.price_inr),
    Number.POSITIVE_INFINITY,
  );
  const fastestEta = exact.reduce(
    (min, d) => (d.estimated_eta_minutes !== null ? Math.min(min, d.estimated_eta_minutes) : min),
    Number.POSITIVE_INFINITY,
  );

  const mealMatchIds = new Set<string>();
  if (constraints.mealPeriod && !constraints.explicitDishRequested) {
    for (const d of exact) {
      const cat = classifyDishMealCategory(d.name);
      if (isDishCategorySuitedForMeal(cat, constraints.mealPeriod)) {
        mealMatchIds.add(d.id);
      }
    }
  }

  const balancedScore = (d: CandidateDish): number => {
    const ratingScore = d.rating * 20;
    const etaPenalty = d.estimated_eta_minutes ? Math.min(40, d.estimated_eta_minutes * 0.5) : 25;
    const priceBonus = constraints.maxPriceInr
      ? Math.max(0, ((constraints.maxPriceInr - d.price_inr) / constraints.maxPriceInr) * 15)
      : 0;
    const mealBonus = mealMatchIds.has(d.id) ? 14 : 0;
    const spiceBonus =
      (constraints.preferredMaxSpice !== undefined &&
        d.spice_level <= constraints.preferredMaxSpice) ||
      (constraints.preferredMinSpice !== undefined &&
        d.spice_level >= constraints.preferredMinSpice)
        ? 8
        : 0;
    return ratingScore + priceBonus + mealBonus + spiceBonus - etaPenalty;
  };

  const sortMode = constraints.sortMode ?? 'balanced';
  const compare = (a: CandidateDish, b: CandidateDish): number => {
    switch (sortMode) {
      case 'highest_rated':
        return (
          b.rating - a.rating ||
          (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999) ||
          a.price_inr - b.price_inr ||
          a.id.localeCompare(b.id)
        );
      case 'fastest':
        return (
          (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999) ||
          b.rating - a.rating ||
          a.price_inr - b.price_inr ||
          a.id.localeCompare(b.id)
        );
      case 'cheapest':
        return (
          a.price_inr - b.price_inr ||
          b.rating - a.rating ||
          (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999) ||
          a.id.localeCompare(b.id)
        );
      case 'balanced':
      default:
        return (
          balancedScore(b) - balancedScore(a) ||
          a.price_inr - b.price_inr ||
          a.id.localeCompare(b.id)
        );
    }
  };

  exact.sort(compare);
  softFallback.sort(compare);

  // Round-robin restaurant diversity when exploring broadly, ALWAYS pinning the true #1 winner
  // when an explicit superlative sort (highest_rated / fastest / cheapest) is requested.
  let selectedExact: CandidateDish[];
  if (constraints.preferRestaurantDiversity && exact.length > maxResults) {
    const picked: CandidateDish[] = [];
    const seenRestaurants = new Set<string>();
    const remainder: CandidateDish[] = [];

    if (sortMode !== 'balanced' && exact[0]) {
      picked.push(exact[0]);
      seenRestaurants.add(exact[0].restaurant_id);
    }

    for (const d of exact) {
      if (picked.some((p) => p.id === d.id)) continue;
      if (!seenRestaurants.has(d.restaurant_id) && picked.length < maxResults) {
        picked.push(d);
        seenRestaurants.add(d.restaurant_id);
      } else {
        remainder.push(d);
      }
    }
    for (const d of remainder) {
      if (picked.length >= maxResults) break;
      picked.push(d);
    }
    selectedExact = sortMode === 'balanced' ? picked : picked.sort(compare);
  } else {
    selectedExact = exact.slice(0, maxResults);
  }

  const toItem = (
    d: CandidateDish,
    idx: number,
    isAlt: boolean,
    customReason?: string,
  ): GenieRecommendationItem => {
    const isHighestRated = !isAlt && exact.length > 0 && d.rating === highestRating;
    const isCheapest = !isAlt && exact.length > 0 && d.price_inr === lowestPrice;
    const isFastest =
      !isAlt &&
      exact.length > 0 &&
      d.estimated_eta_minutes !== null &&
      d.estimated_eta_minutes === fastestEta;
    const mealMatch = mealMatchIds.has(d.id);

    const parts: string[] = [`₹${d.price_inr}`];
    if (d.estimated_eta_minutes !== null) parts.push(`~${d.estimated_eta_minutes}m ETA`);
    parts.push(`${d.rating.toFixed(1)}★`);
    if (isHighestRated) parts.push('Highest-rated');
    if (isFastest) parts.push('Fastest');
    if (isCheapest) parts.push('Lowest price');
    if (mealMatch && constraints.mealPeriod)
      parts.push(`Good for ${constraints.mealPeriod.replace('_', ' ')}`);
    if (d.jain_friendly) parts.push('Jain-friendly');

    return {
      rank: idx + 1,
      dish_id: d.id,
      dish_name: d.name,
      restaurant_id: d.restaurant_id,
      restaurant_name: d.restaurant_name,
      ...(d.cuisine ? { cuisine: d.cuisine } : {}),
      ...(d.city ? { city: d.city } : {}),
      price_inr: d.price_inr,
      estimated_eta_minutes: d.estimated_eta_minutes,
      rating: d.rating,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: [...d.allergens],
      reason: customReason ?? (isAlt ? `Alternative: ${parts.join(' · ')}` : parts.join(' · ')),
      is_alternative: isAlt,
      ...(isHighestRated ? { is_highest_rated: true } : {}),
      ...(isFastest ? { is_fastest: true } : {}),
      ...(isCheapest ? { is_cheapest: true } : {}),
      ...(mealMatch ? { meal_match: true } : {}),
    };
  };

  // Surface up to 2 genuinely better alternatives when an explicit dish query HAS exact matches.
  const exactBetterAlts: GenieRecommendationItem[] = [];
  if (
    constraints.explicitDishRequested &&
    selectedExact.length > 0 &&
    allPoolCandidates &&
    allPoolCandidates.length > 0
  ) {
    const primary = selectedExact[0]!;
    const selectedIds = new Set(selectedExact.map((d) => d.id));
    const betterPool = allPoolCandidates
      .filter((d) => {
        if (!d.is_available || selectedIds.has(d.id)) return false;
        if (constraints.maxPriceInr !== undefined && d.price_inr > constraints.maxPriceInr) {
          return false;
        }
        if (
          constraints.maxEtaMinutes !== undefined &&
          (d.estimated_eta_minutes === null || d.estimated_eta_minutes > constraints.maxEtaMinutes)
        ) {
          return false;
        }
        const cheaper = d.price_inr < primary.price_inr;
        const faster =
          d.estimated_eta_minutes !== null &&
          primary.estimated_eta_minutes !== null &&
          d.estimated_eta_minutes < primary.estimated_eta_minutes;
        const higherRated = d.rating > primary.rating;
        return cheaper || faster || higherRated;
      })
      .sort(compare);

    const seenAltRest = new Set<string>();
    for (const alt of betterPool) {
      if (exactBetterAlts.length >= 2) break;
      if (seenAltRest.has(alt.restaurant_id)) continue;
      seenAltRest.add(alt.restaurant_id);
      const diffs: string[] = [];
      if (alt.price_inr < primary.price_inr) {
        diffs.push(`₹${primary.price_inr - alt.price_inr} cheaper`);
      }
      if (
        alt.estimated_eta_minutes !== null &&
        primary.estimated_eta_minutes !== null &&
        alt.estimated_eta_minutes < primary.estimated_eta_minutes
      ) {
        diffs.push(`${primary.estimated_eta_minutes - alt.estimated_eta_minutes}m faster`);
      }
      if (alt.rating > primary.rating) {
        diffs.push(`higher rated (${alt.rating.toFixed(1)}★ vs ${primary.rating.toFixed(1)}★)`);
      }
      exactBetterAlts.push(
        toItem(
          alt,
          selectedExact.length + exactBetterAlts.length,
          true,
          `Alternative (${diffs.join(', ')}): ₹${alt.price_inr} · ${alt.estimated_eta_minutes ?? '?'}m · ${alt.rating.toFixed(1)}★`,
        ),
      );
    }
  }

  const blockingReasons: string[] = [];
  if (exact.length === 0) {
    if (blockedByPrice.size > 0 && constraints.maxPriceInr !== undefined) {
      blockingReasons.push(
        `${blockedByPrice.size} available dish(es) exceeded the ₹${constraints.maxPriceInr} budget.`,
      );
    }
    if (blockedByEta.size > 0 && constraints.maxEtaMinutes !== undefined) {
      blockingReasons.push(
        `${blockedByEta.size} available dish(es) exceeded the ${constraints.maxEtaMinutes}-minute dish-level delivery ETA.`,
      );
    }
  }

  return {
    exactMatches: selectedExact.map((d, i) => toItem(d, i, false)),
    relaxedAlternatives:
      exact.length === 0
        ? softFallback.slice(0, 2).map((d, i) => toItem(d, i, true))
        : exactBetterAlts,
    blockingReasons,
  };
}

export interface MealComboMatch {
  restaurant_id: string;
  restaurant_name: string;
  items: CandidateDish[];
  combined_price_inr: number;
  combined_eta_minutes: number | null;
  avg_rating: number;
}

/**
 * Finds same-restaurant multi-category meal combinations (e.g. main + dessert,
 * main + beverage, snack + beverage) whose COMBINED total price stays within
 * maxTotalBudgetInr, preserving the single-restaurant cart restriction.
 */
export function findSameRestaurantCombos(
  pool: ReadonlyArray<CandidateDish>,
  requiredCategories: ReadonlyArray<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'>,
  maxTotalBudgetInr?: number,
  maxEtaMinutes?: number,
): {
  combos: MealComboMatch[];
  partialMatches: CandidateDish[];
  reason: string | null;
} {
  const uniqueCats = [...new Set(requiredCategories)];
  if (uniqueCats.length < 2) {
    return { combos: [], partialMatches: [], reason: null };
  }

  const byRestaurant = new Map<string, CandidateDish[]>();
  for (const d of pool) {
    if (!d.is_available) continue;
    if (
      maxEtaMinutes !== undefined &&
      (d.estimated_eta_minutes === null || d.estimated_eta_minutes > maxEtaMinutes)
    ) {
      continue;
    }
    const list = byRestaurant.get(d.restaurant_id) ?? [];
    list.push(d);
    byRestaurant.set(d.restaurant_id, list);
  }

  const combos: MealComboMatch[] = [];
  const partialPool: CandidateDish[] = [];

  for (const [restId, dishes] of byRestaurant.entries()) {
    const catBuckets = uniqueCats.map((cat) =>
      dishes
        .filter((d) => classifyDishMealCategory(d.name) === cat)
        .sort((a, b) => a.price_inr - b.price_inr || b.rating - a.rating),
    );
    const hasAll = catBuckets.every((b) => b.length > 0);
    if (!hasAll) {
      for (const b of catBuckets) {
        if (b[0]) partialPool.push(b[0]);
      }
      continue;
    }

    // Evaluate cheapest viable combination (and highest-rated viable within budget) per restaurant.
    const chosen: CandidateDish[] = [];
    let total = 0;
    let maxEta: number | null = null;
    let ratingSum = 0;

    for (const bucket of catBuckets) {
      const pick = bucket[0]!;
      chosen.push(pick);
      total += pick.price_inr;
      ratingSum += pick.rating;
      if (pick.estimated_eta_minutes !== null) {
        maxEta =
          maxEta === null
            ? pick.estimated_eta_minutes
            : Math.max(maxEta, pick.estimated_eta_minutes);
      }
    }

    if (maxTotalBudgetInr === undefined || total <= maxTotalBudgetInr) {
      combos.push({
        restaurant_id: restId,
        restaurant_name: chosen[0]!.restaurant_name,
        items: chosen,
        combined_price_inr: total,
        combined_eta_minutes: maxEta,
        avg_rating: Math.round((ratingSum / chosen.length) * 100) / 100,
      });
    } else {
      for (const c of chosen) partialPool.push(c);
    }
  }

  combos.sort(
    (a, b) =>
      b.avg_rating - a.avg_rating ||
      a.combined_price_inr - b.combined_price_inr ||
      (a.combined_eta_minutes ?? 999) - (b.combined_eta_minutes ?? 999),
  );

  if (combos.length > 0) {
    return { combos: combos.slice(0, 4), partialMatches: [], reason: null };
  }

  const label = uniqueCats.join(' + ');
  const budgetNote = maxTotalBudgetInr !== undefined ? ` under ₹${maxTotalBudgetInr} combined` : '';
  return {
    combos: [],
    partialMatches: partialPool
      .filter((d) => maxTotalBudgetInr === undefined || d.price_inr <= maxTotalBudgetInr)
      .sort((a, b) => b.rating - a.rating || a.price_inr - b.price_inr)
      .slice(0, 4),
    reason: `No single open restaurant had an eligible ${label} combo${budgetNote}. Would you like a partial alternative instead?`,
  };
}
