import type { GenieRecommendationItem } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import {
  buildLocalVoiceWelcome,
  buildConciseSpokenDiscoverySummary,
  buildSpokenApprovalPreview,
  classifyVoiceApprovalUtterance,
  formatTextForSpeech,
  isUncertainApprovalHedge,
  splitCompletedSentences,
} from '../src/lib/voiceFormat.js';

describe('Phase 7 voice formatting, approval safety & sentence chunking', () => {
  it('builds time-aware local greetings without invoking an LLM', () => {
    expect(buildLocalVoiceWelcome('Mounika Rao', { now: new Date('2026-12-28T09:00:00') })).toBe(
      'Good morning, Mounika! How can I help you today?',
    );
    expect(buildLocalVoiceWelcome('Mounika Rao', { now: new Date('2026-12-28T14:00:00') })).toBe(
      'Good afternoon, Mounika! What would you like to order?',
    );
    expect(buildLocalVoiceWelcome('Mounika Rao', { now: new Date('2026-12-28T19:00:00') })).toBe(
      'Good evening, Mounika! How can I help you?',
    );
    expect(buildLocalVoiceWelcome('Mounika Rao', { returning: true })).toBe(
      'Welcome back, Mounika! Shall we continue?',
    );
    expect(buildLocalVoiceWelcome(null)).toBe('Hi! How can I help you today?');
  });

  it('strips Markdown, tables, UUIDs, and technical tokens while keeping factual values exact', () => {
    const raw =
      'Order **7cd733bc-a56a-4597-a469-db260324a9c9** from **Dosa Hub** (dish_id D0001): ₹250, ~28m ETA, 4.8★ — **PREPARING**';
    const spoken = formatTextForSpeech(raw);
    expect(spoken).not.toContain('7cd733bc-a56a');
    expect(spoken).not.toContain('D0001');
    expect(spoken).not.toContain('**');
    expect(spoken).toContain('250 rupees');
    expect(spoken).toContain('about 28 minutes');
    expect(spoken).toContain('4.8 stars');
    expect(spoken).toContain('being prepared');
  });

  it('generates concise spoken discovery summaries from authoritative cards', () => {
    const items: GenieRecommendationItem[] = [
      {
        rank: 1,
        dish_id: 'D1',
        dish_name: 'Masala Dosa',
        restaurant_id: 'R1',
        restaurant_name: 'Tiffin Hub',
        price_inr: 220,
        estimated_eta_minutes: 25,
        rating: 4.5,
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 1,
        allergens: [],
        reason: 'Fastest',
        is_alternative: false,
        is_fastest: true,
      },
      {
        rank: 2,
        dish_id: 'D2',
        dish_name: 'Idli Meal',
        restaurant_id: 'R2',
        restaurant_name: 'South Express',
        price_inr: 250,
        estimated_eta_minutes: 35,
        rating: 4.9,
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 1,
        allergens: [],
        reason: 'Highest-rated',
        is_alternative: false,
        is_highest_rated: true,
      },
    ];
    const spoken = buildConciseSpokenDiscoverySummary(items);
    expect(spoken).toContain('Masala Dosa for 220 rupees');
    expect(spoken).toContain('Idli Meal for 250 rupees');
    expect(spoken).toContain('Which one would you like?');
  });

  it('enforces strict voice checkout confirmation (rejects ambiguous, negated, and low-confidence speech)', () => {
    expect(classifyVoiceApprovalUtterance('Yes, confirm my order.', 0.95)).toBe('confirm');
    expect(classifyVoiceApprovalUtterance('confirm the order', 0.9)).toBe('confirm');
    expect(classifyVoiceApprovalUtterance('Haan order confirm karo', 0.85)).toBe('confirm');

    expect(classifyVoiceApprovalUtterance("Don't confirm my order", 0.95)).toBe('decline');
    expect(classifyVoiceApprovalUtterance('Cancel it', 0.95)).toBe('decline');
    expect(classifyVoiceApprovalUtterance('No wait', 0.95)).toBe('decline');

    expect(classifyVoiceApprovalUtterance('Maybe', 0.95)).toBe('ambiguous');
    expect(classifyVoiceApprovalUtterance('I think so', 0.95)).toBe('ambiguous');
    expect(classifyVoiceApprovalUtterance('What is the total?', 0.95)).toBe('ambiguous');
    expect(classifyVoiceApprovalUtterance('Yes, confirm my order.', 0.4)).toBe('ambiguous');

    // P0: edits and questions during pending preview MUST route to agent ('ambiguous' + not a hedge).
    expect(classifyVoiceApprovalUtterance('No, make it two', 0.95)).toBe('ambiguous');
    expect(isUncertainApprovalHedge('No, make it two', 0.95)).toBe(false);
    expect(classifyVoiceApprovalUtterance('Add a naan', 0.95)).toBe('ambiguous');
    expect(isUncertainApprovalHedge('Add a naan', 0.95)).toBe(false);
    expect(classifyVoiceApprovalUtterance('Not so spicy', 0.95)).toBe('ambiguous');
    expect(isUncertainApprovalHedge('Not so spicy', 0.95)).toBe(false);
    expect(classifyVoiceApprovalUtterance('How much is delivery?', 0.95)).toBe('ambiguous');
    expect(isUncertainApprovalHedge('How much is delivery?', 0.95)).toBe(false);
    expect(isUncertainApprovalHedge('Maybe', 0.95)).toBe(true);
    expect(isUncertainApprovalHedge('Yes, confirm my order.', 0.4)).toBe(true);
  });

  it('reads every item, quantity, restaurant, total, and ETA aloud before asking for yes', () => {
    const spoken = buildSpokenApprovalPreview({
      confirmation_id: '7cd733bc-a56a-4597-a469-db260324a9c9',
      conversation_id: 'conv-1',
      cart_id: 'cart-1',
      cart_version: 2,
      restaurant_id: 'R001',
      restaurant_name: 'Tiffin Hub',
      items: [
        {
          dish_id: 'D0001',
          name: 'Masala Dosa',
          quantity: 1,
          unit_price_inr: 220,
          line_total_inr: 220,
        },
        {
          dish_id: 'D0002',
          name: 'Butter Naan',
          quantity: 2,
          unit_price_inr: 60,
          line_total_inr: 120,
        },
      ],
      subtotal_inr: 340,
      delivery_fee_inr: 30,
      total_inr: 370,
      estimated_delivery_minutes: 28,
      delivery_address: 'Indiranagar',
      expires_at: new Date().toISOString(),
      requires_high_value_approval: false,
      high_value_approved: false,
      high_value_threshold_inr: 2000,
      warnings: [],
      state: 'AWAITING_APPROVAL',
    });

    expect(spoken).toContain('1 Masala Dosa');
    expect(spoken).toContain('2 Butter Naan');
    expect(spoken).toContain('Tiffin Hub');
    expect(spoken).toContain('370 rupees');
    expect(spoken).toContain('28 minutes');
    expect(spoken).not.toContain('D0001');
    expect(spoken).not.toContain('7cd733bc');
  });

  it('splits streaming text cleanly into completed sentences', () => {
    const res = splitCompletedSentences('Found two options. The fastest is dosa. Still typ');
    expect(res.sentences).toEqual(['Found two options.', 'The fastest is dosa.']);
    expect(res.remainder).toBe('Still typ');
  });
});
