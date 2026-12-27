import type { ConversationMessage, Cuisine, ProfileDbRow } from '@twiggy/shared';

export type ConflictTopic = 'avoid_desserts' | `avoid_cuisine:${Cuisine}`;

export interface SoftPreferenceConflict {
  topic: ConflictTopic;
  prompt: string;
}

export type ConflictReplyDecision = 'accept' | 'decline' | 'unrelated';

const DESSERT_REQUEST_RE =
  /\b(dessert|desserts|sweet|sweets|mithai|chocolate\s+cake|cake|brownie|gulab\s+jamun|rasmalai|ice\s+cream|kheer|halwa|custard|chikki|kulfi|jalebi|payasam|pudding|mousse)\b/i;

const CUISINE_KEYWORDS: Record<Cuisine, RegExp> = {
  Biryani: /\bbiryani\b/i,
  Chinese: /\b(chinese|noodles?|manchurian|schezwan|kung\s+pao|hakka)\b/i,
  Desserts: DESSERT_REQUEST_RE,
  Healthy: /\b(healthy|salad|quinoa|sprouts|millet\s+khichdi)\b/i,
  'North Indian':
    /\b(north\s+indian|butter\s+chicken|dal\s+makhani|rogan\s+josh|chole|paneer\s+butter\s+masala|kadai\s+paneer)\b/i,
  Seafood: /\b(seafood|fish|prawn|prawns|crab|shrimp)\b/i,
  'South Indian': /\b(south\s+indian|dosa|idli|vada|sambar|upma|uttapam)\b/i,
  'Street Food':
    /\b(street\s+food|chaat|pani\s+puri|bhel\s+puri|pav\s+bhaji|vada\s+pav|dabeli|samosa)\b/i,
};

/**
 * Extracts soft-preference topics already acknowledged during the current conversation.
 * Stored strictly inside conversation metadata — NEVER modifies the user's profile
 * and NEVER authorizes checkout.
 */
export function extractAcknowledgedConflictTopics(
  messages: ReadonlyArray<ConversationMessage>,
): Set<ConflictTopic> {
  const set = new Set<ConflictTopic>();
  for (const msg of messages) {
    const raw = msg.metadata?.acknowledged_preference_exceptions;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string') set.add(item as ConflictTopic);
      }
    }
  }
  return set;
}

export function extractPendingPreferenceConflict(
  messages: ReadonlyArray<ConversationMessage>,
): { topic: ConflictTopic; originalRequest: string } | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    const raw = m.metadata?.pending_preference_conflict;
    if (raw && typeof raw === 'object') {
      const obj = raw as { topic?: unknown; original_request?: unknown };
      if (typeof obj.topic === 'string' && typeof obj.original_request === 'string') {
        return {
          topic: obj.topic as ConflictTopic,
          originalRequest: obj.original_request,
        };
      }
    }
    // Only consider the most recent assistant message so stale prompts never linger.
    return null;
  }
  return null;
}

/**
 * Deterministically detects conflicts between the current food request and SAVED SOFT
 * preferences (e.g. avoid_desserts, avoid_cuisines).
 *
 * Safety invariants:
 * - Hard constraints (diet, allergens) are NEVER handled here and have NO override.
 * - A non-veg user requesting veg food is NOT a conflict.
 * - Already-acknowledged topics in the same conversation do NOT warn repeatedly.
 */
export function detectSoftPreferenceConflict(
  profile: ProfileDbRow | null,
  userMessage: string,
  acknowledgedTopics: ReadonlySet<ConflictTopic>,
): SoftPreferenceConflict | null {
  const prefs = profile?.preferences;
  if (!prefs) return null;

  // Do not fire when user is asking to view/update preferences instead of ordering food.
  if (
    /\b(preference|preferences|setting|settings|profile|change my|update my|show my)\b/i.test(
      userMessage,
    )
  ) {
    return null;
  }

  if (
    prefs.avoid_desserts &&
    !acknowledgedTopics.has('avoid_desserts') &&
    DESSERT_REQUEST_RE.test(userMessage)
  ) {
    return {
      topic: 'avoid_desserts',
      prompt:
        "You mentioned you're avoiding desserts. Make an exception today, or should I find a lighter sweet option?",
    };
  }

  const avoidCuisines = Array.isArray(prefs.avoid_cuisines) ? prefs.avoid_cuisines : [];
  for (const cuisine of avoidCuisines) {
    const topic: ConflictTopic = `avoid_cuisine:${cuisine}`;
    if (acknowledgedTopics.has(topic)) continue;
    const re = CUISINE_KEYWORDS[cuisine];
    if (re && re.test(userMessage)) {
      return {
        topic,
        prompt: `You mentioned you prefer to avoid ${cuisine} food. Make an exception today, or should I suggest something from another cuisine?`,
      };
    }
  }

  return null;
}

/**
 * Classifies a user's reply to a pending soft-preference exception warning.
 * Never interprets this reply as checkout approval.
 */
export function classifyConflictReply(message: string): ConflictReplyDecision {
  const clean = message.trim().toLowerCase();
  if (!clean) return 'unrelated';

  if (
    /^(yes|yeah|yep|sure|okay|ok|go ahead|make an exception|exception|exception today|just today|haan|ha)(,?\s+(please|today|just today|make an exception|show me|go ahead))*[.!]*$/.test(
      clean,
    ) ||
    /\b(make an exception|exception today|just today|go ahead with desserts?|show me desserts? anyway)\b/.test(
      clean,
    )
  ) {
    return 'accept';
  }

  if (
    /^(no|nope|nah|no thanks|skip|lighter|lighter option|alternative|something else|nahi|mat karo)(,?\s+(please|thanks|thank you|find a lighter|lighter option|sweet option|something else|alternative|alternatives))*[.!]*$/.test(
      clean,
    ) ||
    /\b(lighter sweet|lighter option|healthier|avoid it|stick to my preference|something else)\b/.test(
      clean,
    )
  ) {
    return 'decline';
  }

  return 'unrelated';
}
