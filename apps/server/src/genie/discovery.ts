import type { Allergen, City, Diet, DishVegType, GenieRecommendationItem } from '@twiggy/shared';
import {
  classifyDishMealCategory,
  isDishCategorySuitedForMeal,
  type MealPeriod,
} from './mealContext.js';

export type RecommendationSortMode = 'balanced' | 'highest_rated' | 'fastest' | 'cheapest';

export interface RankingWeights {
  rating: number;
  spice: number;
  price: number;
  speed: number;
  mealTime: number;
}

/**
 * Configurable weighted ranking defaults (sum = 1.0):
 * Rating 30% | Taste/Spice 30% | Price/Value 15% | Delivery Speed 15% | Meal-time 10%.
 */
export const DEFAULT_RANKING_WEIGHTS: RankingWeights = {
  rating: 0.3,
  spice: 0.3,
  price: 0.15,
  speed: 0.15,
  mealTime: 0.1,
};

/**
 * Two-choice decision ranking weights (sum = 1.0):
 * Intent/Dish Relevance 35% | Rating 20% | Price/Value 15% | Delivery ETA 10% |
 * Personal Preferences 10% | Conversation/Past Context 5% | Time-of-day 5%.
 */
export interface TwoChoiceRankingWeights {
  intent: number;
  rating: number;
  price: number;
  speed: number;
  preferences: number;
  context: number;
  mealTime: number;
}

export const TWO_CHOICE_RANKING_WEIGHTS: TwoChoiceRankingWeights = {
  intent: 0.35,
  rating: 0.2,
  price: 0.15,
  speed: 0.1,
  preferences: 0.1,
  context: 0.05,
  mealTime: 0.05,
};

export interface TwoChoiceScoreContext {
  query?: string | undefined;
  requestedCategory?: string | null | undefined;
  minPrice: number;
  maxPrice: number;
  minEta: number;
  maxEta: number;
  preferredMinSpice?: number | undefined;
  preferredMaxSpice?: number | undefined;
  preferredCuisines?: ReadonlyArray<string> | undefined;
  avoidCuisines?: ReadonlyArray<string> | undefined;
  pastDishNames?: ReadonlySet<string> | undefined;
  mealMatch: boolean;
  weights?: Partial<TwoChoiceRankingWeights> | undefined;
}

/**
 * Computes a deterministic normalized score in [0, 100] strictly AFTER hard
 * eligibility filters pass. Missing metadata degrades neutrally rather than throwing.
 */
export function computeTwoChoiceScore(d: CandidateDish, ctx: TwoChoiceScoreContext): number {
  const w: TwoChoiceRankingWeights = { ...TWO_CHOICE_RANKING_WEIGHTS, ...ctx.weights };
  const totalW = w.intent + w.rating + w.price + w.speed + w.preferences + w.context + w.mealTime;
  const normW = totalW > 0 ? totalW : 1;

  const lowerName = d.name.toLowerCase();
  let intentNorm = 0.65;
  if (ctx.query) {
    const q = ctx.query.toLowerCase().trim();
    if (lowerName === q) intentNorm = 1;
    else if (lowerName.includes(q)) intentNorm = 0.9;
    else {
      const tokens = q.split(/\s+/).filter(Boolean);
      const hits = tokens.filter((t) => lowerName.includes(t)).length;
      intentNorm = tokens.length > 0 ? 0.3 + 0.6 * (hits / tokens.length) : 0.6;
    }
  } else if (ctx.requestedCategory) {
    intentNorm = classifyDishMealCategory(d.name) === ctx.requestedCategory ? 0.95 : 0.25;
  }

  const ratingNorm = Number.isFinite(d.rating) ? Math.max(0, Math.min(1, d.rating / 5)) : 0.5;
  const priceSpan = Math.max(1, ctx.maxPrice - ctx.minPrice);
  const priceNorm = ctx.maxPrice > ctx.minPrice ? 1 - (d.price_inr - ctx.minPrice) / priceSpan : 1;
  const etaSpan = Math.max(1, ctx.maxEta - ctx.minEta);
  const speedNorm =
    d.estimated_eta_minutes === null
      ? 0.4
      : ctx.maxEta > ctx.minEta
        ? 1 - (d.estimated_eta_minutes - ctx.minEta) / etaSpan
        : 1;

  let prefNorm = 0.5;
  if (ctx.preferredMinSpice !== undefined) {
    prefNorm = d.spice_level >= ctx.preferredMinSpice ? 0.95 : 0.25;
  } else if (ctx.preferredMaxSpice !== undefined) {
    prefNorm = d.spice_level <= ctx.preferredMaxSpice ? 0.95 : 0.3;
  }
  if (d.cuisine && ctx.preferredCuisines?.includes(d.cuisine)) {
    prefNorm = Math.min(1, prefNorm + 0.25);
  }
  if (d.cuisine && ctx.avoidCuisines?.includes(d.cuisine)) {
    prefNorm = Math.max(0, prefNorm - 0.35);
  }

  const baseName = d.name
    .replace(/\s*\([^)]*\)\s*/g, '')
    .trim()
    .toLowerCase();
  const contextNorm = ctx.pastDishNames?.has(baseName) ? 1 : 0.45;
  const mealNorm = ctx.mealMatch ? 1 : 0.35;

  const score =
    (w.intent * intentNorm +
      w.rating * ratingNorm +
      w.price * priceNorm +
      w.speed * speedNorm +
      w.preferences * prefNorm +
      w.context * contextNorm +
      w.mealTime * mealNorm) /
    normW;
  return Math.round(score * 1000) / 10;
}

