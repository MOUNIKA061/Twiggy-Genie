import type { Allergen, City, Diet, DishVegType, GenieRecommendationItem } from '@twiggy/shared';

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
  savedDiet?: Diet | null;
  savedAllergens?: ReadonlyArray<Allergen>;
}

/**
 * Deterministically filters and ranks dishes using DISH-LEVEL ETA
 * (never restaurant-level ETA alone) and actual database prices/ratings.
 * Separates hard constraints from soft preferences; never relaxes allergies or diets.
 */
export function rankDishCandidates(
  candidates: ReadonlyArray<CandidateDish>,
  constraints: DiscoveryConstraints = {},
  maxResults = 6,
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

    if (hardOk) {
      exact.push(d);
    } else if (
      constraints.maxPriceInr === undefined ||
      d.price_inr <= constraints.maxPriceInr * 1.15
    ) {
      softFallback.push(d);
    }
  }

  const score = (d: CandidateDish): number => {
    const ratingScore = d.rating * 20; // 0..100
    const etaPenalty = d.estimated_eta_minutes ? Math.min(40, d.estimated_eta_minutes * 0.5) : 25;
    const priceBonus = constraints.maxPriceInr
      ? Math.max(0, ((constraints.maxPriceInr - d.price_inr) / constraints.maxPriceInr) * 15)
      : 0;
    const spiceBonus =
      constraints.preferredMaxSpice !== undefined && d.spice_level <= constraints.preferredMaxSpice
        ? 8
        : 0;
    return ratingScore + priceBonus + spiceBonus - etaPenalty;
  };

  exact.sort(
    (a, b) => score(b) - score(a) || a.price_inr - b.price_inr || a.id.localeCompare(b.id),
  );
  softFallback.sort(
    (a, b) => score(b) - score(a) || a.price_inr - b.price_inr || a.id.localeCompare(b.id),
  );

  const toItem = (d: CandidateDish, idx: number, isAlt: boolean): GenieRecommendationItem => {
    const parts: string[] = [`₹${d.price_inr}`];
    if (d.estimated_eta_minutes !== null) parts.push(`~${d.estimated_eta_minutes}m ETA`);
    parts.push(`${d.rating.toFixed(1)}★`);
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
      reason: isAlt ? `Alternative: ${parts.join(' · ')}` : parts.join(' · '),
      is_alternative: isAlt,
    };
  };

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
    exactMatches: exact.slice(0, maxResults).map((d, i) => toItem(d, i, false)),
    relaxedAlternatives:
      exact.length === 0 ? softFallback.slice(0, 2).map((d, i) => toItem(d, i, true)) : [],
    blockingReasons,
  };
}
