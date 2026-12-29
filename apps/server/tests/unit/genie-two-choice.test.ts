import type { GenieRecommendationItem } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import {
  TWO_CHOICE_RANKING_WEIGHTS,
  computeTwoChoiceScore,
  selectTwoChoiceRecommendations,
  type CandidateDish,
} from '../../src/genie/discovery.js';
import {
  computeRemainingOrderBudgetInr,
  extractActiveConstraints,
} from '../../src/genie/conversationState.js';
import {
  isFinishOrderingIntent,
  parseRecommendationSelectionIntent,
  parseTotalOrderBudgetInr,
  suggestMealPairing,
} from '../../src/genie/intentRouter.js';

function makeRec(overrides: Partial<GenieRecommendationItem>): GenieRecommendationItem {
  return {
    rank: 1,
    dish_id: 'D1',
    dish_name: 'Hyderabadi Chicken Biryani',
    restaurant_id: 'R1',
    restaurant_name: 'Biryani House',
    cuisine: 'Biryani',
    price_inr: 299,
    estimated_eta_minutes: 30,
    rating: 4.7,
    veg_type: 'nonveg',
    jain_friendly: false,
    spice_level: 4,
    allergens: [],
    reason: 'Strong match',
    is_alternative: false,
    ...overrides,
  };
}

describe('Intelligent two-choice recommendation engine', () => {
  it('uses normalized weights summing to 1.0 and scores intent relevance highest', () => {
    const sum =
      TWO_CHOICE_RANKING_WEIGHTS.intent +
      TWO_CHOICE_RANKING_WEIGHTS.rating +
      TWO_CHOICE_RANKING_WEIGHTS.price +
      TWO_CHOICE_RANKING_WEIGHTS.speed +
      TWO_CHOICE_RANKING_WEIGHTS.preferences +
      TWO_CHOICE_RANKING_WEIGHTS.context +
      TWO_CHOICE_RANKING_WEIGHTS.mealTime;
    expect(sum).toBeCloseTo(1, 6);

    const exact: CandidateDish = {
      id: 'D1',
      name: 'Chicken Biryani',
      price_inr: 299,
      veg_type: 'nonveg',
      jain_friendly: false,
      spice_level: 3,
      allergens: [],
      rating: 4.6,
      is_available: true,
      estimated_eta_minutes: 28,
      restaurant_id: 'R1',
      restaurant_name: 'Royal Biryani',
      cuisine: 'Biryani',
    };
    const unrelated: CandidateDish = {
      ...exact,
      id: 'D2',
      name: 'Veg Hakka Noodles',
      cuisine: 'Chinese',
      rating: 4.9,
    };

    const ctx = {
      query: 'chicken biryani',
      minPrice: 200,
      maxPrice: 350,
      minEta: 20,
      maxEta: 40,
      mealMatch: true,
    };
    expect(computeTwoChoiceScore(exact, ctx)).toBeGreaterThan(
      computeTwoChoiceScore(unrelated, ctx),
    );
  });

  it('returns at most TWO choices with truthful labels and never forces a second option', () => {
    expect(selectTwoChoiceRecommendations([])).toEqual([]);
    const single = selectTwoChoiceRecommendations([makeRec({ dish_id: 'D1' })]);
    expect(single).toHaveLength(1);
    expect(single[0]?.alternative_label).toBe('Best match');

    const pair = selectTwoChoiceRecommendations([
      makeRec({ dish_id: 'D1', price_inr: 299, estimated_eta_minutes: 32, rating: 4.7 }),
      makeRec({
        dish_id: 'D2',
        dish_name: 'Chicken Dum Biryani',
        restaurant_id: 'R2',
        restaurant_name: 'Spice Express',
        price_inr: 279,
        estimated_eta_minutes: 25,
        rating: 4.6,
        spice_level: 2,
      }),
      makeRec({
        dish_id: 'D3',
        dish_name: 'Mutton Biryani',
        restaurant_id: 'R3',
        price_inr: 340,
        rating: 4.8,
      }),
    ]);

    expect(pair).toHaveLength(2);
    expect(pair[0]?.is_best_pick).toBe(true);
    expect(pair[0]?.alternative_label).toBe('Best match');
    expect(pair[1]?.is_alternative).toBe(true);
    expect(pair[1]?.alternative_label).toBe('Better value');
    expect(pair[1]?.reason).toContain('Saves ₹20');
  });

  it('prefers non-duplicate dish variants when selecting the smart alternative', () => {
    const pair = selectTwoChoiceRecommendations([
      makeRec({ dish_id: 'D1', dish_name: 'Masala Dosa (Regular)', restaurant_id: 'R1' }),
      makeRec({
        dish_id: 'D2',
        dish_name: 'Masala Dosa (Large)',
        restaurant_id: 'R1',
        price_inr: 310,
      }),
      makeRec({
        dish_id: 'D3',
        dish_name: 'Mysore Masala Dosa',
        restaurant_id: 'R2',
        price_inr: 260,
      }),
    ]);
    expect(pair.map((p) => p.dish_id)).toEqual(['D1', 'D3']);
  });
});

describe('Continuous ordering intents & smart remaining budget (integer paise)', () => {
  it('parses natural selection & finish-ordering phrases in English and Hinglish', () => {
    expect(parseRecommendationSelectionIntent('First one')).toEqual({ mode: 'rank', rank: 1 });
    expect(parseRecommendationSelectionIntent('Second one.')).toEqual({ mode: 'rank', rank: 2 });
    expect(parseRecommendationSelectionIntent('Dusra wala add karo')).toEqual({
      mode: 'rank',
      rank: 2,
    });
    expect(parseRecommendationSelectionIntent('The cheaper one')).toEqual({ mode: 'cheaper' });
    expect(parseRecommendationSelectionIntent('The faster one')).toEqual({ mode: 'faster' });
    expect(parseRecommendationSelectionIntent('The one with the better rating')).toEqual({
      mode: 'highest_rated',
    });

    expect(isFinishOrderingIntent("That's all")).toBe(true);
    expect(isFinishOrderingIntent('Bas itna hi')).toBe(true);
    expect(isFinishOrderingIntent('Proceed')).toBe(true);
    expect(isFinishOrderingIntent('Find something spicy')).toBe(false);
    expect(suggestMealPairing('Hyderabadi Chicken Biryani')).toBe('a cold drink');
    expect(suggestMealPairing('Masala Dosa')).toBe('coffee or tea');
  });

  it('distinguishes order-level total budget from item-level budget and computes remaining INR safely', () => {
    expect(parseTotalOrderBudgetInr('My total budget is ₹500')).toBe(500);
    expect(parseTotalOrderBudgetInr('Actually, increase my total budget to ₹700')).toBe(700);
    expect(parseTotalOrderBudgetInr('Find a biryani under ₹300')).toBeNull();

    const c = extractActiveConstraints([], 'My total budget is ₹500');
    expect(c.totalOrderBudgetInr).toBe(500);
    expect(c.maxBudgetInr).toBeUndefined();
    expect(computeRemainingOrderBudgetInr(500, 38000)).toBe(120);
    expect(computeRemainingOrderBudgetInr(500, 55000)).toBe(0);
    expect(computeRemainingOrderBudgetInr(undefined, 38000)).toBeNull();
  });
});
