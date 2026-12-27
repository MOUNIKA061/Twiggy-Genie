import type { GenieRecommendationItem } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import {
  buildLocalVoiceWelcome,
  buildConciseSpokenDiscoverySummary,
  classifyVoiceApprovalUtterance,
  formatTextForSpeech,
  splitCompletedSentences,
} from '../src/lib/voiceFormat.js';

describe('Phase 7 voice formatting, approval safety & sentence chunking', () => {
  it('builds the new-session welcome locally without an agent request', () => {
    expect(buildLocalVoiceWelcome('Mounika Rao')).toBe(
      'Hey Mounika! Good to have you here. What are you craving today?',
    );
    expect(buildLocalVoiceWelcome(null)).toBe(
      'Hey! Good to have you here. What are you craving today?',
    );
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
    expect(spoken).toContain('2 suitable options across 2 restaurants');
    expect(spoken).toContain('Masala Dosa for 220 rupees');
    expect(spoken).toContain('Idli Meal at 4.9 stars');
    expect(spoken).toContain('Which would you prefer?');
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
  });

  it('splits streaming text cleanly into completed sentences', () => {
    const res = splitCompletedSentences('Found two options. The fastest is dosa. Still typ');
    expect(res.sentences).toEqual(['Found two options.', 'The fastest is dosa.']);
    expect(res.remainder).toBe('Still typ');
  });
});
