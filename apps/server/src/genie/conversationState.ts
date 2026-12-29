import type { ConversationMessage, GenieRecommendationItem } from '@twiggy/shared';

const MAX_RECENT_MESSAGES = 12;

export interface BoundedModelMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface PersistedUserConstraints {
  maxBudgetInr?: number;
  /** Explicit ORDER-level total budget (distinct from item-level maxBudgetInr). */
  totalOrderBudgetInr?: number;
  maxEtaMinutes?: number;
  requiredCategories: Array<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'>;
  spicyPreference?: 'spicy' | 'mild';
  /** Narrowing-only diet request from the current conversation turn (never weakens saved profile diet). */
  dietOverride?: 'veg' | 'jain' | 'eggetarian';
}

/**
 * Computes remaining ORDER budget in exact integer paise (converted to whole INR floored)
 * against the COMPLETE applicable checkout total (subtotal + delivery fees - discounts)
 * so adding drinks/sides after a meal respects real payable charges.
 */
export function computeRemainingOrderBudgetInr(
  totalOrderBudgetInr: number | undefined,
  cartTotalPaise: number,
): number | null {
  if (totalOrderBudgetInr === undefined) return null;
  const totalPaise = Math.round(totalOrderBudgetInr * 100);
  const remainingPaise = Math.max(0, totalPaise - Math.max(0, cartTotalPaise));
  return Math.floor(remainingPaise / 100);
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  ek: 1,
  two: 2,
  do: 2,
  three: 3,
  teen: 3,
  four: 4,
  char: 4,
  five: 5,
  paanch: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

export function parseSpokenNumber(raw: string): number | null {
  const token = raw.trim().toLowerCase();
  if (/^\d+$/.test(token)) {
    const n = Number(token);
    return Number.isInteger(n) && n >= 0 && n <= 50 ? n : null;
  }
  return WORD_NUMBERS[token] ?? null;
}

/**
 * Extracts bounded recent user/assistant turns for model context to cap token cost
 * while preserving conversational continuity. Never forwards raw tool dumps or secrets.
 */
export function buildBoundedModelHistory(
  messages: ReadonlyArray<ConversationMessage>,
): BoundedModelMessage[] {
  const relevant = messages.filter(
    (m): m is ConversationMessage & { role: 'user' | 'assistant' } =>
      (m.role === 'user' || m.role === 'assistant') && m.content.trim().length > 0,
  );
  return relevant.slice(-MAX_RECENT_MESSAGES).map((m) => ({
    role: m.role,
    content: m.content,
  }));
}

/**
 * Extracts the latest numbered recommendations stored in message metadata so
 * multi-turn references like "the second one" resolve cleanly to exact dish_id values.
 */
export function extractLastRecommendations(
  messages: ReadonlyArray<ConversationMessage>,
): GenieRecommendationItem[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const meta = messages[i]?.metadata;
    if (meta && Array.isArray(meta.recommendations) && meta.recommendations.length > 0) {
      return meta.recommendations as GenieRecommendationItem[];
    }
  }
  return [];
}

/**
 * Extracts active temporary constraints for the CURRENT conversation with pivot awareness.
 *
 * Key invariant (fixes constraint leakage across unrelated pivots):
 * - A pivot ("I want desserts instead", "actually show me drinks", "never mind",
 *   "find pizza") CLEARS previous temporary food-category, spice, budget, and ETA
 *   constraints unless restated in the new turn.
 * - An explicit budget/ETA update ("change budget to ₹500") updates only that field.
 * - Hard safety rules (saved diet & allergies) ALWAYS remain enforced via the profile
 *   and backend guardrails — never stored only here.
 */
