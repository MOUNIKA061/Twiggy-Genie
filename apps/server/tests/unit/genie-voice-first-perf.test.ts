import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ConversationMessage, GenieRecommendationItem } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import { extractActiveConstraints } from '../../src/genie/conversationState.js';
import {
  buildLocalRecallReply,
  isCapabilityQuestion,
  isCasualSmallTalk,
  isClearCartIntent,
  isConversationRecallQuery,
  isSimpleGreeting,
} from '../../src/genie/intentRouter.js';
import {
  classifyDishMealCategory,
  inferExplicitCuisine,
  inferRequestedDishCategory,
} from '../../src/genie/mealContext.js';
import {
  BoundedTtlCache,
  invalidateUserProfileCache,
  profileCache,
} from '../../src/utils/cache.js';

function makeUserMsg(content: string, idx: number): ConversationMessage {
  return {
    id: `m-${idx}`,
    conversation_id: 'conv-1',
    role: 'user',
    content,
    metadata: {},
    created_at: new Date(Date.now() + idx * 1000).toISOString(),
  };
}

describe('BoundedTtlCache & user-scoped isolation', () => {
  it('expires entries after TTL and evicts oldest entries past maxEntries', () => {
    const cache = new BoundedTtlCache<string>(1000, 2);
    cache.set('a', '1', 0);
    cache.set('b', '2', 100);
    expect(cache.get('a', 500)).toBe('1'); // refreshes 'a'
    cache.set('c', '3', 600); // evicts 'b'
    expect(cache.get('b', 700)).toBeUndefined();
    expect(cache.get('a', 700)).toBe('1');
    expect(cache.get('a', 1600)).toBeUndefined(); // expired
  });

  it('keeps user profile caches isolated and supports explicit invalidation', () => {
    profileCache.clear();
    profileCache.set('profile:user-a', { city: 'Bengaluru', allergens: ['peanut'] }, 0);
    profileCache.set('profile:user-b', { city: 'Hyderabad', allergens: [] }, 0);
    expect(profileCache.get('profile:user-a', 100)).toEqual({
      city: 'Bengaluru',
      allergens: ['peanut'],
    });
    expect(profileCache.get('profile:user-b', 100)).toEqual({
      city: 'Hyderabad',
      allergens: [],
    });
    invalidateUserProfileCache('user-a');
    expect(profileCache.get('profile:user-a', 100)).toBeUndefined();
    expect(profileCache.get('profile:user-b', 100)).toBeDefined();
    profileCache.clear();
  });
});

describe('Deterministic intent router (zero-LLM fast paths)', () => {
  it('classifies greetings, casual talk, capability, recall, and clear-cart accurately', () => {
    expect(isSimpleGreeting('Hi Genie')).toBe(true);
    expect(isSimpleGreeting('Good morning!')).toBe(true);
    expect(isCasualSmallTalk('Thanks!')).toBe(true);
    expect(isCapabilityQuestion('What can you do?')).toBe(true);
    expect(isConversationRecallQuery('What did you just recommend?')).toBe(true);
    expect(isConversationRecallQuery('What was the second option?')).toBe(true);
    expect(isClearCartIntent('Clear the cart.')).toBe(true);
    expect(isSimpleGreeting('Find desserts')).toBe(false);
    expect(isCasualSmallTalk('Find spicy food under ₹300')).toBe(false);
  });

  it('recalls exact saved recommendations without LLM calls', () => {
    const recs: GenieRecommendationItem[] = [
      {
        rank: 1,
        dish_id: 'D0151',
        dish_name: 'Rasmalai',
        restaurant_id: 'R007',
        restaurant_name: 'Dosa Junction 7',
        price_inr: 148,
        estimated_eta_minutes: 22,
        rating: 4.8,
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 0,
        allergens: ['dairy'],
        reason: 'Best match',
        is_alternative: false,
      },
      {
        rank: 2,
        dish_id: 'D0152',
        dish_name: 'Gulab Jamun',
        restaurant_id: 'R007',
        restaurant_name: 'Dosa Junction 7',
        price_inr: 160,
        estimated_eta_minutes: 22,
        rating: 4.7,
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 0,
        allergens: ['dairy'],
        reason: 'Alt',
        is_alternative: true,
      },
    ];
    expect(buildLocalRecallReply(recs, 'Show desserts', 'What was the second option?')).toContain(
      'Gulab Jamun',
    );
    expect(buildLocalRecallReply(recs, 'Show desserts', 'What did you just recommend?')).toContain(
      'Rasmalai',
    );
  });
});

