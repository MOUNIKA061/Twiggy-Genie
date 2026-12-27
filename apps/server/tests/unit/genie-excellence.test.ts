import type { CartDto, CartItemDto, OrderDto } from '@twiggy/shared';
import { classifyApprovalUtterance } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import {
  classifyToolScope,
  isNegatedCancelRequest,
  resolveQuantityEditIntent,
} from '../../src/genie/agent.js';
import type { CandidateDish } from '../../src/genie/discovery.js';
import {
  extractPreferenceMemory,
  formatPreferenceMemorySummary,
  isPreferenceMemoryQuery,
} from '../../src/genie/preferenceMemory.js';
import {
  normalizeDishReference,
  parseDescriptiveTarget,
  parseDishSubstitutionIntent,
  parseRemoveItemIntent,
  resolveCartSourceItem,
  resolveExplicitReplacementId,
  selectDescriptiveReplacement,
} from '../../src/genie/substitution.js';

function makeCartItem(overrides: Partial<CartItemDto>): CartItemDto {
  const unit = overrides.unit_price_inr ?? 272;
  const qty = overrides.quantity ?? 1;
  return {
    id: overrides.id ?? 'ci-1',
    dish_id: overrides.dish_id ?? 'D0601',
    name: overrides.name ?? 'Kadai Paneer',
    restaurant_id: overrides.restaurant_id ?? 'R025',
    restaurant_name: overrides.restaurant_name ?? 'Dosa Co 25',
    veg_type: overrides.veg_type ?? 'veg',
    jain_friendly: overrides.jain_friendly ?? false,
    allergens: overrides.allergens ?? ['dairy'],
    unit_price_paise: unit * 100,
    unit_price_inr: unit,
    quantity: qty,
    line_total_paise: unit * qty * 100,
    line_total_inr: unit * qty,
    prep_minutes: overrides.prep_minutes ?? 15,
    is_available: overrides.is_available ?? true,
  };
}

function makeCart(items: CartItemDto[]): CartDto {
  const subtotalPaise = items.reduce((sum, i) => sum + i.line_total_paise, 0);
  return {
    cart_id: 'cart-1',
    version: 1,
    restaurant: null,
    restaurant_groups: [],
    is_multi_restaurant: true,
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    subtotal_paise: subtotalPaise,
    subtotal_inr: subtotalPaise / 100,
    delivery_fee_paise: 0,
    delivery_fee_inr: 0,
    discount_paise: 0,
    discount_inr: 0,
    total_paise: subtotalPaise,
    total_inr: subtotalPaise / 100,
    estimated_delivery_minutes: 30,
    budget_warning: null,
    updated_at: '2026-12-27T05:00:00.000Z',
  };
}

function makeCandidate(overrides: Partial<CandidateDish>): CandidateDish {
  return {
    id: overrides.id ?? 'D0602',
    name: overrides.name ?? 'Paneer Butter Masala',
    price_inr: overrides.price_inr ?? 272,
    veg_type: overrides.veg_type ?? 'veg',
    jain_friendly: overrides.jain_friendly ?? false,
    spice_level: overrides.spice_level ?? 1,
    allergens: overrides.allergens ?? ['dairy'],
    rating: overrides.rating ?? 4.7,
    is_available: overrides.is_available ?? true,
    estimated_eta_minutes: overrides.estimated_eta_minutes ?? 28,
    restaurant_id: overrides.restaurant_id ?? 'R025',
    restaurant_name: overrides.restaurant_name ?? 'Dosa Co 25',
    cuisine: overrides.cuisine ?? 'North Indian',
    city: overrides.city ?? 'Bengaluru',
  };
}

