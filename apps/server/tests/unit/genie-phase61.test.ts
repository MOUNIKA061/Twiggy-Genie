import { afterEach, describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import { rankDishCandidates, type CandidateDish } from '../../src/genie/discovery.js';
import {
  classifyDishMealCategory,
  isDishCategorySuitedForMeal,
  resolveMealContext,
} from '../../src/genie/mealContext.js';
import {
  isFailoverEligibleErrorCode,
  isProviderInCooldown,
  markProviderCooldown,
  resetProviderCircuitBreakers,
  resolveOrderedAiProviders,
} from '../../src/genie/providers.js';
import {
  computeRemainingEtaMinutes,
  computeTargetSimulatedStatus,
  getPendingOrderTransitions,
} from '../../src/simulator/orderLifecycle.js';

afterEach(() => {
  resetProviderCircuitBreakers();
});

const SAMPLE_CANDIDATES: CandidateDish[] = [
  {
    id: 'D1',
    name: 'Masala Dosa',
    price_inr: 150,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 1,
    allergens: [],
    rating: 4.6,
    is_available: true,
    estimated_eta_minutes: 25,
    restaurant_id: 'R1',
    restaurant_name: 'Tiffin Express',
    cuisine: 'South Indian',
    city: 'Hyderabad',
  },
  {
    id: 'D2',
    name: 'Paneer Biryani Thali',
    price_inr: 280,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 2,
    allergens: ['dairy'],
    rating: 4.9,
    is_available: true,
    estimated_eta_minutes: 40,
    restaurant_id: 'R2',
    restaurant_name: 'Royal Spice House',
    cuisine: 'North Indian',
    city: 'Hyderabad',
  },
  {
    id: 'D3',
    name: 'Samosa Chaat',
    price_inr: 90,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 2,
    allergens: ['gluten'],
    rating: 4.3,
    is_available: true,
    estimated_eta_minutes: 18,
    restaurant_id: 'R3',
    restaurant_name: 'Chaat Corner',
    cuisine: 'Street Food',
    city: 'Hyderabad',
  },
  {
    id: 'D4',
    name: 'Dal Tadka Rice Bowl',
    price_inr: 210,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 1,
    allergens: [],
    rating: 4.5,
    is_available: true,
    estimated_eta_minutes: 30,
    restaurant_id: 'R2',
    restaurant_name: 'Royal Spice House',
    cuisine: 'North Indian',
    city: 'Hyderabad',
  },
  {
    id: 'D5',
    name: 'Veg Pulao Combo',
    price_inr: 230,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 1,
    allergens: [],
    rating: 4.4,
    is_available: true,
    estimated_eta_minutes: 28,
    restaurant_id: 'R2',
    restaurant_name: 'Royal Spice House',
    cuisine: 'North Indian',
    city: 'Hyderabad',
  },
];

describe('Phase 6.1 meal context (Asia/Kolkata injectable clock)', () => {
  it('maps IST hours accurately to breakfast, lunch, evening_snacks, dinner, and late_night', () => {
    // UTC + 05:30 = IST
    expect(resolveMealContext(new Date('2026-12-26T02:30:00Z')).period).toBe('breakfast'); // 08:00 IST
    expect(resolveMealContext(new Date('2026-12-26T07:30:00Z')).period).toBe('lunch'); // 13:00 IST
    expect(resolveMealContext(new Date('2026-12-26T11:30:00Z')).period).toBe('evening_snacks'); // 17:00 IST
    expect(resolveMealContext(new Date('2026-12-26T14:30:00Z')).period).toBe('dinner'); // 20:00 IST
    expect(resolveMealContext(new Date('2026-12-26T20:30:00Z')).period).toBe('late_night'); // 02:00 IST
  });

  it('classifies dishes deterministically with unknown fallback', () => {
    expect(classifyDishMealCategory('Masala Dosa')).toBe('breakfast');
    expect(classifyDishMealCategory('Paneer Biryani')).toBe('main');
    expect(classifyDishMealCategory('Samosa Chaat')).toBe('snack');
    expect(classifyDishMealCategory('Gulab Jamun')).toBe('dessert');
    expect(classifyDishMealCategory('Mango Lassi')).toBe('beverage');
    expect(classifyDishMealCategory('Chef Mystery Special')).toBe('unknown');

    expect(isDishCategorySuitedForMeal('breakfast', 'breakfast')).toBe(true);
    expect(isDishCategorySuitedForMeal('main', 'lunch')).toBe(true);
    expect(isDishCategorySuitedForMeal('snack', 'evening_snacks')).toBe(true);
    expect(isDishCategorySuitedForMeal('main', 'dinner')).toBe(true);
    expect(isDishCategorySuitedForMeal('unknown', 'lunch')).toBe(false);
  });
});

describe('Phase 6.1 deterministic discovery ranking, superlatives & diversity', () => {
  it('labels true highest-rated (4.9 over 4.6), fastest, and cheapest accurately', () => {
    const res = rankDishCandidates(SAMPLE_CANDIDATES, { sortMode: 'highest_rated' }, 5);
    expect(res.exactMatches[0]?.dish_id).toBe('D2');
    expect(res.exactMatches[0]?.is_highest_rated).toBe(true);
    expect(res.exactMatches.find((d) => d.dish_id === 'D1')?.is_highest_rated).toBeUndefined();
    expect(res.exactMatches.find((d) => d.dish_id === 'D3')?.is_fastest).toBe(true);
    expect(res.exactMatches.find((d) => d.dish_id === 'D3')?.is_cheapest).toBe(true);

    const cheapest = rankDishCandidates(SAMPLE_CANDIDATES, { sortMode: 'cheapest' }, 3);
    expect(cheapest.exactMatches[0]?.dish_id).toBe('D3');

    const fastest = rankDishCandidates(SAMPLE_CANDIDATES, { sortMode: 'fastest' }, 3);
    expect(fastest.exactMatches[0]?.dish_id).toBe('D3');
  });

  it('applies soft meal-period boost for generic requests and disables it when explicitDishRequested=true', () => {
    const breakfast = rankDishCandidates(
      SAMPLE_CANDIDATES,
      { mealPeriod: 'breakfast', explicitDishRequested: false },
      5,
    );
    expect(breakfast.exactMatches.find((d) => d.dish_id === 'D1')?.meal_match).toBe(true);
    expect(breakfast.exactMatches.find((d) => d.dish_id === 'D2')?.meal_match).toBeUndefined();

    const snack = rankDishCandidates(
      SAMPLE_CANDIDATES,
      { mealPeriod: 'evening_snacks', explicitDishRequested: false },
      5,
    );
    expect(snack.exactMatches.find((d) => d.dish_id === 'D3')?.meal_match).toBe(true);

    const explicitLunch = rankDishCandidates(
      SAMPLE_CANDIDATES,
      { mealPeriod: 'lunch', explicitDishRequested: true },
      5,
    );
    expect(explicitLunch.exactMatches.every((d) => d.meal_match === undefined)).toBe(true);
  });

  it('spreads recommendations across multiple restaurants when preferRestaurantDiversity=true', () => {
    const res = rankDishCandidates(
      SAMPLE_CANDIDATES,
      { sortMode: 'balanced', preferRestaurantDiversity: true },
      3,
    );
    const uniqueRestaurants = new Set(res.exactMatches.map((d) => d.restaurant_id));
    expect(uniqueRestaurants.size).toBe(3);
  });
});

describe('Phase 6.1 order lifecycle timing (demo vs normal & remaining ETA)', () => {
  const created = '2026-12-26T10:00:00.000Z';

  it('preserves demo 0/30/90/180/300s baseline and computes remaining ETA', () => {
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:00:10Z'))).toBe('PLACED');
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:00:35Z'))).toBe(
      'ACCEPTED',
    );
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:01:40Z'))).toBe(
      'PREPARING',
    );
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:03:10Z'))).toBe(
      'OUT_FOR_DELIVERY',
    );
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:05:10Z'))).toBe(
      'DELIVERED',
    );

    const remMid = computeRemainingEtaMinutes(
      'PREPARING',
      created,
      30,
      new Date('2026-12-26T10:02:30Z'),
    );
    expect(remMid).toBeGreaterThan(0);
    expect(remMid).toBeLessThan(30);
    expect(
      computeRemainingEtaMinutes('DELIVERED', created, 30, new Date('2026-12-26T10:06:00Z')),
    ).toBe(0);
    expect(
      computeRemainingEtaMinutes('CANCELLED', created, 30, new Date('2026-12-26T10:00:10Z')),
    ).toBe(0);
  });

  it('scales proportionally in normal mode with optional timeMultiplier and never regresses or mutates terminal orders', () => {
    const opts = { mode: 'normal' as const, estimatedDeliveryMinutes: 30, timeMultiplier: 1 };
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:01:00Z'), opts)).toBe(
      'PLACED',
    );
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:03:00Z'), opts)).toBe(
      'ACCEPTED',
    );
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:10:00Z'), opts)).toBe(
      'PREPARING',
    );
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:20:00Z'), opts)).toBe(
      'OUT_FOR_DELIVERY',
    );
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:31:00Z'), opts)).toBe(
      'DELIVERED',
    );

    // Accelerated multiplier (10x => 30 min completes in 3 min)
    const fastOpts = { mode: 'normal' as const, estimatedDeliveryMinutes: 30, timeMultiplier: 10 };
    expect(computeTargetSimulatedStatus(created, new Date('2026-12-26T10:03:05Z'), fastOpts)).toBe(
      'DELIVERED',
    );

    // Terminal states stay frozen; never moves backwards
    expect(
      getPendingOrderTransitions('CANCELLED', created, new Date('2026-12-26T12:00:00Z'), opts),
    ).toEqual([]);
    expect(
      getPendingOrderTransitions('DELIVERED', created, new Date('2026-12-26T10:00:05Z'), opts),
    ).toEqual([]);
    expect(
      getPendingOrderTransitions('PREPARING', created, new Date('2026-12-26T10:00:05Z'), opts),
    ).toEqual([]);
  });
});

