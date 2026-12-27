import { SoftPreferencesSchema, type ProfileDbRow } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import {
  classifyConflictReply,
  detectSoftPreferenceConflict,
  extractAcknowledgedConflictTopics,
} from '../../src/genie/preferenceConflicts.js';
import {
  classifyProfileConfirmReply,
  formatProfilePreferencesSummary,
  isHardConstraintEditAttempt,
  isShowPreferencesQuery,
  parsePermanentProfileUpdateIntent,
} from '../../src/genie/profileIntent.js';

const baseProfile: ProfileDbRow = {
  user_id: '11111111-1111-4111-8111-111111111111',
  display_name: 'Maya',
  city: 'Bengaluru',
  diet: 'nonveg',
  allergens: ['peanut'],
  default_budget_paise: 50000,
  address: 'Indiranagar',
  latitude: 12.97,
  longitude: 77.59,
  preferences: {
    avoid_desserts: true,
    avoid_cuisines: ['Chinese'],
    low_sugar: true,
    preferred_spice_level: 'mild',
  },
  is_eval_user: false,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

describe('Deterministic soft-preference conflict warnings', () => {
  it('warns once when saved avoid_desserts conflicts with a dessert request', () => {
    const conflict = detectSoftPreferenceConflict(baseProfile, 'I want chocolate cake', new Set());
    expect(conflict).not.toBeNull();
    expect(conflict?.topic).toBe('avoid_desserts');
    expect(conflict?.prompt).toBe(
      "You mentioned you're avoiding desserts. Make an exception today, or should I find a lighter sweet option?",
    );

    // Does NOT warn again once acknowledged in the current ordering context.
    const acked = extractAcknowledgedConflictTopics([
      {
        id: 'm1',
        conversation_id: 'c1',
        role: 'assistant',
        content: 'Showing desserts',
        metadata: { acknowledged_preference_exceptions: ['avoid_desserts'] },
        created_at: new Date().toISOString(),
      },
    ]);
    expect(detectSoftPreferenceConflict(baseProfile, 'I want chocolate cake', acked)).toBeNull();
  });

  it('does NOT treat a non-veg user asking for vegetarian food as a conflict', () => {
    expect(
      detectSoftPreferenceConflict(baseProfile, 'Show me vegetarian food under ₹300', new Set()),
    ).toBeNull();
  });

  it('classifies exception acceptance vs decline cleanly without authorizing checkout', () => {
    expect(classifyConflictReply('Yes')).toBe('accept');
    expect(classifyConflictReply('Make an exception today')).toBe('accept');
    expect(classifyConflictReply('No, lighter sweet option')).toBe('decline');
    expect(classifyConflictReply('No thanks')).toBe('decline');
    expect(classifyConflictReply('Show me dosa instead')).toBe('unrelated');
  });

  it('warns on avoided cuisines but never treats allergies as soft overrides', () => {
    const chinese = detectSoftPreferenceConflict(baseProfile, 'Find Chinese noodles', new Set());
    expect(chinese?.topic).toBe('avoid_cuisine:Chinese');
    const allergyOnlyProfile: ProfileDbRow = {
      ...baseProfile,
      preferences: { avoid_desserts: false },
    };
    expect(
      detectSoftPreferenceConflict(allergyOnlyProfile, 'Find peanut chikki', new Set()),
    ).toBeNull();
  });
});

describe('Safe natural-language profile governance', () => {
  it('refuses conversational edits to hard diet/allergen constraints', () => {
    expect(isHardConstraintEditAttempt('Remove my peanut allergy')).toBe(true);
    expect(isHardConstraintEditAttempt('Change my diet to nonveg')).toBe(true);
    expect(isHardConstraintEditAttempt('Ignore my dairy allergy')).toBe(true);
    expect(isHardConstraintEditAttempt('I want vegetarian food today')).toBe(false);
  });

  it('distinguishes explicit permanent edits from one-time/ambiguous phrasing', () => {
    expect(
      parsePermanentProfileUpdateIntent('Change my preferred spice level to mild')?.patch,
    ).toEqual({
      preferences: { preferred_spice_level: 'mild' },
    });
    expect(parsePermanentProfileUpdateIntent("I don't want oily food anymore")?.patch).toEqual({
      preferences: { less_oily_or_fried: true },
    });
    expect(parsePermanentProfileUpdateIntent('Increase my default budget to ₹500')?.patch).toEqual({
      default_budget_inr: 500,
    });
    expect(parsePermanentProfileUpdateIntent('I prefer South Indian food')?.patch).toEqual({
      preferences: { preferred_cuisines: ['South Indian'] },
    });

    // One-time / ambiguous requests must NOT trigger a permanent profile save.
    expect(parsePermanentProfileUpdateIntent('I feel like mild food today')).toBeNull();
    expect(parsePermanentProfileUpdateIntent('Maybe less oily food tonight')).toBeNull();
    expect(classifyProfileConfirmReply('Yes')).toBe('confirm');
    expect(classifyProfileConfirmReply('No, cancel')).toBe('cancel');
    expect(isShowPreferencesQuery('Show me my food preferences')).toBe(true);
    expect(formatProfilePreferencesSummary(baseProfile)).toContain('Hard safety rules');
    expect(formatProfilePreferencesSummary(baseProfile)).toContain('avoid desserts');
  });

  it('rejects out-of-scope sensitive fields in SoftPreferencesSchema', () => {
    expect(SoftPreferencesSchema.safeParse({ phone: '9999999999' }).success).toBe(false);
    expect(SoftPreferencesSchema.safeParse({ date_of_birth: '1999-01-01' }).success).toBe(false);
    expect(SoftPreferencesSchema.safeParse({ weight_kg: 65 }).success).toBe(false);
    expect(
      SoftPreferencesSchema.safeParse({
        avoid_desserts: true,
        low_sugar: true,
        language: 'hi-IN',
        voice_output: false,
      }).success,
    ).toBe(true);
  });
});
