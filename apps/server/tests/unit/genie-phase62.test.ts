import { describe, expect, it } from 'vitest';
import { classifyToolScope, isNegatedCancelRequest } from '../../src/genie/agent.js';
import {
  rankDishCandidates,
  sanitizeDishSearchQuery,
  type CandidateDish,
} from '../../src/genie/discovery.js';

const DIVERSITY_POOL: CandidateDish[] = [
  {
    id: 'D1',
    name: 'Masala Dosa',
    price_inr: 250,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 1,
    allergens: [],
    rating: 4.5,
    is_available: true,
    estimated_eta_minutes: 35,
    restaurant_id: 'R1',
    restaurant_name: 'South Cafe',
  },
  {
    id: 'D2',
    name: 'Idli Vada',
    price_inr: 220,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 1,
    allergens: [],
    rating: 4.8,
    is_available: true,
    estimated_eta_minutes: 25,
    restaurant_id: 'R2',
    restaurant_name: 'Tiffin Hub',
  },
  {
    id: 'D3',
    name: 'Paneer Biryani',
    price_inr: 290,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 2,
    allergens: ['dairy'],
    rating: 4.9,
    is_available: true,
    estimated_eta_minutes: 42,
    restaurant_id: 'R3',
    restaurant_name: 'Biryani Palace',
  },
  {
    id: 'D4',
    name: 'Samosa Chaat',
    price_inr: 120,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 2,
    allergens: ['gluten'],
    rating: 4.2,
    is_available: true,
    estimated_eta_minutes: 18,
    restaurant_id: 'R4',
    restaurant_name: 'Chaat Street',
  },
];

describe('Phase 6.2 query sanitization, winner inclusion & exact-match alternatives', () => {
  it('strips generic diet/filler words from LLM query arguments', () => {
    expect(sanitizeDishSearchQuery('vegetarian')).toBeUndefined();
    expect(sanitizeDishSearchQuery('veg food under 300')).toBeUndefined();
    expect(sanitizeDishSearchQuery('spicy lunch options')).toBeUndefined();
    expect(sanitizeDishSearchQuery('Masala Dosa')).toBe('masala dosa');
    expect(sanitizeDishSearchQuery('veg paneer biryani')).toBe('paneer biryani');
  });

  it('always retains the true winner for highest_rated, fastest, and cheapest under diversity slicing', () => {
    const hi = rankDishCandidates(
      DIVERSITY_POOL,
      { sortMode: 'highest_rated', preferRestaurantDiversity: true },
      2,
    );
    expect(hi.exactMatches[0]?.dish_id).toBe('D3');
    expect(hi.exactMatches[0]?.is_highest_rated).toBe(true);

    const fast = rankDishCandidates(
      DIVERSITY_POOL,
      { sortMode: 'fastest', preferRestaurantDiversity: true },
      2,
    );
    expect(fast.exactMatches[0]?.dish_id).toBe('D4');
    expect(fast.exactMatches[0]?.is_fastest).toBe(true);

    const cheap = rankDishCandidates(
      DIVERSITY_POOL,
      { sortMode: 'cheapest', preferRestaurantDiversity: true },
      2,
    );
    expect(cheap.exactMatches[0]?.dish_id).toBe('D4');
    expect(cheap.exactMatches[0]?.is_cheapest).toBe(true);
  });

  it('surfaces up to 2 genuinely better alternatives even when exact dish matches exist', () => {
    const exactMatches = DIVERSITY_POOL.filter((d) => d.name.toLowerCase().includes('dosa'));
    const res = rankDishCandidates(
      exactMatches,
      { explicitDishRequested: true, maxPriceInr: 300 },
      6,
      DIVERSITY_POOL,
    );

    expect(res.exactMatches.map((i) => i.dish_id)).toEqual(['D1']);
    expect(res.relaxedAlternatives.length).toBeGreaterThanOrEqual(1);
    expect(res.relaxedAlternatives.length).toBeLessThanOrEqual(2);
    expect(res.relaxedAlternatives.every((a) => a.is_alternative)).toBe(true);
    expect(res.relaxedAlternatives.some((a) => a.dish_id === 'D2' || a.dish_id === 'D4')).toBe(
      true,
    );
    expect(
      res.relaxedAlternatives.some(
        (a) => a.reason.includes('cheaper') || a.reason.includes('faster'),
      ),
    ).toBe(true);
  });
});

describe('Phase 6.2 hybrid intent routing & negated-cancel safety', () => {
  it('detects negated cancel phrases accurately', () => {
    expect(isNegatedCancelRequest("Don't cancel my order")).toBe(true);
    expect(isNegatedCancelRequest('do not cancel it')).toBe(true);
    expect(isNegatedCancelRequest('Never cancel my order')).toBe(true);
    expect(isNegatedCancelRequest('Order cancel mat karo')).toBe(true);
    expect(isNegatedCancelRequest('nahi cancel karna')).toBe(true);

    expect(isNegatedCancelRequest('Cancel my order')).toBe(false);
    expect(isNegatedCancelRequest('Please cancel my latest order')).toBe(false);
  });

  it('scopes tools conservatively to slash tokens without breaking multi-intent prompts', () => {
    expect(classifyToolScope('Show me vegetarian food under ₹300.')).toBe('discovery');
    expect(classifyToolScope('Suggest something for lunch.')).toBe('discovery');
    expect(classifyToolScope('Find the fastest eligible dish.')).toBe('discovery');
    expect(classifyToolScope('Actually, something sweet instead.')).toBe('discovery');
    expect(classifyToolScope("I'm tired. Something comforting.")).toBe('discovery');
    expect(classifyToolScope('Cancel my latest order')).toBe('order');
    expect(classifyToolScope('Reorder my previous meal')).toBe('order');
    expect(classifyToolScope('Get me Masala Dosa from R001 and prepare a preview')).toBe('full');
    expect(classifyToolScope('Make it two')).toBe('full');
  });
});
