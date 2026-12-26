import {
  McpAddToCartInputSchema,
  McpCancelOrderInputSchema,
  McpGetMenuInputSchema,
  McpPlaceOrderInputSchema,
  McpPreviewOrderInputSchema,
  McpSearchRestaurantsInputSchema,
  McpTrackOrderInputSchema,
  McpViewCartInputSchema,
} from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import { resolveEffectiveDiet } from '../../src/guardrails/dietAllergen.js';

describe('MCP tool input schemas & diet safety helpers', () => {
  it('enforces strict schemas rejecting spoofed user_id, prices, and high_value_approved flags', () => {
    expect(
      McpSearchRestaurantsInputSchema.safeParse({
        city: 'Bengaluru',
        user_id: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);

    expect(
      McpGetMenuInputSchema.safeParse({
        restaurant_id: 'R001',
        exclude_allergens: ['peanuts'],
      }).success,
    ).toBe(true);
    expect(
      McpGetMenuInputSchema.safeParse({
        restaurant_id: 'INVALID',
      }).success,
    ).toBe(false);

    expect(
      McpAddToCartInputSchema.safeParse({
        dish_id: 'D0001',
        quantity: 2,
        unit_price_inr: 1,
      }).success,
    ).toBe(false);
    expect(McpAddToCartInputSchema.safeParse({ dish_id: 'D0001', quantity: 0 }).success).toBe(
      false,
    );
    expect(McpAddToCartInputSchema.safeParse({ dish_id: 'D0001', quantity: 1.5 }).success).toBe(
      false,
    );

    expect(McpViewCartInputSchema.safeParse({}).success).toBe(true);
    expect(
      McpViewCartInputSchema.safeParse({ user_id: '11111111-1111-4111-8111-111111111111' }).success,
    ).toBe(false);

    expect(
      McpPreviewOrderInputSchema.safeParse({
        max_budget_inr: 500,
        total_inr: 1,
      }).success,
    ).toBe(false);

    expect(
      McpPlaceOrderInputSchema.safeParse({
        confirmation_id: '11111111-1111-4111-8111-111111111111',
        high_value_approved: true,
      }).success,
    ).toBe(false);
    expect(
      McpPlaceOrderInputSchema.safeParse({
        confirmation_id: 'not-a-uuid',
      }).success,
    ).toBe(false);

    expect(
      McpTrackOrderInputSchema.safeParse({
        order_id: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(true);

    expect(
      McpCancelOrderInputSchema.safeParse({
        order_id: '11111111-1111-4111-8111-111111111111',
        reason: 'Changed my mind',
      }).success,
    ).toBe(true);
  });

  it('resolveEffectiveDiet never weakens saved dietary restrictions', () => {
    expect(resolveEffectiveDiet('jain', 'nonveg')).toBe('jain');
    expect(resolveEffectiveDiet('veg', 'eggetarian')).toBe('veg');
    expect(resolveEffectiveDiet('veg', 'jain')).toBe('jain');
    expect(resolveEffectiveDiet('nonveg', 'veg')).toBe('veg');
    expect(resolveEffectiveDiet('veg', undefined)).toBe('veg');
    expect(resolveEffectiveDiet(null, 'eggetarian')).toBe('eggetarian');
  });
});