function baseDishKey(name: string): string {
  return name
    .replace(/\s*\([^)]*\)\s*/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Selects up to TWO genuinely distinct recommendations:
 * Option 1: Best match.
 * Option 2: Smart alternative offering at least one meaningful advantage
 * (Better value, Faster delivery, Higher rated, Matches your preferences, or Similar alternative).
 * Never forces a second option when only 0 or 1 eligible dish exists.
 */
export function selectTwoChoiceRecommendations(
  rankedItems: ReadonlyArray<GenieRecommendationItem>,
  options: {
    preferredMaxSpice?: number | undefined;
    preferredMinSpice?: number | undefined;
  } = {},
): GenieRecommendationItem[] {
  if (rankedItems.length === 0) return [];
  const first = rankedItems[0]!;
  const best: GenieRecommendationItem = {
    ...first,
    rank: 1,
    is_best_pick: true,
    is_alternative: false,
    alternative_label: 'Best match',
  };
  if (rankedItems.length === 1) return [best];

  const firstKey = baseDishKey(first.dish_name);
  const pool = rankedItems.slice(1).filter((c) => c.dish_id !== first.dish_id);

  // Prefer a candidate that is NOT an identical dish-name variant at the same restaurant.
  const distinctPool = pool.filter(
    (c) => !(c.restaurant_id === first.restaurant_id && baseDishKey(c.dish_name) === firstKey),
  );
  const candidates = distinctPool.length > 0 ? distinctPool : pool;

  const pickWithLabel = (
    c: GenieRecommendationItem | undefined,
    label: string,
    detail: string,
  ): GenieRecommendationItem | null => {
    if (!c) return null;
    return {
      ...c,
      rank: 2,
      is_best_pick: false,
      is_alternative: true,
      alternative_label: label,
      reason: `${label}: ${detail} · ₹${c.price_inr} · ${c.rating.toFixed(1)}★${c.estimated_eta_minutes ? ` · ~${c.estimated_eta_minutes}m ETA` : ''}`,
    };
  };

  // Meaningful advantage priority: Better value, Faster delivery, Higher rated, Preference match, Similar alternative.
  const cheaper = candidates
    .filter((c) => c.price_inr < first.price_inr)
    .sort((a, b) => a.price_inr - b.price_inr)[0];
  const faster = candidates
    .filter(
      (c) =>
        c.estimated_eta_minutes !== null &&
        first.estimated_eta_minutes !== null &&
        c.estimated_eta_minutes < first.estimated_eta_minutes,
    )
    .sort((a, b) => (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999))[0];
  const higherRated = candidates
    .filter((c) => c.rating > first.rating)
    .sort((a, b) => b.rating - a.rating)[0];
  const prefMatch = candidates.find(
    (c) =>
      (options.preferredMaxSpice !== undefined &&
        c.spice_level <= options.preferredMaxSpice &&
        first.spice_level > options.preferredMaxSpice) ||
      (options.preferredMinSpice !== undefined &&
        c.spice_level >= options.preferredMinSpice &&
        first.spice_level < options.preferredMinSpice),
  );

  const chosenAlt =
    pickWithLabel(
      cheaper,
      'Better value',
      cheaper ? `Saves ₹${first.price_inr - cheaper.price_inr}` : '',
    ) ??
    pickWithLabel(
      faster,
      'Faster delivery',
      faster && first.estimated_eta_minutes !== null && faster.estimated_eta_minutes !== null
        ? `~${first.estimated_eta_minutes - faster.estimated_eta_minutes}m sooner`
        : '',
    ) ??
    pickWithLabel(
      higherRated,
      'Higher rated',
      higherRated ? `Rated ${higherRated.rating.toFixed(1)}★` : '',
    ) ??
    pickWithLabel(prefMatch, 'Matches your preferences', 'Closer to your spice preference') ??
    pickWithLabel(
      candidates[0],
      'Similar alternative',
      candidates[0]?.restaurant_id !== first.restaurant_id
        ? `From ${candidates[0]?.restaurant_name}`
        : 'Another eligible option',
    );

  return chosenAlt ? [best, chosenAlt] : [best];
}

export function resolveAdaptiveWeights(
  sortMode: RecommendationSortMode,
  hasSpicePreference: boolean,
  custom?: Partial<RankingWeights>,
): RankingWeights {
  const base: RankingWeights =
    sortMode === 'fastest'
      ? { rating: 0.2, spice: 0.1, price: 0.1, speed: 0.55, mealTime: 0.05 }
      : sortMode === 'cheapest'
        ? { rating: 0.2, spice: 0.1, price: 0.55, speed: 0.1, mealTime: 0.05 }
        : sortMode === 'highest_rated'
          ? { rating: 0.55, spice: 0.15, price: 0.1, speed: 0.15, mealTime: 0.05 }
          : hasSpicePreference
            ? { rating: 0.25, spice: 0.4, price: 0.15, speed: 0.1, mealTime: 0.1 }
            : DEFAULT_RANKING_WEIGHTS;

  const merged: RankingWeights = { ...base, ...custom };
  const total = merged.rating + merged.spice + merged.price + merged.speed + merged.mealTime;
  if (total <= 0) return DEFAULT_RANKING_WEIGHTS;
  return {
    rating: merged.rating / total,
    spice: merged.spice / total,
    price: merged.price / total,
    speed: merged.speed / total,
    mealTime: merged.mealTime / total,
  };
}

/**
 * Computes a normalized weighted score in [0, 100] strictly AFTER hard constraints pass.
 */
export function computeWeightedDishScore(
  d: CandidateDish,
  ctx: {
    weights: RankingWeights;
    minPrice: number;
    maxPrice: number;
    minEta: number;
    maxEta: number;
    mealMatch: boolean;
    preferredMinSpice?: number;
    preferredMaxSpice?: number;
  },
): number {
  const ratingNorm = Math.max(0, Math.min(1, d.rating / 5));

  let spiceNorm = 0.6;
  if (ctx.preferredMinSpice !== undefined) {
    spiceNorm =
      d.spice_level >= ctx.preferredMinSpice
        ? Math.min(1, 0.7 + (d.spice_level - ctx.preferredMinSpice) * 0.15)
        : Math.max(0, (d.spice_level / Math.max(1, ctx.preferredMinSpice)) * 0.4);
  } else if (ctx.preferredMaxSpice !== undefined) {
    spiceNorm =
      d.spice_level <= ctx.preferredMaxSpice
        ? 1
        : Math.max(0, 1 - (d.spice_level - ctx.preferredMaxSpice) * 0.35);
  }

  const priceSpan = Math.max(1, ctx.maxPrice - ctx.minPrice);
  const priceNorm = ctx.maxPrice > ctx.minPrice ? 1 - (d.price_inr - ctx.minPrice) / priceSpan : 1;

  const etaSpan = Math.max(1, ctx.maxEta - ctx.minEta);
  const speedNorm =
    d.estimated_eta_minutes === null
      ? 0.25
      : ctx.maxEta > ctx.minEta
        ? 1 - (d.estimated_eta_minutes - ctx.minEta) / etaSpan
        : 1;

  const mealNorm = ctx.mealMatch ? 1 : 0.2;

  const raw =
    ctx.weights.rating * ratingNorm +
    ctx.weights.spice * spiceNorm +
    ctx.weights.price * priceNorm +
    ctx.weights.speed * speedNorm +
    ctx.weights.mealTime * mealNorm;
  return Math.round(raw * 1000) / 10;
}

/**
 * Decision-making selector: transforms ranked eligible dishes into
 * ONE clearly identified Best Pick + up to 2 genuinely distinct alternatives
 * (Fastest, Cheapest, Higher-rated, or Different cuisine).
 */
export function selectDecisionRecommendations(
  rankedItems: ReadonlyArray<GenieRecommendationItem>,
): GenieRecommendationItem[] {
  if (rankedItems.length === 0) return [];
  const best: GenieRecommendationItem = {
    ...rankedItems[0]!,
    rank: 1,
    is_best_pick: true,
    alternative_label: 'Best match',
  };
  const chosen: GenieRecommendationItem[] = [best];
  const usedIds = new Set<string>([best.dish_id]);

  const tryAdd = (candidate: GenieRecommendationItem | undefined, label: string) => {
    if (!candidate || chosen.length >= 3 || usedIds.has(candidate.dish_id)) return;
    usedIds.add(candidate.dish_id);
    chosen.push({
      ...candidate,
      rank: chosen.length + 1,
      is_alternative: true,
      alternative_label: label,
      reason: `${label}: ${candidate.reason}`,
    });
  };

  tryAdd(
    rankedItems.find((i) => i.is_fastest && i.dish_id !== best.dish_id),
    'Fastest option',
  );
  tryAdd(
    rankedItems.find((i) => i.is_cheapest && i.dish_id !== best.dish_id),
    'Cheapest option',
  );
  tryAdd(
    rankedItems.find((i) => i.is_highest_rated && i.dish_id !== best.dish_id),
    'Highest-rated option',
  );
  tryAdd(
    rankedItems.find(
      (i) => i.cuisine && best.cuisine && i.cuisine !== best.cuisine && !usedIds.has(i.dish_id),
    ),
    'Different cuisine',
  );
  if (chosen.length < 3) {
    tryAdd(
      rankedItems.find((i) => !usedIds.has(i.dish_id)),
      'Strong alternative',
    );
  }

  return chosen;
}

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

/**
 * Multi-restaurant combined-budget combo finder (Phase 8):
 * Ranks complete same-restaurant combos FIRST, then allows cross-restaurant
 * combinations (e.g. main from R1 + dessert from R2) within combined budget,
 * keeping candidate sets strictly bounded.
 */
export function findMultiRestaurantCombos(
  pool: ReadonlyArray<CandidateDish>,
  requiredCategories: ReadonlyArray<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'>,
  maxTotalBudgetInr?: number,
  maxEtaMinutes?: number,
): {
  combos: Array<MealComboMatch & { is_multi_restaurant: boolean }>;
  partialMatches: CandidateDish[];
  reason: string | null;
} {
  const uniqueCats = [...new Set(requiredCategories)];
  if (uniqueCats.length < 2) {
    return { combos: [], partialMatches: [], reason: null };
  }

  const same = findSameRestaurantCombos(pool, uniqueCats, maxTotalBudgetInr, maxEtaMinutes);
  const sameTagged = same.combos.map((c) => ({ ...c, is_multi_restaurant: false }));
  if (sameTagged.length > 0) {
    return { combos: sameTagged, partialMatches: [], reason: null };
  }

  // Cross-restaurant bounded search (top 4 cheapest+highest-rated dishes per category)
  const buckets = uniqueCats.map((cat) =>
    pool
      .filter((d) => {
        if (!d.is_available) return false;
        if (
          maxEtaMinutes !== undefined &&
          (d.estimated_eta_minutes === null || d.estimated_eta_minutes > maxEtaMinutes)
        ) {
          return false;
        }
        return classifyDishMealCategory(d.name) === cat;
      })
      .sort((a, b) => a.price_inr - b.price_inr || b.rating - a.rating)
      .slice(0, 4),
  );

  if (buckets.some((b) => b.length === 0)) {
    return {
      combos: [],
      partialMatches: same.partialMatches,
      reason: `Could not find eligible dishes for every requested category (${uniqueCats.join(' + ')}). Would you like a partial alternative?`,
    };
  }

  const found: Array<MealComboMatch & { is_multi_restaurant: boolean }> = [];
  const combine = (idx: number, picked: CandidateDish[], total: number) => {
    if (found.length >= 4) return;
    if (maxTotalBudgetInr !== undefined && total > maxTotalBudgetInr) return;
    if (idx === buckets.length) {
      const restIds = new Set(picked.map((p) => p.restaurant_id));
      const maxEta = picked.reduce<number | null>(
        (acc, p) =>
          p.estimated_eta_minutes === null
            ? acc
            : acc === null
              ? p.estimated_eta_minutes
              : Math.max(acc, p.estimated_eta_minutes),
        null,
      );
      const avgRating =
        Math.round((picked.reduce((s, p) => s + p.rating, 0) / picked.length) * 100) / 100;
      found.push({
        restaurant_id: picked[0]!.restaurant_id,
        restaurant_name:
          restIds.size > 1
            ? [...new Set(picked.map((p) => p.restaurant_name))].join(' + ')
            : picked[0]!.restaurant_name,
        items: picked,
        combined_price_inr: total,
        combined_eta_minutes: maxEta,
        avg_rating: avgRating,
        is_multi_restaurant: restIds.size > 1,
      });
      return;
    }
    for (const candidate of buckets[idx]!) {
      combine(idx + 1, [...picked, candidate], total + candidate.price_inr);
    }
  };
  combine(0, [], 0);

  found.sort(
    (a, b) =>
      Number(a.is_multi_restaurant) - Number(b.is_multi_restaurant) ||
      b.avg_rating - a.avg_rating ||
      a.combined_price_inr - b.combined_price_inr,
  );

  if (found.length > 0) {
    return { combos: found, partialMatches: [], reason: null };
  }

  return {
    combos: [],
    partialMatches: same.partialMatches,
    reason: `No combination of ${uniqueCats.join(' + ')} fit within ₹${maxTotalBudgetInr ?? '?'} combined. Would you like a partial alternative instead?`,
  };
}
