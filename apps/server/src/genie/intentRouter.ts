import type { GenieRecommendationItem } from '@twiggy/shared';

export type GenieIntent =
  | 'greeting'
  | 'casual'
  | 'capability'
  | 'conversation_recall'
  | 'negated_action'
  | 'cart_view'
  | 'cart_clear'
  | 'cart_quantity'
  | 'cart_remove'
  | 'cart_substitution'
  | 'order_tracking'
  | 'order_cancellation'
  | 'personalized_reorder'
  | 'preference_recall'
  | 'preference_update'
  | 'checkout_preview'
  | 'discovery'
  | 'recommendation_selection'
  | 'general';

export function isSimpleGreeting(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(hi|hello|hey|hey genie|hi genie|hello genie|namaste|good morning|good afternoon|good evening|yo|sup)[.!?]*$/.test(
    m,
  );
}

export function isCasualSmallTalk(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(thanks|thank you|thanks genie|thank you genie|thx|ok|okay|got it|sounds good|cool|nice|great|awesome|bye|goodbye|see you|shukriya|dhanyavad)[.!?]*$/.test(
    m,
  );
}

export function isCapabilityQuestion(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(what can you do|how do you work|how can you help|who are you|help|what are your features|what do you do)\??[.!]*$/.test(
    m,
  );
}

export function isConversationRecallQuery(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(what did you (?:just )?recommend|recall (?:my |the )?previous recommendations|show (?:me )?(?:the )?previous recommendations|repeat (?:the )?(?:options|recommendations)|what were the options|what was the (?:first|second|third|1st|2nd|3rd) (?:one|option|recommendation)|what did i (?:just )?ask)\??[.!]*$/.test(
    m,
  );
}

export function isClearCartIntent(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(?:please\s+)?(?:clear|empty|wipe|reset)\s+(?:my\s+|the\s+)?cart[.!?]*$/.test(m);
}

/** Resolve a directly named ordering destination before allowing cart changes. */
export function parseNamedOrderRestaurant(message: string): string | null {
  const match = /^(?:please\s+)?order\s+from\s+([^,!?]{2,80})(?:[,!?.]|$)/i.exec(message.trim());
  return (
    match?.[1]
      ?.trim()
      .replace(/^["“]|[."”]+$/g, '')
      .trim() || null
  );
}

/**
 * Resolves simple conversational replies directly in memory (0 LLM tokens, 0 MCP calls).
 */
export function buildLocalRecallReply(
  recommendations: ReadonlyArray<GenieRecommendationItem>,
  lastUserQuestion: string | null,
  message: string,
): string {
  const m = message.trim().toLowerCase();
  if (/what did i (?:just )?ask/.test(m)) {
    return lastUserQuestion
      ? `You asked: "${lastUserQuestion}".`
      : "This is the start of our conversation — you haven't asked anything yet.";
  }
  const ordMatch = /(first|1st|second|2nd|third|3rd)/.exec(m);
  if (ordMatch?.[1]) {
    const rank =
      ordMatch[1] === 'first' || ordMatch[1] === '1st'
        ? 1
        : ordMatch[1] === 'second' || ordMatch[1] === '2nd'
          ? 2
          : 3;
    const item = recommendations.find((r) => r.rank === rank);
    if (!item) {
      return `I don't have a #${rank} recommendation saved in this conversation yet. Ask me to find something to eat!`;
    }
    return `Option #${rank} was **${item.dish_name}** from **${item.restaurant_name}** for **₹${item.price_inr}** (${item.rating.toFixed(1)}★${item.estimated_eta_minutes ? `, ~${item.estimated_eta_minutes}m ETA` : ''}).`;
  }
  if (recommendations.length === 0) {
    return "I haven't recommended any dishes in this conversation yet. Tell me what you feel like eating!";
  }
  const lines = recommendations
    .slice(0, 3)
    .map(
      (r) =>
        `${r.rank}. **${r.dish_name}** (${r.restaurant_name}, ₹${r.price_inr}, ${r.rating.toFixed(1)}★)`,
    );
  return `Earlier in this conversation I recommended: ${lines.join('; ')}.`;
}

export type RecommendationSelectionKind =
  | { mode: 'rank'; rank: 1 | 2 }
  | { mode: 'cheaper' }
  | { mode: 'faster' }
  | { mode: 'highest_rated' };

/**
 * Resolves explicit natural-language selections referencing the latest
 * two-choice recommendation cards (English & Hinglish) without an LLM call.
 */
