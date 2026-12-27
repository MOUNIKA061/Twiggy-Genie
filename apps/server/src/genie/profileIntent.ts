import {
  paiseToRupees,
  type ConversationMessage,
  type Cuisine,
  type ProfileDbRow,
  type UpdateProfileRequest,
} from '@twiggy/shared';

export interface PendingProfileUpdate {
  patch: UpdateProfileRequest;
  summary: string;
}

export function isShowPreferencesQuery(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /\b(show|view|list|what are|tell me|check)\b[\s\w]{0,20}\b(food preferences|preferences|my profile|dietary requirements|my allergens|my diet)\b/.test(
    m,
  );
}

/**
 * Hard constraints (diet, allergens) can NEVER be modified through Genie chat.
 * Returns a clear safety refusal when a user asks Genie to edit or remove them.
 */
export function isHardConstraintEditAttempt(message: string): boolean {
  const m = message.trim().toLowerCase();
  return (
    /\b(change|update|remove|delete|drop|clear|set|make|switch|ignore|override)\b[\s\w]{0,30}\b(my\s+)?(diet|vegetarian|non[- ]?veg|jain|eggetarian|allergen|allergens|allergy|allergies|peanut|dairy|gluten|soy|shellfish|egg|tree nut)\b/.test(
      m,
    ) && !/\b(today|this time|for now|just this meal|for lunch|for dinner)\b/.test(m)
  );
}

/**
 * Detects explicit, unambiguous PERMANENT soft-preference or default-budget changes.
 * Ambiguous talk ("maybe mild", "I feel like less oily food today") returns null so
 * Genie treats it as a one-time craving rather than mutating the saved profile.
 */
export function parsePermanentProfileUpdateIntent(message: string): PendingProfileUpdate | null {
  const m = message.trim().toLowerCase();
  // One-time / temporary phrasing must NEVER save a permanent profile change.
  if (/\b(today|tonight|right now|this time|for now|maybe|might|feel like|craving)\b/.test(m)) {
    return null;
  }

  const spiceMatch =
    /\b(?:change|set|update)\s+(?:my\s+)?(?:preferred\s+)?spice(?:\s+level)?\s+to\s+(mild|medium|spicy)\b/.exec(
      m,
    );
  if (spiceMatch?.[1]) {
    const level = spiceMatch[1] as 'mild' | 'medium' | 'spicy';
    return {
      patch: { preferences: { preferred_spice_level: level } },
      summary: `set your preferred spice level to **${level}**`,
    };
  }

  if (
    /\b(i don't want oily food anymore|avoid oily food|less oily food|avoid fried food|no fried food anymore)\b/.test(
      m,
    )
  ) {
    return {
      patch: { preferences: { less_oily_or_fried: true } },
      summary: 'enable **prefer less fried or oily food**',
    };
  }

  if (
    /\b(avoid desserts|stop suggesting desserts|no desserts permanently|don't want desserts anymore)\b/.test(
      m,
    )
  ) {
    return {
      patch: { preferences: { avoid_desserts: true } },
      summary: 'enable **avoid desserts**',
    };
  }

  if (
    /\b(low sugar|prefer low sugar|avoid high sugar)\b/.test(m) &&
    /\b(prefer|set|update|always|save|profile|anymore)\b/.test(m)
  ) {
    return {
      patch: { preferences: { low_sugar: true } },
      summary: 'enable **prefer low sugar**',
    };
  }

  if (/\b(prefer light meals|save light meals)\b/.test(m)) {
    return {
      patch: { preferences: { light_meals: true } },
      summary: 'enable **prefer light meals**',
    };
  }

  const budgetMatch =
    /\b(?:increase|decrease|change|set|update)\s+(?:my\s+)?default\s+budget\s+to\s*(?:₹|rs\.?|rupees?)?\s*(\d{2,6})\b/.exec(
      m,
    );
  if (budgetMatch?.[1]) {
    const rupees = Number(budgetMatch[1]);
    if (Number.isInteger(rupees) && rupees >= 50 && rupees <= 100_000) {
      return {
        patch: { default_budget_inr: rupees },
        summary: `change your default budget to **₹${rupees}**`,
      };
    }
  }

  const prefCuisineMatch =
    /\b(?:i\s+prefer|save|set\s+my\s+preferred\s+cuisine\s+to|always\s+prefer)\s+(biryani|chinese|desserts|healthy|north\s+indian|seafood|south\s+indian|street\s+food)(?:\s+food)?\b/.exec(
      m,
    );
  if (prefCuisineMatch?.[1]) {
    const map: Record<string, Cuisine> = {
      biryani: 'Biryani',
      chinese: 'Chinese',
      desserts: 'Desserts',
      healthy: 'Healthy',
      'north indian': 'North Indian',
      seafood: 'Seafood',
      'south indian': 'South Indian',
      'street food': 'Street Food',
    };
    const cuisine = map[prefCuisineMatch[1].replace(/\s+/g, ' ')];
    if (cuisine) {
      return {
        patch: { preferences: { preferred_cuisines: [cuisine] } },
        summary: `add **${cuisine}** to your preferred cuisines`,
      };
    }
  }

  return null;
}

