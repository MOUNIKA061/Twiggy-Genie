import type { ConversationMessage, GenieRecommendationItem } from '@twiggy/shared';

const MAX_RECENT_MESSAGES = 12;

export interface BoundedModelMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface PersistedUserConstraints {
  maxBudgetInr?: number;
  maxEtaMinutes?: number;
  requiredCategories: Array<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'>;
  spicyPreference?: 'spicy' | 'mild';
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
 * Persists active ordinary user constraints across turns (budget, ETA, multi-category
 * meal requirements like main + dessert, spice preference) so saying "order the best one"
 * never silently discards earlier constraints. Hard diet/allergen safety always lives in
 * the authoritative profile/backend guardrails.
 */
export function extractActiveConstraints(
  messages: ReadonlyArray<ConversationMessage>,
  currentUserMessage: string,
): PersistedUserConstraints {
  const allUserTexts = [
    ...messages.filter((m) => m.role === 'user').map((m) => m.content),
    currentUserMessage,
  ].slice(-8);

  let maxBudgetInr: number | undefined;
  let maxEtaMinutes: number | undefined;
  const catSet = new Set<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'>();
  let spicyPreference: 'spicy' | 'mild' | undefined;

  for (const text of allUserTexts) {
    const lower = text.toLowerCase();
    const budgetMatch =
      /(?:under|below|within|less than|budget)\s*(?:₹|rs\.?|rupees?)?\s*(\d{2,5})/i.exec(lower) ??
      /(\d{2,5})\s*(?:₹|rs\.?|rupees?)\s*(?:ke andar|under|below|max)/i.exec(lower);
    if (budgetMatch?.[1]) {
      const val = Number(budgetMatch[1]);
      if (val >= 50 && val <= 100_000) maxBudgetInr = val;
    }

    const etaMatch = /(?:under|within|in)\s*(\d{1,3})\s*(?:min|mins|minutes)/i.exec(lower);
    if (etaMatch?.[1]) {
      const val = Number(etaMatch[1]);
      if (val >= 5 && val <= 240) maxEtaMinutes = val;
    }

    if (
      /\b(dessert|sweet|gulab jamun|ice cream|kheer|halwa|brownie|cake|kulfi|rasmalai)\b/.test(
        lower,
      )
    ) {
      catSet.add('dessert');
    }
    if (
      /\b(drink|drinks|beverage|lassi|chai|tea|coffee|juice|shake|mojito|soda|buttermilk)\b/.test(
        lower,
      )
    ) {
      catSet.add('beverage');
    }
    if (/\b(main|meal|thali|biryani|rice|curry|roti|dinner|lunch|combo)\b/.test(lower)) {
      catSet.add('main');
    }
    if (/\b(snack|snacks|chaat|samosa|momos|fries|sandwich|burger|pakora)\b/.test(lower)) {
      catSet.add('snack');
    }
    if (/\b(breakfast|dosa|idli|poha|upma|paratha|uttapam)\b/.test(lower)) {
      catSet.add('breakfast');
    }

    if (/\b(spicy|hot|teekha)\b/.test(lower)) spicyPreference = 'spicy';
    if (/\b(mild|less spicy|not spicy)\b/.test(lower)) spicyPreference = 'mild';
  }

  return {
    ...(maxBudgetInr !== undefined ? { maxBudgetInr } : {}),
    ...(maxEtaMinutes !== undefined ? { maxEtaMinutes } : {}),
    requiredCategories: [...catSet],
    ...(spicyPreference ? { spicyPreference } : {}),
  };
}

export function formatActiveConstraintsSummary(c: PersistedUserConstraints): string {
  const parts: string[] = [];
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
