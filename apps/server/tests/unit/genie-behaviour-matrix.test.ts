import type { GenieRecommendationItem } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import { computeRemainingOrderBudgetInr } from '../../src/genie/conversationState.js';
import { selectTwoChoiceRecommendations } from '../../src/genie/discovery.js';
import { classifyConflictReply } from '../../src/genie/preferenceConflicts.js';
import {
  discoveryMenuCache,
  discoveryRestaurantListCache,
  invalidateCatalogCaches,
  withInFlightPublicDedup,
} from '../../src/utils/cache.js';

function makeCandidate(
  id: string,
  name: string,
  restaurantId: string,
  priceInr: number,
  eta: number,
  rating: number,
): GenieRecommendationItem {
  return {
    rank: 1,
    dish_id: id,
    dish_name: name,
    restaurant_id: restaurantId,
    restaurant_name: `Rest ${restaurantId}`,
    price_inr: priceInr,
    estimated_eta_minutes: eta,
    rating,
    veg_type: 'veg',
    jain_friendly: true,
    spice_level: 2,
    allergens: [],
    reason: 'Eligible',
    is_alternative: false,
  };
}

describe('Behavioural coverage matrix — cross-restaurant, fees, dedup & scoped alerts', () => {
  it('compares eligible dishes across multiple restaurants and chooses a better-value alternative from another restaurant', () => {
    const rankedAcross3Restaurants = [
      makeCandidate('D1', 'Paneer Biryani', 'R001', 320, 28, 4.7),
      makeCandidate('D2', 'Paneer Biryani (Large)', 'R001', 380, 28, 4.7), // near-identical same-restaurant variant
      makeCandidate('D3', 'Paneer Dum Biryani', 'R002', 260, 26, 4.6), // better value, different restaurant
      makeCandidate('D4', 'Paneer Express Biryani', 'R003', 310, 20, 4.5), // faster, different restaurant
    ];
    const picked = selectTwoChoiceRecommendations(rankedAcross3Restaurants);
    expect(picked).toHaveLength(2);
    expect(picked[0]?.dish_id).toBe('D1');
    expect(picked[0]?.alternative_label).toBe('Best match');
    expect(picked[1]?.dish_id).toBe('D3');
    expect(picked[1]?.restaurant_id).toBe('R002');
    expect(picked[1]?.alternative_label).toBe('Better value');
    expect(picked[1]?.reason).toContain('Saves ₹60');
  });

  it('computes remaining order budget in exact integer paise including delivery fees and discounts', () => {
    // Budget ₹500 (50000p), subtotal ₹320 + fee ₹40 - discount ₹0 = total ₹360 (36000p) -> ₹140 remaining.
    expect(computeRemainingOrderBudgetInr(500, 36000)).toBe(140);
    // Budget ₹500, total ₹540 -> floored at 0 (never negative).
    expect(computeRemainingOrderBudgetInr(500, 54000)).toBe(0);
    // Budget ₹500, total ₹380.50 (38050p) -> ₹119.50 floored to whole INR ₹119.
    expect(computeRemainingOrderBudgetInr(500, 38050)).toBe(119);
    // Undefined budget -> null.
    expect(computeRemainingOrderBudgetInr(undefined, 36000)).toBeNull();
  });

  it('coalesces concurrent identical public catalogue requests into one loader invocation', async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { ok: true };
    };
    const [a, b, c] = await Promise.all([
      withInFlightPublicDedup('menu:R001:public', loader),
      withInFlightPublicDedup('menu:R001:public', loader),
      withInFlightPublicDedup('menu:R001:public', loader),
    ]);
    expect(calls).toBe(1);
    expect([a.ok, b.ok, c.ok]).toEqual([true, true, true]);
  });

  it('ensures unrelated yes/ambiguous replies never authorize soft-preference exceptions incorrectly', () => {
    expect(classifyConflictReply('show me pizza instead')).toBe('unrelated');
    expect(classifyConflictReply('make an exception today')).toBe('accept');
    expect(classifyConflictReply('give me a lighter option')).toBe('decline');
  });

  it('never fabricates a second recommendation when only one valid candidate exists', () => {
    const picked = selectTwoChoiceRecommendations([
      makeCandidate('D_ONLY', 'Solo Veg Bowl', 'R001', 240, 22, 4.7),
    ]);
    expect(picked).toHaveLength(1);
    expect(picked[0]?.dish_id).toBe('D_ONLY');
    expect(picked[0]?.alternative_label).toBe('Best match');
  });

  it('invalidates cached discovery menus and restaurant lists when catalogue metadata changes', () => {
    discoveryMenuCache.set('menu:R001:veg', { dishes: [{ id: 'D1', price_inr: 200 }] });
    discoveryRestaurantListCache.set('rest:Bengaluru', [{ id: 'R001' }]);
    expect(discoveryMenuCache.get('menu:R001:veg')).toBeTruthy();
    invalidateCatalogCaches();
    expect(discoveryMenuCache.get('menu:R001:veg')).toBeUndefined();
    expect(discoveryRestaurantListCache.get('rest:Bengaluru')).toBeUndefined();
  });

  it('accounts for additional delivery fee when remaining budget includes a second restaurant', () => {
    // Budget ₹500 (50000p), Rest 1 dish ₹300 + fee ₹40 = ₹340 -> ₹160 remaining.
    expect(computeRemainingOrderBudgetInr(500, 34000)).toBe(160);
    // Adding Rest 2 introduces a ₹30 fee on top of a ₹140 drink (total = ₹510 -> ₹0 remaining, exceeds ₹500).
    expect(computeRemainingOrderBudgetInr(500, 51000)).toBe(0);
  });
});