function makeOrder(overrides: Partial<OrderDto> & { id: string; created_at: string }): OrderDto {
  return {
    id: overrides.id,
    restaurant_id: overrides.restaurant_id ?? 'R025',
    restaurant_name: overrides.restaurant_name ?? 'Dosa Co 25',
    confirmation_id: overrides.confirmation_id ?? `conf-${overrides.id}`,
    status: overrides.status ?? 'DELIVERED',
    subtotal_paise: overrides.subtotal_paise ?? 27200,
    subtotal_inr: overrides.subtotal_inr ?? 272,
    delivery_fee_paise: 0,
    delivery_fee_inr: 0,
    discount_paise: 0,
    discount_inr: 0,
    total_paise: overrides.total_paise ?? 27200,
    total_inr: overrides.total_inr ?? 272,
    estimated_delivery_minutes: 28,
    delivery_address_snapshot: null,
    cancellation_reason: null,
    cancelled_at: null,
    created_at: overrides.created_at,
    updated_at: overrides.created_at,
    items: overrides.items ?? [
      {
        dish_id: 'D0602',
        dish_name_snapshot: 'Paneer Butter Masala',
        unit_price_paise: 27200,
        unit_price_inr: 272,
        quantity: 1,
        line_total_paise: 27200,
        line_total_inr: 272,
      },
    ],
  };
}

describe('Natural-language substitution & safety (M4/M5)', () => {
  it('strips articles and Hinglish fillers when resolving source cart items', () => {
    expect(normalizeDishReference('the paneer')).toBe('paneer');
    expect(normalizeDishReference('my paneer wala dish')).toBe('paneer');

    const items = [
      makeCartItem({
        dish_id: 'D0004',
        name: 'Rava Upma',
        restaurant_id: 'R001',
        unit_price_inr: 286,
      }),
      makeCartItem({
        dish_id: 'D0601',
        name: 'Kadai Paneer',
        restaurant_id: 'R025',
        unit_price_inr: 272,
      }),
    ];
    const res = resolveCartSourceItem('the paneer', items);
    expect(res).toEqual({ status: 'resolved', item: items[1] });
  });

  it('detects genuine ambiguity when multiple cart items match', () => {
    const items = [
      makeCartItem({ dish_id: 'D0601', name: 'Kadai Paneer' }),
      makeCartItem({ dish_id: 'D0602', name: 'Paneer Butter Masala' }),
    ];
    const res = resolveCartSourceItem('the paneer', items);
    expect(res.status).toBe('ambiguous');
    if (res.status === 'ambiguous') {
      expect(res.candidates).toHaveLength(2);
    }
  });

  it('parses descriptive substitution targets and ignores quantity changes', () => {
    expect(parseDishSubstitutionIntent('Swap the paneer for something less spicy.')).toEqual({
      from: 'the paneer',
      to: 'something less spicy',
    });
    expect(parseDishSubstitutionIntent('change quantity to 2')).toBeNull();
    expect(parseDescriptiveTarget('something less spicy')).toBe('less_spicy');
    expect(parseDescriptiveTarget('thoda kam spicy')).toBe('less_spicy');
    expect(parseDescriptiveTarget('something cheaper')).toBe('cheaper');
    expect(parseDescriptiveTarget('sasta')).toBe('cheaper');
    expect(parseDescriptiveTarget('another restaurant')).toBe('different_restaurant');
    expect(parseDescriptiveTarget('faster')).toBe('faster');
  });

  it('resolves ordinals for explicit recommendation replacement', () => {
    expect(
      resolveExplicitReplacementId('the second option', [
        {
          rank: 1,
          dish_id: 'D0001',
          dish_name: 'Masala Dosa',
          restaurant_id: 'R001',
          restaurant_name: 'A',
          price_inr: 150,
          estimated_eta_minutes: 20,
          rating: 4.5,
          veg_type: 'veg',
          jain_friendly: false,
          spice_level: 2,
          allergens: [],
          reason: 'Best',
          is_alternative: false,
        },
        {
          rank: 2,
          dish_id: 'D0002',
          dish_name: 'Idli Sambar',
          restaurant_id: 'R001',
          restaurant_name: 'A',
          price_inr: 120,
          estimated_eta_minutes: 18,
          rating: 4.6,
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: [],
          reason: 'Alt',
          is_alternative: true,
        },
      ]),
    ).toBe('D0002');
  });

  it('enforces strictly lower spice, diet/allergens, unrelated item preservation, and FINAL budget', () => {
    const upma = makeCartItem({
      dish_id: 'D0004',
      name: 'Rava Upma',
      restaurant_id: 'R001',
      unit_price_inr: 286,
    });
    const kadai = makeCartItem({
      dish_id: 'D0601',
      name: 'Kadai Paneer',
      restaurant_id: 'R025',
      unit_price_inr: 272,
    });
    const cart = makeCart([upma, kadai]);

    // Temp sum of upma(286) + kadai(272) + mild(272) = 830 > 600,
    // but intended FINAL cart sum upma(286) + mild(272) = 558 <= 600 -> ALLOWED!
    const picked = selectDescriptiveReplacement({
      sourceItem: kadai,
      sourceSpiceLevel: 4,
      sourceEtaMinutes: 30,
      targetKind: 'less_spicy',
      candidates: [
        makeCandidate({ id: 'D0610', name: 'Spicy Paneer', spice_level: 4, price_inr: 200 }),
        makeCandidate({
          id: 'D0611',
          name: 'Peanut Mild Curry',
          spice_level: 1,
          allergens: ['peanut'],
          price_inr: 180,
        }),
        makeCandidate({
          id: 'D0612',
          name: 'Chicken Korma Mild',
          spice_level: 1,
          veg_type: 'nonveg',
          allergens: [],
          price_inr: 190,
        }),
        makeCandidate({
          id: 'D0602',
          name: 'Paneer Butter Masala',
          spice_level: 1,
          price_inr: 272,
        }),
      ],
      cart,
      diet: 'veg',
      allergens: ['peanut'],
      activeBudgetInr: 600,
      multiRestaurantEnabled: true,
    });
    expect(picked?.candidate.id).toBe('D0602');

    // Final total 286 + 350 = 636 > 600 -> REJECTED (returns null so cart stays unchanged).
    const overBudget = selectDescriptiveReplacement({
      sourceItem: kadai,
      sourceSpiceLevel: 4,
      sourceEtaMinutes: 30,
      targetKind: 'less_spicy',
      candidates: [
        makeCandidate({
          id: 'D0699',
          name: 'Expensive Mild Curry',
          spice_level: 1,
          price_inr: 350,
        }),
      ],
      cart,
      diet: 'veg',
      allergens: ['peanut'],
      activeBudgetInr: 600,
      multiRestaurantEnabled: true,
    });
    expect(overBudget).toBeNull();
  });

  it('enforces strictly cheaper price and returns null when no cheaper dish exists', () => {
    const kadai = makeCartItem({ dish_id: 'D0601', name: 'Kadai Paneer', unit_price_inr: 272 });
    const cart = makeCart([kadai]);
    const cheaper = selectDescriptiveReplacement({
      sourceItem: kadai,
      sourceSpiceLevel: 3,
      sourceEtaMinutes: 30,
      targetKind: 'cheaper',
      candidates: [
        makeCandidate({ id: 'D0602', name: 'Same Price', price_inr: 272 }),
        makeCandidate({ id: 'D0603', name: 'Budget Dal', price_inr: 180, rating: 4.5 }),
      ],
      cart,
      diet: 'veg',
      allergens: [],
      multiRestaurantEnabled: true,
    });
    expect(cheaper?.candidate.id).toBe('D0603');
  });
});