describe('Structured conversation memory & pivot reset', () => {
  it('clears spicy/budget/previous category when pivoting ("I want desserts instead")', () => {
    const history = [makeUserMsg('Find spicy food under ₹300', 1)];
    const constraints = extractActiveConstraints(history, 'I want desserts instead');
    expect(constraints.requiredCategories).toEqual(['dessert']);
    expect(constraints.spicyPreference).toBeUndefined();
    expect(constraints.maxBudgetInr).toBeUndefined();
  });

  it('treats a direct new craving as a category pivot without needing the word instead', () => {
    const history = [makeUserMsg('Find spicy biryani under ₹300', 1)];
    const constraints = extractActiveConstraints(history, 'Something sweet, please.');
    expect(constraints.requiredCategories).toEqual(['dessert']);
    expect(constraints.spicyPreference).toBeUndefined();
    expect(constraints.maxBudgetInr).toBeUndefined();
  });

  it('keeps dessert category when user updates temporary budget ("Change budget to ₹200")', () => {
    const history = [
      makeUserMsg('Find spicy food under ₹300', 1),
      makeUserMsg('I want desserts instead', 2),
    ];
    const constraints = extractActiveConstraints(history, 'Change budget to ₹200');
    expect(constraints.requiredCategories).toEqual(['dessert']);
    expect(constraints.maxBudgetInr).toBe(200);
    expect(constraints.spicyPreference).toBeUndefined();
  });

  it('starts fresh in a new conversation with zero leaked constraints', () => {
    const constraints = extractActiveConstraints([], 'Show me drinks');
    expect(constraints.requiredCategories).toEqual(['beverage']);
    expect(constraints.maxBudgetInr).toBeUndefined();
    expect(constraints.spicyPreference).toBeUndefined();
  });

  it('clears temporary discovery constraints at turn eleven when a new request pivots context', () => {
    const history = [
      'Find spicy food under 300 within 25 minutes',
      'Show vegetarian mains',
      'Make the budget 250',
      'Keep it spicy',
      'I want desserts instead',
      'Under 200 please',
      'Something mild',
      'Show drinks instead',
      'Within 15 minutes',
      'Actually, I want snacks under 180',
    ].map((content, index) => makeUserMsg(content, index + 1));

    const constraints = extractActiveConstraints(history, 'Find pizza');

    expect(constraints.requiredCategories).toEqual(['main']);
    expect(constraints.maxBudgetInr).toBeUndefined();
    expect(constraints.maxEtaMinutes).toBeUndefined();
    expect(constraints.spicyPreference).toBeUndefined();
  });
});

describe('Exact dish category relevance (all 47 dataset base dishes)', () => {
  it('recognizes a specific cuisine request without confusing exclusions or dish names', () => {
    expect(inferExplicitCuisine('Chinese food, I am allergic to soy')).toBe('Chinese');
    expect(inferExplicitCuisine('Not Chinese, please')).toBeNull();
    expect(inferExplicitCuisine('Chicken biryani for two')).toBeNull();
    expect(inferExplicitCuisine('Chinese or South Indian food')).toBeNull();
  });

  it('classifies Fruit Custard, Peanut Chikki, Rasmalai, Gulab Jamun, Chocolate Brownie as desserts', () => {
    expect(classifyDishMealCategory('Fruit Custard')).toBe('dessert');
    expect(classifyDishMealCategory('Peanut Chikki (Large)')).toBe('dessert');
    expect(classifyDishMealCategory('Rasmalai')).toBe('dessert');
    expect(classifyDishMealCategory('Gulab Jamun')).toBe('dessert');
    expect(classifyDishMealCategory('Chocolate Brownie')).toBe('dessert');
    expect(classifyDishMealCategory('Medu Vada')).toBe('breakfast');
    expect(classifyDishMealCategory('Paneer Biryani')).toBe('main');
    expect(classifyDishMealCategory('Masala Dosa')).toBe('breakfast');
  });

  it('infers single requested category accurately and never classifies biryani/dosa as dessert', () => {
    expect(inferRequestedDishCategory('desserts')).toBe('dessert');
    expect(inferRequestedDishCategory('drinks')).toBe('beverage');
    expect(inferRequestedDishCategory('breakfast')).toBe('breakfast');

    const dishes = JSON.parse(
      readFileSync(path.resolve(process.cwd(), 'data/dishes.json'), 'utf8'),
    ) as Array<{ name: string }>;
    const unknown = dishes.filter((d) => classifyDishMealCategory(d.name) === 'unknown');
    expect(unknown).toHaveLength(0);

    const dessertMatches = dishes.filter((d) => classifyDishMealCategory(d.name) === 'dessert');
    expect(dessertMatches.length).toBeGreaterThan(200);
    expect(dessertMatches.some((d) => /biryani|dosa/i.test(d.name))).toBe(false);
  });
});
