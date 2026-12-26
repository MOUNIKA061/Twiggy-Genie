import { classifyApprovalUtterance } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import { classifyToolScope, parseDishSubstitutionIntent } from '../../src/genie/agent.js';
import {
  DEFAULT_RANKING_WEIGHTS,
  computeWeightedDishScore,
  findMultiRestaurantCombos,
  rankDishCandidates,
  resolveAdaptiveWeights,
  selectDecisionRecommendations,
  type CandidateDish,
} from '../../src/genie/discovery.js';

const MULTI_REST_POOL: CandidateDish[] = [
  {
    id: 'D1',
    name: 'Spicy Paneer Biryani',
    price_inr: 240,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 4,
    allergens: ['dairy'],
    rating: 4.8,
    is_available: true,
    estimated_eta_minutes: 32,
    restaurant_id: 'R1',
    restaurant_name: 'Spice Route',
    cuisine: 'Biryani',
  },
  {
    id: 'D2',
    name: 'Masala Dosa',
    price_inr: 150,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 2,
    allergens: [],
    rating: 4.5,
    is_available: true,
    estimated_eta_minutes: 20,
    restaurant_id: 'R2',
    restaurant_name: 'Tiffin Express',
    cuisine: 'South Indian',
  },
  {
    id: 'D3',
    name: 'Veg Thali',
    price_inr: 280,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 2,
    allergens: ['dairy'],
    rating: 4.9,
    is_available: true,
    estimated_eta_minutes: 40,
    restaurant_id: 'R3',
    restaurant_name: 'Royal Thali',
    cuisine: 'North Indian',
  },
  {
    id: 'D4',
    name: 'Gulab Jamun',
    price_inr: 110,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 0,
    allergens: ['dairy'],
    rating: 4.7,
    is_available: true,
    estimated_eta_minutes: 18,
    restaurant_id: 'R4',
    restaurant_name: 'Sweet Spot',
    cuisine: 'Desserts',
  },
];

describe('Phase 8 weighted recommendation engine & decision mode', () => {
  it('uses normalized 30/30/15/15/10 default weights and adapts priorities cleanly', () => {
    const sum =
      DEFAULT_RANKING_WEIGHTS.rating +
      DEFAULT_RANKING_WEIGHTS.spice +
      DEFAULT_RANKING_WEIGHTS.price +
      DEFAULT_RANKING_WEIGHTS.speed +
      DEFAULT_RANKING_WEIGHTS.mealTime;
    expect(sum).toBeCloseTo(1, 5);

    const fastW = resolveAdaptiveWeights('fastest', false);
    expect(fastW.speed).toBeGreaterThan(fastW.price);
    expect(fastW.speed).toBeGreaterThan(fastW.rating);

    const cheapW = resolveAdaptiveWeights('cheapest', false);
    expect(cheapW.price).toBeGreaterThan(cheapW.speed);

    const scoreSpicy = computeWeightedDishScore(MULTI_REST_POOL[0]!, {
      weights: resolveAdaptiveWeights('balanced', true),
      minPrice: 110,
      maxPrice: 280,
      minEta: 18,
      maxEta: 40,
      mealMatch: true,
      preferredMinSpice: 3,
    });
    const scoreMild = computeWeightedDishScore(MULTI_REST_POOL[1]!, {
      weights: resolveAdaptiveWeights('balanced', true),
      minPrice: 110,
      maxPrice: 280,
      minEta: 18,
      maxEta: 40,
      mealMatch: false,
      preferredMinSpice: 3,
    });
    expect(scoreSpicy).toBeGreaterThan(scoreMild);
  });

  it('selects 1 clear Best Pick + up to 2 distinct meaningful alternatives', () => {
    const ranked = rankDishCandidates(MULTI_REST_POOL, { sortMode: 'balanced' }, 6);
    const decision = selectDecisionRecommendations(ranked.exactMatches);

    expect(decision.length).toBeGreaterThanOrEqual(2);
    expect(decision.length).toBeLessThanOrEqual(3);
    expect(decision[0]?.is_best_pick).toBe(true);
    expect(decision.slice(1).every((i) => i.is_alternative)).toBe(true);
    expect(decision.slice(1).every((i) => Boolean(i.alternative_label))).toBe(true);
    expect(new Set(decision.map((i) => i.dish_id)).size).toBe(decision.length);
  });

  it('finds cross-restaurant multi-category combos within combined budget and rejects over-budget ones', () => {
    const ok = findMultiRestaurantCombos(MULTI_REST_POOL, ['main', 'dessert'], 400);
    expect(ok.combos.length).toBeGreaterThan(0);
    expect(ok.combos[0]?.is_multi_restaurant).toBe(true);
    expect(ok.combos[0]?.combined_price_inr).toBeLessThanOrEqual(400);

    const over = findMultiRestaurantCombos(MULTI_REST_POOL, ['main', 'dessert'], 250);
    expect(over.combos).toHaveLength(0);
    expect(over.reason).toContain('250');
  });

  it('shares a single safe confirmation classifier across text and voice', () => {
    expect(classifyApprovalUtterance('Yes, confirm my order')).toBe('confirm');
    expect(classifyApprovalUtterance('Haan order confirm karo')).toBe('confirm');
    expect(classifyApprovalUtterance("Don't confirm")).toBe('decline');
    expect(classifyApprovalUtterance('Cancel it')).toBe('decline');
    expect(classifyApprovalUtterance('Maybe')).toBe('ambiguous');
    expect(classifyApprovalUtterance('What is the total?')).toBe('ambiguous');
    expect(classifyApprovalUtterance('Yes, confirm my order', 0.4)).toBe('ambiguous');
  });

  it('routes quantity-based food ordering intents to full scope instead of order-tracking scope', () => {
    expect(classifyToolScope('order 10 paneer biryanis for the office')).toBe('full');
    expect(classifyToolScope('order from Spice House 7, whatever they recommend')).toBe('full');
    expect(classifyToolScope('where is my order?')).toBe('order');
    expect(classifyToolScope('show my order history')).toBe('order');
    expect(classifyToolScope('suggest spicy veg food under 300')).toBe('discovery');
  });

  it('recognizes explicit live dish substitutions without interpreting ordinary discovery as a swap', () => {
    expect(parseDishSubstitutionIntent('Swap Masala Dosa for second option')).toEqual({
      from: 'Masala Dosa',
      to: 'second option',
    });
    expect(parseDishSubstitutionIntent('replace D0001 with D0002')).toEqual({
      from: 'D0001',
      to: 'D0002',
    });
    expect(parseDishSubstitutionIntent('suggest something spicy')).toBeNull();
  });
});