export function parseRecommendationSelectionIntent(
  message: string,
): RecommendationSelectionKind | null {
  const m = message.trim().toLowerCase();
  if (
    /^(?:please\s+)?(?:add\s+|select\s+|pick\s+|choose\s+|i(?:'ll|\s+will)\s+take\s+|get\s+)?(?:the\s+)?(?:first|1st)(?:\s+one|\s+option|\s+dish)?(?:\s+to\s+my\s+cart|\s+please)?[.!]*$/.test(
      m,
    ) ||
    /^(?:pehla|first)\s+wala(?:\s+add\s+karo|\s+de\s+do)?[.!]*$/.test(m) ||
    /^(?:add\s+that|add\s+it|take\s+that\s+one)[.!]*$/.test(m)
  ) {
    return { mode: 'rank', rank: 1 };
  }
  if (
    /^(?:please\s+)?(?:add\s+|select\s+|pick\s+|choose\s+|i(?:'ll|\s+will)\s+take\s+|get\s+)?(?:the\s+)?(?:second|2nd)(?:\s+one|\s+option|\s+dish)?(?:\s+to\s+my\s+cart|\s+please)?[.!]*$/.test(
      m,
    ) ||
    /^(?:dusra|doosra|second)\s+wala(?:\s+add\s+karo|\s+de\s+do)?[.!]*$/.test(m)
  ) {
    return { mode: 'rank', rank: 2 };
  }
  if (/^(?:the\s+)?(?:cheaper|cheapest|lower\s+price)(?:\s+one|\s+option)?[.!]*$/.test(m)) {
    return { mode: 'cheaper' };
  }
  if (/^(?:the\s+)?(?:faster|fastest|quicker)(?:\s+one|\s+option)?[.!]*$/.test(m)) {
    return { mode: 'faster' };
  }
  if (
    /^(?:the\s+)?(?:one\s+with\s+the\s+better\s+rating|better\s+rated|highest\s+rated)(?:\s+one|\s+option)?[.!]*$/.test(
      m,
    )
  ) {
    return { mode: 'highest_rated' };
  }
  return null;
}

/**
 * Detects when the customer signals they are finished adding items and want
 * an order preview before giving final checkout confirmation.
 */
export function isFinishOrderingIntent(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(?:that(?:'s|\s+is)\s+(?:all|it|enough)|i(?:'m|\s+am)\s+done|done\s+ordering|proceed|proceed\s+to\s+checkout|checkout(?:\s+now)?|bas\s+itna\s+hi|ho\s+gaya|preview\s+(?:my\s+)?order)[.!]*$/.test(
    m,
  );
}

/**
 * Distinguishes an explicit TOTAL-ORDER budget ("my total budget is ₹500",
 * "increase my total budget to ₹700") from an item-level budget ("biryani under ₹300").
 */
export function parseTotalOrderBudgetInr(message: string): number | null {
  const m = message.trim().toLowerCase();
  const match =
    /\b(?:my\s+)?total\s+budget\s+(?:is|of|to)\s*(?:₹|rs\.?|rupees?)?\s*(\d{2,6})\b/.exec(m) ??
    /\b(?:increase|set|update|change)\s+(?:my\s+)?total\s+budget\s+to\s*(?:₹|rs\.?|rupees?)?\s*(\d{2,6})\b/.exec(
      m,
    );
  if (!match?.[1]) return null;
  const val = Number(match[1]);
  return Number.isInteger(val) && val >= 50 && val <= 100_000 ? val : null;
}

/**
 * Contextual meal-completion suggestion paired with a recently added dish (soft, never auto-added).
 */
export function suggestMealPairing(dishName: string): string | null {
  const lower = dishName.toLowerCase();
  if (/\b(biryani|pulao|fried\s+rice)\b/.test(lower)) return 'a cold drink';
  if (/\b(pizza|pasta)\b/.test(lower)) return 'a beverage or side';
  if (/\b(dosa|idli|upma|vada|paratha)\b/.test(lower)) return 'coffee or tea';
  if (/\b(coffee|chai|tea)\b/.test(lower)) return 'a light snack';
  return null;
}

/**
 * Formats a concise truthful acknowledgement for voice UX (no LLM call, never claims success).
 */
export function getLocalVoiceAcknowledgement(message: string): string | null {
  const m = message.trim().toLowerCase();
  if (isSimpleGreeting(m) || isCasualSmallTalk(m) || isCapabilityQuestion(m)) return null;
  if (/\b(dessert|desserts|sweet|sweets|mithai|ice cream|brownie|rasmalai|gulab jamun)\b/.test(m)) {
    return 'Sure, let me look for desserts for you.';
  }
  if (/\b(drink|drinks|beverage|beverages|chai|coffee|lassi|juice|shake)\b/.test(m)) {
    return 'Sure, let me check drinks for you.';
  }
  if (/\bpizza\b/.test(m)) {
    return 'Sure, let me check for pizza.';
  }
  if (/\b(where is my order|track|order status|mera order)\b/.test(m)) {
    return 'Checking your order status.';
  }
  if (/\b(view cart|my cart|show my cart|what is in my cart)\b/.test(m)) {
    return 'Checking your cart.';
  }
  if (/\b(find|show|recommend|suggest|search|looking for)\b/.test(m)) {
    return 'Let me check what matches best.';
  }
  return null;
}