describe('Phase 6.1 AI provider failover & circuit breaker', () => {
  it('orders primary before fallback and skips cooled-down provider', () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      GEMINI_API_KEY: 'AIzaSyTestFakeKey1234567890',
      GEMINI_MODEL: 'gemini-3.5-flash-lite',
      GROQ_API_KEY: 'gsk_test_fake_key_1234567890',
      GROQ_MODEL: 'llama-3.3-70b-versatile',
      AI_PRIMARY_PROVIDER: 'gemini',
      AI_FALLBACK_PROVIDER: 'groq',
    });

    const initial = resolveOrderedAiProviders(env, 1000);
    expect(initial.map((p) => p.provider)).toEqual(['gemini', 'groq']);

    markProviderCooldown('gemini', 60_000, 1000);
    expect(isProviderInCooldown('gemini', 30_000)).toBe(true);
    expect(isProviderInCooldown('gemini', 62_000)).toBe(false);

    const duringCooldown = resolveOrderedAiProviders(env, 20_000);
    expect(duringCooldown.map((p) => p.provider)).toEqual(['groq']);

    // If all are in cooldown, still returns ordered providers to avoid deadlocking
    markProviderCooldown('groq', 60_000, 1000);
    expect(resolveOrderedAiProviders(env, 20_000).map((p) => p.provider)).toEqual([
      'gemini',
      'groq',
    ]);
  });

  it('fails over only for provider failures, never business guardrails or confirmations', () => {
    expect(isFailoverEligibleErrorCode('AI_RATE_LIMITED')).toBe(true);
    expect(isFailoverEligibleErrorCode('AI_QUOTA_EXCEEDED')).toBe(true);
    expect(isFailoverEligibleErrorCode('AI_TIMEOUT')).toBe(true);
    expect(isFailoverEligibleErrorCode('AI_PROVIDER_ERROR')).toBe(true);
    expect(isFailoverEligibleErrorCode('AI_MODEL_UNAVAILABLE')).toBe(true);

    expect(isFailoverEligibleErrorCode('DIET_CONFLICT')).toBe(false);
    expect(isFailoverEligibleErrorCode('ALLERGEN_CONFLICT')).toBe(false);
    expect(isFailoverEligibleErrorCode('AUTH_REQUIRED')).toBe(false);
    expect(isFailoverEligibleErrorCode('AI_AUTH_INVALID')).toBe(true);
    expect(isFailoverEligibleErrorCode('CONFIRMATION_INVALID')).toBe(false);
    expect(isFailoverEligibleErrorCode('BUDGET_EXCEEDED')).toBe(false);
  });
});