function detectTurnCategories(
  lower: string,
): Array<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'> {
  const cats: Array<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'> = [];
  if (
    /\b(dessert|desserts|sweet|sweets|gulab jamun|ice cream|kheer|halwa|brownie|cake|kulfi|rasmalai|custard|chikki|mithai)\b/.test(
      lower,
    )
  ) {
    cats.push('dessert');
  }
  if (
    /\b(drink|drinks|beverage|beverages|lassi|chai|tea|coffee|juice|shake|mojito|soda|buttermilk)\b/.test(
      lower,
    )
  ) {
    cats.push('beverage');
  }
  if (/\b(main|meal|thali|biryani|rice|curry|roti|dinner|lunch|combo|pizza)\b/.test(lower)) {
    cats.push('main');
  }
  if (
    /\b(snack|snacks|chaat|samosa|momos|fries|sandwich|burger|pakora|dabeli|pani puri|bhel|pav bhaji)\b/.test(
      lower,
    )
  ) {
    cats.push('snack');
  }
  if (/\b(breakfast|dosa|idli|poha|upma|paratha|uttapam|medu vada|vada pav)\b/.test(lower)) {
    cats.push('breakfast');
  }
  return cats;
}

function isPivotDiscoveryTurn(lower: string, turnCats: string[]): boolean {
  if (/\b(instead|never mind|nevermind|forget that|start over|different category)\b/.test(lower)) {
    return true;
  }
  // A fresh standalone search like "show me drinks" or "find pizza" starts a new discovery context
  // unless it explicitly connects with a follow-up combo cue ("and", "also", "with").
  const isFreshSearch = /^(?:please\s+)?(?:show|find|get|give|i want|search)\b/.test(lower);
  const isComboConnect = /\b(also|plus|with|and a|and some)\b/.test(lower);
  if (isComboConnect) return false;

  // A direct craving such as "something sweet" is a new food task even when it
  // does not begin with a search verb. Without this, an earlier main/spicy turn
  // could leak into a dessert request and let historical rankings win.
  const isStandaloneCategoryCraving =
    turnCats.length === 1 &&
    /\b(something|want|craving|feel like|mood for|dessert|sweet|drink|beverage|breakfast|snack|biryani|pizza|dosa)\b/.test(
      lower,
    );
  return (
    (isFreshSearch && (turnCats.length === 1 || /\bpizza\b/.test(lower))) ||
    isStandaloneCategoryCraving
  );
}

export function extractActiveConstraints(
  messages: ReadonlyArray<ConversationMessage>,
  currentUserMessage: string,
): PersistedUserConstraints {
  const allUserTexts = [
    ...messages.filter((m) => m.role === 'user').map((m) => m.content),
    currentUserMessage,
  ].slice(-8);

  let maxBudgetInr: number | undefined;
  let totalOrderBudgetInr: number | undefined;
  let maxEtaMinutes: number | undefined;
  let requiredCategories: Array<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'> = [];
  let spicyPreference: 'spicy' | 'mild' | undefined;
  let dietOverride: 'veg' | 'jain' | 'eggetarian' | undefined;

  for (const text of allUserTexts) {
    const lower = text.trim().toLowerCase();
    const turnCats = detectTurnCategories(lower);

    // Clear stale temporary discovery constraints when the user pivots to a new request.
    if (isPivotDiscoveryTurn(lower, turnCats)) {
      maxBudgetInr = undefined;
      maxEtaMinutes = undefined;
      requiredCategories = [];
      spicyPreference = undefined;
      dietOverride = undefined;
    }

    if (/\bjain\b/.test(lower)) {
      dietOverride = 'jain';
    } else if (/(?<!non[\s-])\b(veg|vegetarian|pure veg|shakahari)\b/.test(lower)) {
      dietOverride = 'veg';
    } else if (/\beggetarian\b/.test(lower)) {
      dietOverride = 'eggetarian';
    }

    const totalBudgetMatch =
      /\b(?:my\s+)?total\s+budget\s+(?:is|of|to)\s*(?:₹|rs\.?|rupees?)?\s*(\d{2,6})\b/i.exec(
        lower,
      ) ??
      /\b(?:increase|set|update|change)\s+(?:my\s+)?total\s+budget\s+to\s*(?:₹|rs\.?|rupees?)?\s*(\d{2,6})\b/i.exec(
        lower,
      );
    if (totalBudgetMatch?.[1]) {
      const tb = Number(totalBudgetMatch[1]);
      if (tb >= 50 && tb <= 100_000) totalOrderBudgetInr = tb;
    }

    const budgetMatch =
      /(?:under|below|within|less than|budget(?:\s+to|\s+of)?|to)\s*(?:₹|rs\.?|rupees?)?\s*(\d{2,5})/i.exec(
        lower,
      ) ?? /(\d{2,5})\s*(?:₹|rs\.?|rupees?)\s*(?:ke andar|under|below|max)/i.exec(lower);
    if (
      budgetMatch?.[1] &&
      !totalBudgetMatch &&
      /(?:under|below|within|less than|budget|₹|rs|rupee|ke andar)/.test(lower)
    ) {
      const val = Number(budgetMatch[1]);
      if (val >= 50 && val <= 100_000) maxBudgetInr = val;
    }

    const etaMatch = /(?:under|within|in)\s*(\d{1,3})\s*(?:min|mins|minutes)/i.exec(lower);
    if (etaMatch?.[1]) {
      const val = Number(etaMatch[1]);
      if (val >= 5 && val <= 240) maxEtaMinutes = val;
    }

    if (turnCats.length > 0) {
      requiredCategories = [...new Set([...requiredCategories, ...turnCats])];
    }

    if (/\b(spicy|hot|teekha)\b/.test(lower)) spicyPreference = 'spicy';
    if (/\b(mild|less spicy|not spicy|kam spicy)\b/.test(lower)) spicyPreference = 'mild';
  }

  return {
    ...(maxBudgetInr !== undefined ? { maxBudgetInr } : {}),
    ...(totalOrderBudgetInr !== undefined ? { totalOrderBudgetInr } : {}),
    ...(maxEtaMinutes !== undefined ? { maxEtaMinutes } : {}),
    requiredCategories,
    ...(spicyPreference ? { spicyPreference } : {}),
    ...(dietOverride ? { dietOverride } : {}),
  };
}

