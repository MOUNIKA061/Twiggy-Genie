import type { ConversationMessage, GenieRecommendationItem } from '@twiggy/shared';

const MAX_RECENT_MESSAGES = 12;

export interface BoundedModelMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Extracts bounded recent user/assistant turns for Gemini context to cap token cost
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