export function extractPendingProfileUpdate(
  messages: ReadonlyArray<ConversationMessage>,
): PendingProfileUpdate | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    const raw = m.metadata?.pending_profile_update;
    if (raw && typeof raw === 'object') {
      const obj = raw as { patch?: unknown; summary?: unknown };
      if (obj.patch && typeof obj.patch === 'object' && typeof obj.summary === 'string') {
        return {
          patch: obj.patch as UpdateProfileRequest,
          summary: obj.summary,
        };
      }
    }
    return null;
  }
  return null;
}

export function classifyProfileConfirmReply(message: string): 'confirm' | 'cancel' | 'unrelated' {
  const clean = message.trim().toLowerCase();
  if (
    /^(yes|yeah|yep|confirm|save it|save|go ahead|haan|ha)(,?\s+(please|save it|confirm|update my profile))*[.!]*$/.test(
      clean,
    )
  ) {
    return 'confirm';
  }
  if (
    /^(no|nope|cancel|don't save|do not save|never mind|skip|nahi)(,?\s+(cancel|please|thanks|save it|for now|don't save|do not save))*[.!]*$/.test(
      clean,
    )
  ) {
    return 'cancel';
  }
  return 'unrelated';
}

export function formatProfilePreferencesSummary(profile: ProfileDbRow | null): string {
  if (!profile) return "I couldn't load your profile right now.";
  const prefs = profile.preferences ?? {};
  const hardLines = [
    `Diet: **${profile.diet ?? 'not set'}**`,
    `Allergens: **${profile.allergens.length > 0 ? profile.allergens.join(', ') : 'none listed'}**`,
  ];
  const softParts: string[] = [];
  if (prefs.avoid_desserts) softParts.push('avoid desserts');
  if (prefs.low_sugar) softParts.push('low sugar');
  if (prefs.less_oily_or_fried) softParts.push('less oily/fried');
  if (prefs.light_meals) softParts.push('light meals');
  if (prefs.preferred_spice_level) softParts.push(`spice: ${prefs.preferred_spice_level}`);
  if (prefs.preferred_cuisines?.length) {
    softParts.push(`prefer cuisines: ${prefs.preferred_cuisines.join(', ')}`);
  }
  if (prefs.avoid_cuisines?.length) {
    softParts.push(`avoid cuisines: ${prefs.avoid_cuisines.join(', ')}`);
  }
  if (prefs.preferred_delivery_minutes) {
    softParts.push(`preferred ETA: ${prefs.preferred_delivery_minutes} min`);
  }
  const budgetText =
    profile.default_budget_paise !== null
      ? `₹${Math.round(paiseToRupees(profile.default_budget_paise))}`
      : 'not set';

  return [
    `**Hard safety rules** (edit on your Profile page): ${hardLines.join(' · ')}`,
    `**Soft food preferences:** ${softParts.length > 0 ? softParts.join(', ') : 'none saved yet'}`,
    `**Default budget:** ${budgetText}`,
  ].join('\n');
}