describe('Removal, quantity, Hinglish, and approval safety (M4/G1)', () => {
  it('parses compound keep/remove, ordinal removal, and Hinglish removal', () => {
    expect(parseRemoveItemIntent('Keep the biryani but remove the starter.')).toEqual({
      keepReference: 'the biryani',
      reference: 'the starter',
    });
    expect(parseRemoveItemIntent('Remove the second item.')).toEqual({
      reference: 'the second item',
    });
    expect(parseRemoveItemIntent('Yeh hata do.')).toEqual({ reference: 'this item' });
  });

  it('parses English and Hinglish quantity edits accurately', () => {
    expect(resolveQuantityEditIntent('Reduce it to one.')).toEqual({ mode: 'set', value: 1 });
    expect(resolveQuantityEditIntent('Isko do kar do.')).toEqual({ mode: 'set', value: 2 });
    expect(resolveQuantityEditIntent('Add one more.')).toEqual({ mode: 'increment', value: 1 });
  });

  it('distinguishes negated cancel/order from dietary phrases', () => {
    expect(isNegatedCancelRequest("Actually, don't cancel my order.")).toBe(true);
    expect(isNegatedCancelRequest('Nahi, abhi order mat karo.')).toBe(true);
    expect(isNegatedCancelRequest('no peanuts in my order')).toBe(false);
  });

  it('classifies Hinglish checkout approvals strictly and rejects incidental yes', () => {
    expect(classifyApprovalUtterance('Haan, order confirm karo')).toBe('confirm');
    expect(classifyApprovalUtterance('Nahi, abhi order mat karo')).toBe('decline');
    expect(classifyApprovalUtterance('Yes I like spicy food')).toBe('ambiguous');
  });
});