export function formatActiveConstraintsSummary(c: PersistedUserConstraints): string {
  const parts: string[] = [];
  if (c.dietOverride) parts.push(`diet=${c.dietOverride}`);
  if (c.maxBudgetInr !== undefined) parts.push(`combined_budget<=₹${c.maxBudgetInr}`);
  if (c.maxEtaMinutes !== undefined) parts.push(`eta<=${c.maxEtaMinutes}m`);
  if (c.requiredCategories.length > 0) parts.push(`categories=[${c.requiredCategories.join('+')}]`);
  if (c.spicyPreference) parts.push(`spice=${c.spicyPreference}`);
  return parts.length > 0 ? parts.join(', ') : 'none';
}

export function formatRecommendationsSummary(
  items: ReadonlyArray<GenieRecommendationItem>,
): string {
  if (items.length === 0) return 'none';
  return items
    .slice(0, 8)
    .map(
      (item) =>
        `#${item.rank}: ${item.dish_name} (dish_id=${item.dish_id}, restaurant=${item.restaurant_name} [${item.restaurant_id}], ₹${item.price_inr}, ETA=${item.estimated_eta_minutes ?? 'unknown'}m)`,
    )
    .join('; ');
}

/**
 * Checks whether a client_turn_id was already recorded on the most recent user message
 * in this conversation so retries / repeated speech-end events never duplicate turns.
 */
export function isDuplicateTurnId(
  messages: ReadonlyArray<ConversationMessage>,
  turnId?: string,
): boolean {
  if (!turnId) return false;
  return messages.some((m) => m.role === 'user' && m.metadata?.turn_id === turnId);
}

/**
 * Extracts the most recently created confirmation ID referenced in conversation metadata.
 * IMPORTANT: This is ONLY a lookup hint — approval validity is always re-verified against
 * the authoritative backend-only public.confirmations table.
 */
export function extractLatestConfirmationId(
  messages: ReadonlyArray<ConversationMessage>,
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const meta = messages[i]?.metadata;
    const confId = meta?.confirmation_id;
    if (typeof confId === 'string' && confId.length > 0) {
      return confId;
    }
  }
  return null;
}
