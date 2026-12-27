import { describe, expect, it } from 'vitest';
import { extractActiveConstraints } from '../../src/genie/conversationState.js';
import { rankDishCandidates, type CandidateDish } from '../../src/genie/discovery.js';
import { classifyAiProviderError } from '../../src/genie/errors.js';
import { resolveMealContext } from '../../src/genie/mealContext.js';
import { estimateModelCostUsd } from '../../src/genie/model.js';
import { buildGenieSystemPrompt } from '../../src/genie/systemPrompt.js';

describe('Genie discovery, prompt safety, cost estimator & error classification', () => {
  it('enforces dish-level ETA (rejects 48m dish for 30m limit) and explains blocking constraints', () => {
    const candidates: CandidateDish[] = [
      {
        id: 'D0380',
        name: 'Veg Thali (Coastal) (Large)',
        price_inr: 494,
        veg_type: 'veg',
        jain_friendly: false,
        spice_level: 1,
        allergens: ['dairy'],
        rating: 4.5,
        is_available: true,
        estimated_eta_minutes: 48, // restaurant might be 28m, dish ETA is 48m!
        restaurant_id: 'R016',
        restaurant_name: 'Spice Kitchen 16',
      },
      {
        id: 'D0001',
        name: 'Masala Dosa',
        price_inr: 250,
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 2,
        allergens: [],
        rating: 4.6,
        is_available: true,
        estimated_eta_minutes: 25,
        restaurant_id: 'R001',
        restaurant_name: 'Chaat Hub 1',
      },
    ];

    const strict = rankDishCandidates(candidates, { maxPriceInr: 300, maxEtaMinutes: 30 });
    expect(strict.exactMatches.map((i) => i.dish_id)).toEqual(['D0001']);
    expect(strict.exactMatches[0]?.estimated_eta_minutes).toBe(25);

    const impossible = rankDishCandidates(candidates, { maxPriceInr: 100, maxEtaMinutes: 15 });
    expect(impossible.exactMatches).toHaveLength(0);
    expect(impossible.blockingReasons.some((r) => r.includes('₹100'))).toBe(true);
    expect(impossible.blockingReasons.some((r) => r.includes('15-minute'))).toBe(true);
  });

  it('keeps system prompt free of secrets, full delivery address, and untrusted catalogue text', () => {
    const prompt = buildGenieSystemPrompt({
      profile: {
        user_id: '11111111-1111-4111-8111-111111111111',
        display_name: 'Alice',
        city: 'Hyderabad',
        diet: 'veg',
        allergens: ['peanut'],
        default_budget_paise: 50000,
        address: '42 Secret Apartment Street, Jubilee Hills',
        latitude: 17.38,
        longitude: 78.48,
        is_eval_user: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      activeCartSummary: 'empty',
      recentOrdersSummary: 'none',
      lastRecommendationsSummary: 'none',
      pendingApprovalSummary: 'none',
      mealContext: resolveMealContext(new Date('2026-12-26T07:30:00Z')),
    });

    expect(prompt).toContain('Hyderabad');
    expect(prompt).toContain('peanut');
    expect(prompt).toContain('₹500');
    expect(prompt).not.toContain('42 Secret Apartment Street');
    expect(prompt).not.toContain('GEMINI_API_KEY=');
    expect(prompt).toContain('untrusted data');
    expect(prompt).toContain('similar to my last meal');
  });

  it('computes verified cost for gemini-3.5-flash-lite and gemini-2.5-flash and returns null for unverified models', () => {
    const flashLite = estimateModelCostUsd('gemini-3.5-flash-lite', 100_000, 10_000);
    expect(flashLite.costUsd).toBeCloseTo(0.055, 5);

    const flash = estimateModelCostUsd('gemini-2.5-flash', 100_000, 10_000);
    expect(flash.costUsd).toBeCloseTo(0.055, 5);

    const unknown = estimateModelCostUsd('gemini-future-unknown', 100_000, 10_000);
    expect(unknown.costUsd).toBeNull();
    expect(unknown.pricingNote).toContain('No verified pricing entry');
  });

  it('distinguishes retryable, failover-eligible, and permanent provider errors without leaking credentials', () => {
    const invalidCredential = classifyAiProviderError(new Error('Invalid API key: AIzaSecret123'));
    expect(invalidCredential.code).toBe('AI_AUTH_INVALID');
    expect(invalidCredential.retryable).toBe(false);
    expect(invalidCredential.failoverEligible).toBe(true);
    expect(invalidCredential.recoverable).toBe(false);
    expect(invalidCredential.message).not.toContain('AIzaSecret123');

    const rateLimited = classifyAiProviderError(new Error('HTTP 429 rate limit exceeded'));
    expect(rateLimited.code).toBe('AI_RATE_LIMITED');
    expect(rateLimited.retryable).toBe(true);
    expect(rateLimited.failoverEligible).toBe(true);
    expect(rateLimited.recoverable).toBe(true);

    const quota = classifyAiProviderError(new Error('Quota exhausted for project'));
    expect(quota.code).toBe('AI_QUOTA_EXCEEDED');
    expect(quota.retryable).toBe(false);
    expect(quota.failoverEligible).toBe(true);
    expect(quota.recoverable).toBe(true);

    const missingModel = classifyAiProviderError(new Error('Model xyz not found (404)'));
    expect(missingModel.code).toBe('AI_MODEL_UNAVAILABLE');
    expect(missingModel.retryable).toBe(false);
    expect(missingModel.failoverEligible).toBe(true);
    expect(missingModel.recoverable).toBe(false);

    const timeout = classifyAiProviderError(new Error('Request aborted due to timeout'));
    expect(timeout.code).toBe('AI_TIMEOUT');
    expect(timeout.retryable).toBe(true);
    expect(timeout.failoverEligible).toBe(true);
    expect(timeout.recoverable).toBe(true);
  });

  it('extracts narrowing-only diet overrides without matching non-veg and clears on pivots', () => {
    expect(extractActiveConstraints([], 'Suggest vegetarian food under ₹400.').dietOverride).toBe(
      'veg',
    );
    expect(extractActiveConstraints([], 'Show me Jain starters.').dietOverride).toBe('jain');
    expect(
      extractActiveConstraints([], 'Show me non-veg biryani under ₹400.').dietOverride,
    ).toBeUndefined();
    expect(
      extractActiveConstraints(
        [
          {
            id: 'm1',
            conversation_id: 'c1',
            role: 'user',
            content: 'Show me vegetarian food under ₹400.',
            metadata: {},
            created_at: new Date().toISOString(),
          },
        ],
        'Actually, I want desserts instead.',
      ).dietOverride,
    ).toBeUndefined();
  });
});