describe('Preference memory extraction (G2)', () => {
  const now = new Date('2026-12-27T06:00:00.000Z');

  it('handles cold-start users without inventing history', () => {
    const mem = extractPreferenceMemory([], now);
    expect(mem.eligible_order_count).toBe(0);
    expect(mem.usual_dish).toBeNull();
    expect(formatPreferenceMemorySummary(mem)).toContain('do not invent');
  });

  it('extracts frequencies, recency, meal patterns, and strictly excludes cancelled orders', () => {
    const orders: OrderDto[] = [
      makeOrder({
        id: 'o1',
        created_at: '2026-12-26T07:30:00.000Z', // Lunch IST
        restaurant_id: 'R025',
        restaurant_name: 'Dosa Co 25',
        total_inr: 343,
        items: [
          {
            dish_id: 'D0777',
            dish_name_snapshot: 'Paneer Biryani',
            unit_price_paise: 34300,
            unit_price_inr: 343,
            quantity: 1,
            line_total_paise: 34300,
            line_total_inr: 343,
          },
        ],
      }),
      makeOrder({
        id: 'o2',
        created_at: '2026-12-24T08:00:00.000Z',
        restaurant_id: 'R025',
        restaurant_name: 'Dosa Co 25',
        total_inr: 343,
        items: [
          {
            dish_id: 'D0777',
            dish_name_snapshot: 'Paneer Biryani',
            unit_price_paise: 34300,
            unit_price_inr: 343,
            quantity: 1,
            line_total_paise: 34300,
            line_total_inr: 343,
          },
        ],
      }),
      makeOrder({
        id: 'o3',
        created_at: '2026-12-20T07:00:00.000Z',
        restaurant_id: 'R025',
        restaurant_name: 'Dosa Co 25',
        total_inr: 343,
        items: [
          {
            dish_id: 'D0777',
            dish_name_snapshot: 'Paneer Biryani',
            unit_price_paise: 34300,
            unit_price_inr: 343,
            quantity: 1,
            line_total_paise: 34300,
            line_total_inr: 343,
          },
        ],
      }),
      makeOrder({
        id: 'o4-cancelled',
        status: 'CANCELLED',
        created_at: '2026-12-27T04:00:00.000Z',
        restaurant_id: 'R099',
        restaurant_name: 'Cancelled Place',
        total_inr: 999,
        items: [
          {
            dish_id: 'D9999',
            dish_name_snapshot: 'Cancelled Dish',
            unit_price_paise: 99900,
            unit_price_inr: 999,
            quantity: 1,
            line_total_paise: 99900,
            line_total_inr: 999,
          },
        ],
      }),
    ];

    const mem = extractPreferenceMemory(orders, now, {
      restaurantCuisineById: new Map([['R025', 'Biryani']]),
      dishSpiceById: new Map([['D0777', 3]]),
    });

    expect(mem.eligible_order_count).toBe(3);
    expect(mem.cancelled_order_count).toBe(1);
    expect(mem.usual_dish?.dish_id).toBe('D0777');
    expect(mem.usual_dish?.count).toBe(3);
    expect(mem.frequent_dishes.some((d) => d.dish_id === 'D9999')).toBe(false);
    expect(mem.preferred_cuisines[0]?.cuisine).toBe('Biryani');
    expect(mem.typical_spice_level).toBe(3);
    expect(mem.meal_time_patterns.lunch).toBe(3);
    expect(formatPreferenceMemorySummary(mem)).toContain('Paneer Biryani x3');
    expect(isPreferenceMemoryQuery('What do I normally eat for lunch?')).toBe(true);
    expect(classifyToolScope('Recommend something I would like')).toBe('full');
  });
});
