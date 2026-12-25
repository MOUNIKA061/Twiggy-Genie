import {
  CreateMcpTokenRequestSchema,
  UpdateProfileRequestSchema,
  isProfileComplete,
  normalizeAllergen,
} from '@twiggy/shared';
import { describe, expect, it } from 'vitest';

describe('frontend auth/profile/token validation contracts', () => {
  it('computes onboarding completion strictly from city and diet', () => {
    expect(isProfileComplete({ city: null, diet: null })).toBe(false);
    expect(isProfileComplete({ city: 'Hyderabad', diet: null })).toBe(false);
    expect(isProfileComplete({ city: null, diet: 'veg' })).toBe(false);
    expect(isProfileComplete({ city: 'Hyderabad', diet: 'veg' })).toBe(true);
  });

  it('normalizes allergen aliases consistently with PostgreSQL CHECK constraints', () => {
    expect(normalizeAllergen('peanuts')).toBe('peanut');
    expect(normalizeAllergen('Tree Nuts')).toBe('tree_nut');
    expect(normalizeAllergen('eggs')).toBe('egg');
    expect(normalizeAllergen('unknown-item')).toBeNull();
  });

  it('validates onboarding updates and rejects protected fields', () => {
    const valid = UpdateProfileRequestSchema.safeParse({
      city: 'Bengaluru',
      diet: 'jain',
      allergens: ['peanuts'],
      default_budget_inr: 400,
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.allergens).toEqual(['peanut']);
    }

    const withProtected = UpdateProfileRequestSchema.safeParse({
      city: 'Bengaluru',
      diet: 'veg',
      is_eval_user: true,
    });
    expect(withProtected.success).toBe(false);
  });

  it('validates developer MCP token creation form input', () => {
    expect(CreateMcpTokenRequestSchema.safeParse({ label: 'Claude Desktop' }).success).toBe(true);
    expect(CreateMcpTokenRequestSchema.safeParse({ label: '' }).success).toBe(false);
    expect(
      CreateMcpTokenRequestSchema.safeParse({ label: 'x', expires_in_days: 999 }).success,
    ).toBe(false);
  });
});
