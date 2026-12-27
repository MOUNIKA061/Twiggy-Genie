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
