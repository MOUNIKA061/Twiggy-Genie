import type { ConversationMessage } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import { classifyToolScope, resolveQuantityEditIntent } from '../../src/genie/agent.js';
import {
  extractActiveConstraints,
  formatActiveConstraintsSummary,
  isDuplicateTurnId,
} from '../../src/genie/conversationState.js';
import { findSameRestaurantCombos, type CandidateDish } from '../../src/genie/discovery.js';

describe('Phase 7 quantity semantics, discovery scope, combined meals & constraints', () => {
  it('distinguishes absolute quantity SET from INCREMENT and DECREMENT accurately', () => {
    expect(resolveQuantityEditIntent('Make it two.')).toEqual({ mode: 'set', value: 2 });
    expect(resolveQuantityEditIntent('Actually, make it one')).toEqual({ mode: 'set', value: 1 });
    expect(resolveQuantityEditIntent('No, just one')).toEqual({ mode: 'set', value: 1 });
    expect(resolveQuantityEditIntent('Change quantity to 3')).toEqual({ mode: 'set', value: 3 });
    expect(resolveQuantityEditIntent('Make D0001 quantity 2 in my cart.')).toEqual({
      mode: 'set',
      value: 2,
      explicitDishId: 'D0001',
    });
    expect(resolveQuantityEditIntent('Add two more')).toEqual({ mode: 'increment', value: 2 });
    expect(resolveQuantityEditIntent('Remove one')).toEqual({ mode: 'decrement', value: 1 });
    expect(resolveQuantityEditIntent('One less')).toEqual({ mode: 'decrement', value: 1 });
    expect(resolveQuantityEditIntent('Remove this item')).toBeNull();
  });

  it('routes explicit dish requests to discovery scope while preserving preview/checkout full scope', () => {
    expect(classifyToolScope('I want dosa.')).toBe('discovery');
    expect(classifyToolScope('Get me a biryani')).toBe('discovery');
    expect(classifyToolScope('I feel like eating noodles.')).toBe('discovery');
    expect(classifyToolScope('Kuch spicy suggest karo.')).toBe('discovery');
    expect(classifyToolScope('Get me Masala Dosa from R001 and prepare a preview')).toBe('full');
  });

  it('enforces combined budget across same-restaurant multi-category meal combos', () => {
    const pool: CandidateDish[] = [
      {
        id: 'D1',
        name: 'Paneer Biryani',
        price_inr: 240,
        veg_type: 'veg',
        jain_friendly: false,
        spice_level: 2,
        allergens: [],
        rating: 4.7,
        is_available: true,
        estimated_eta_minutes: 30,
        restaurant_id: 'R1',
        restaurant_name: 'Spice House',
      },
      {
        id: 'D2',
        name: 'Gulab Jamun',
        price_inr: 90,
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 0,
        allergens: ['dairy'],
        rating: 4.6,
        is_available: true,
        estimated_eta_minutes: 20,
        restaurant_id: 'R1',
        restaurant_name: 'Spice House',
      },
      {
        id: 'D3',
        name: 'Veg Thali',
        price_inr: 260,
        veg_type: 'veg',
        jain_friendly: false,
        spice_level: 1,
        allergens: [],
        rating: 4.8,
        is_available: true,
        estimated_eta_minutes: 35,
        restaurant_id: 'R2',
        restaurant_name: 'Royal Meals',
      },
    ];

    const ok = findSameRestaurantCombos(pool, ['main', 'dessert'], 350);
    expect(ok.combos).toHaveLength(1);
    expect(ok.combos[0]?.restaurant_id).toBe('R1');
    expect(ok.combos[0]?.combined_price_inr).toBe(330);

    // Combined budget ₹300 MUST reject 240 + 90 = 330 even though each dish is individually < ₹300!
    const over = findSameRestaurantCombos(pool, ['main', 'dessert'], 300);
    expect(over.combos).toHaveLength(0);
    expect(over.reason).toContain('₹300 combined');
    expect(over.partialMatches.length).toBeGreaterThan(0);
  });

  it('persists constraints across turns and detects duplicate turn IDs', () => {
    const history: ConversationMessage[] = [
      {
        id: 'm1',
        conversation_id: 'c1',
        role: 'user',
        content: 'Find a spicy veg main meal and dessert under ₹350 in 35 minutes',
        metadata: { turn_id: 'turn-abc-123' },
        created_at: new Date().toISOString(),
      },
    ];

    const constraints = extractActiveConstraints(history, 'Order the best one');
    expect(constraints.maxBudgetInr).toBe(350);
    expect(constraints.maxEtaMinutes).toBe(35);
    expect(constraints.requiredCategories).toContain('main');
    expect(constraints.requiredCategories).toContain('dessert');
    expect(constraints.spicyPreference).toBe('spicy');
    expect(formatActiveConstraintsSummary(constraints)).toContain('dessert');
    expect(formatActiveConstraintsSummary(constraints)).toContain('main');

    expect(isDuplicateTurnId(history, 'turn-abc-123')).toBe(true);
    expect(isDuplicateTurnId(history, 'turn-new-456')).toBe(false);
  });
});
