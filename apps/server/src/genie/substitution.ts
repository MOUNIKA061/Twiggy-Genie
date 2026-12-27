import {
  integerRupeesToPaise,
  MAX_ITEM_QUANTITY,
  type Allergen,
  type CartDto,
  type CartItemDto,
  type Diet,
  type GenieRecommendationItem,
} from '@twiggy/shared';
import { evaluateDishSafety } from '../guardrails/dietAllergen.js';
import type { CandidateDish } from './discovery.js';

export interface DishSubstitutionIntent {
  from: string;
  to: string;
}

export type DescriptiveTargetKind =
  'less_spicy' | 'more_spicy' | 'cheaper' | 'faster' | 'different_restaurant' | 'different';

export type CartReferenceResolution =
  | { status: 'resolved'; item: CartItemDto }
  | { status: 'ambiguous'; candidates: CartItemDto[] }
  | { status: 'not_found' };

const FILLER_WORDS = new Set([
  'the',
  'my',
  'a',
  'an',
  'this',
  'that',
  'one',
  'dish',
  'item',
  'wala',
  'wali',
  'please',
  'existing',
  'current',
]);

/**
 * Normalizes conversational dish references by stripping articles, Hinglish fillers,
 * and punctuation so "the paneer" or "paneer wala" resolves cleanly against "Kadai Paneer".
 */
export function normalizeDishReference(reference: string): string {
  const tokens = reference
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && !FILLER_WORDS.has(tok));
  return tokens.join(' ');
}

function parseOrdinalIndex(reference: string): number | null {
  const m =
    /^(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|last)(?:\s+(?:item|dish|one|option|recommendation))?$/i.exec(
      reference.trim(),
    );
  if (!m?.[1]) return null;
  const tok = m[1].toLowerCase();
  if (tok === 'first' || tok === '1st') return 0;
  if (tok === 'second' || tok === '2nd') return 1;
  if (tok === 'third' || tok === '3rd') return 2;
  if (tok === 'fourth' || tok === '4th') return 3;
  if (tok === 'last') return -1;
  return null;
}

/**
 * Recognizes explicit English and Hinglish substitution requests.
 * Returns null if the message does not clearly ask to replace/swap a cart item.
 */
export function parseDishSubstitutionIntent(message: string): DishSubstitutionIntent | null {
  const trimmed = message.trim();
  const enMatch =
    /^(?:please\s+|actually,?\s*)?(?:replace|swap|change|switch)\s+(.+?)\s+(?:with|for|to)\s+(.+?)[.!?]*$/i.exec(
      trimmed,
    );
  if (enMatch?.[1] && enMatch[2]) {
    // Exclude quantity edits and profile/preference changes from dish substitution.
    if (
      /^(?:the\s+|d\d{4,}\s+)?(?:quantity|qty)\b/i.test(enMatch[1].trim()) ||
      /\b(?:preference|preferences|preferred|spice\s+level|default\s+budget|budget|diet|allergen|allergens|allergy|allergies|profile|language|delivery\s+time)\b/i.test(
        enMatch[1].trim(),
      )
    ) {
      return null;
    }
    return { from: enMatch[1].trim(), to: enMatch[2].trim() };
  }
  const hiMatch =
    /^(.+?)\s+(?:ki\s+jagah|ke\s+badle)\s+(.+?)(?:\s+(?:kar\s*do|de\s*do|daal\s*do|add\s*karo))?[.!?]*$/i.exec(
      trimmed,
    );
  if (hiMatch?.[1] && hiMatch[2]) {
    return { from: hiMatch[1].trim(), to: hiMatch[2].trim() };
  }
  return null;
}

/**
 * Resolves a source cart item with full awareness of pronouns, ordinals, dish IDs,
 * articles ("the paneer"), and genuine ambiguity (multiple matching cart items).
 */
export function resolveCartSourceItem(
  reference: string,
  items: ReadonlyArray<CartItemDto>,
): CartReferenceResolution {
  if (items.length === 0) return { status: 'not_found' };
  const rawLower = reference.trim().toLowerCase();

  // Pronouns ("it", "this", "that", "isko", "yeh")
  if (['it', 'that', 'this', 'that one', 'this one', 'isko', 'yeh', 'ye'].includes(rawLower)) {
    return items.length === 1
      ? { status: 'resolved', item: items[0]! }
      : { status: 'ambiguous', candidates: [...items] };
  }

  // Exact dish ID
  const dishId = /\bD\d{4,}\b/i.exec(reference)?.[0]?.toUpperCase();
  if (dishId) {
    const found = items.find((i) => i.dish_id === dishId);
    return found ? { status: 'resolved', item: found } : { status: 'not_found' };
  }

  // Ordinals ("the second item", "first dish", "last one")
  const ord = parseOrdinalIndex(reference);
  if (ord !== null) {
    const idx = ord === -1 ? items.length - 1 : ord;
    const found = items[idx];
    return found ? { status: 'resolved', item: found } : { status: 'not_found' };
  }

  const normalized = normalizeDishReference(reference);
  if (!normalized) return { status: 'not_found' };

  const exact = items.filter((i) => normalizeDishReference(i.name) === normalized);
  if (exact.length === 1) return { status: 'resolved', item: exact[0]! };
  if (exact.length > 1) return { status: 'ambiguous', candidates: exact };

  const substr = items.filter((i) => i.name.toLowerCase().includes(normalized));
  if (substr.length === 1) return { status: 'resolved', item: substr[0]! };
  if (substr.length > 1) return { status: 'ambiguous', candidates: substr };

  const queryTokens = normalized.split(' ').filter((t) => t.length >= 2);
  if (queryTokens.length > 0) {
    const tokenMatches = items.filter((i) => {
      const nameLower = i.name.toLowerCase();
      return queryTokens.every((tok) => nameLower.includes(tok));
    });
    if (tokenMatches.length === 1) return { status: 'resolved', item: tokenMatches[0]! };
    if (tokenMatches.length > 1) return { status: 'ambiguous', candidates: tokenMatches };
  }

  return { status: 'not_found' };
}

/**
 * Resolves explicit replacement references against recent recommendations or dish IDs.
 */
export function resolveExplicitReplacementId(
  reference: string,
  recommendations: ReadonlyArray<GenieRecommendationItem>,
): string | null {
  const ord = parseOrdinalIndex(reference);
  if (ord !== null && ord >= 0) {
    return recommendations.find((item) => item.rank === ord + 1)?.dish_id ?? null;
  }

  const dishId = /\bD\d{4,}\b/i.exec(reference)?.[0]?.toUpperCase();
  if (dishId) return dishId;

  const normalized = normalizeDishReference(reference);
  if (!normalized) return null;

  return (
    recommendations.find((item) => normalizeDishReference(item.dish_name) === normalized)
      ?.dish_id ??
    recommendations.find((item) => item.dish_name.toLowerCase().includes(normalized))?.dish_id ??
    null
  );
}

/**
 * Recognizes descriptive substitution targets that must be evaluated dynamically
 * against the live catalogue (strictly enforcing spice, price, ETA, or restaurant diffs).
 */
export function parseDescriptiveTarget(reference: string): DescriptiveTargetKind | null {
  const lower = reference.trim().toLowerCase();
  if (
    /\b(less spicy|milder|mild|not spicy|not so spicy|kam spicy|kam teekha|thoda kam spicy|lower spice)\b/.test(
      lower,
    )
  ) {
    return 'less_spicy';
  }
  if (/\b(more spicy|spicier|hotter|extra spicy|zyada spicy|teekha)\b/.test(lower)) {
    return 'more_spicy';
  }
  if (/\b(cheaper|less expensive|lower price|budget|sasta|affordable|kam price)\b/.test(lower)) {
    return 'cheaper';
  }
  if (/\b(faster|quicker|less time|sooner|jaldi)\b/.test(lower)) {
    return 'faster';
  }
  if (
    /\b(another restaurant|different restaurant|other restaurant|different place|dusre restaurant)\b/.test(
      lower,
    )
  ) {
    return 'different_restaurant';
  }
  if (
    /\b(something different|something else|anything else|different dish|different)\b/.test(lower)
  ) {
    return 'different';
  }
  return null;
}

export interface SelectDescriptiveReplacementInput {
  sourceItem: CartItemDto;
  sourceSpiceLevel: number;
  sourceEtaMinutes: number | null;
  targetKind: DescriptiveTargetKind;
  candidates: ReadonlyArray<CandidateDish>;
  cart: CartDto;
  diet: Diet | null;
  allergens: ReadonlyArray<Allergen>;
  activeBudgetInr?: number;
  multiRestaurantEnabled: boolean;
}

/**
 * Deterministically picks the single best safe replacement matching a descriptive
 * substitution target while validating:
 * - Strictly lower spice (less_spicy) / strictly higher spice (more_spicy)
 * - Strictly lower price (cheaper) / strictly faster ETA (faster)
 * - Different restaurant (different_restaurant)
 * - Diet, allergens, availability, quantity cap, and INTENDED FINAL cart total
 *   (never penalizing the temporary source + replacement combined sum).
 *
 * Returns null if NO candidate satisfies every hard constraint so the caller
 * preserves the original cart untouched.
 */
export function selectDescriptiveReplacement(
  input: SelectDescriptiveReplacementInput,
): { candidate: CandidateDish; reason: string } | null {
  const {
    sourceItem,
    sourceSpiceLevel,
    sourceEtaMinutes,
    targetKind,
    candidates,
    cart,
    diet,
    allergens,
    activeBudgetInr,
    multiRestaurantEnabled,
  } = input;

  const maxBudgetPaise =
    activeBudgetInr !== undefined ? integerRupeesToPaise(activeBudgetInr) : null;

  const eligible = candidates.filter((cand) => {
    if (!cand.is_available || cand.id === sourceItem.dish_id) return false;
    if (!evaluateDishSafety(cand, { diet, allergens }).allowed) return false;

    if (!multiRestaurantEnabled) {
      const otherRestIds = new Set(
        cart.items.filter((i) => i.dish_id !== sourceItem.dish_id).map((i) => i.restaurant_id),
      );
      if (otherRestIds.size > 0 && !otherRestIds.has(cand.restaurant_id)) return false;
    }

    const existingQty = cart.items.find((i) => i.dish_id === cand.id)?.quantity ?? 0;
    if (existingQty + sourceItem.quantity > MAX_ITEM_QUANTITY) return false;

    // Validate intended FINAL cart total (removing source line, adding replacement line).
    if (maxBudgetPaise !== null) {
      const replacementLinePaise = Math.round(cand.price_inr * 100) * sourceItem.quantity;
      const finalTotalPaise =
        cart.subtotal_paise -
        sourceItem.line_total_paise +
        replacementLinePaise +
        cart.delivery_fee_paise -
        cart.discount_paise;
      if (finalTotalPaise > maxBudgetPaise) return false;
    }

    switch (targetKind) {
      case 'less_spicy':
        return cand.spice_level < sourceSpiceLevel;
      case 'more_spicy':
        return cand.spice_level > sourceSpiceLevel;
      case 'cheaper':
        return cand.price_inr < sourceItem.unit_price_inr;
      case 'faster':
        return (
          cand.estimated_eta_minutes !== null &&
          sourceEtaMinutes !== null &&
          cand.estimated_eta_minutes < sourceEtaMinutes
        );
      case 'different_restaurant':
        return cand.restaurant_id !== sourceItem.restaurant_id;
      case 'different':
        return cand.id !== sourceItem.dish_id;
    }
  });

  if (eligible.length === 0) return null;

  // Prefer same-restaurant swaps when not asking for another restaurant so order stays consolidated.
  eligible.sort((a, b) => {
    const sameRestBias =
      targetKind === 'different_restaurant'
        ? 0
        : (a.restaurant_id === sourceItem.restaurant_id ? -1 : 0) -
          (b.restaurant_id === sourceItem.restaurant_id ? -1 : 0);
    if (targetKind === 'less_spicy') {
      return (
        sameRestBias ||
        a.spice_level - b.spice_level ||
        b.rating - a.rating ||
        a.price_inr - b.price_inr ||
        a.id.localeCompare(b.id)
      );
    }
    if (targetKind === 'more_spicy') {
      return (
        sameRestBias ||
        b.spice_level - a.spice_level ||
        b.rating - a.rating ||
        a.price_inr - b.price_inr ||
        a.id.localeCompare(b.id)
      );
    }
    if (targetKind === 'cheaper') {
      return (
        a.price_inr - b.price_inr ||
        b.rating - a.rating ||
        (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999) ||
        a.id.localeCompare(b.id)
      );
    }
    if (targetKind === 'faster') {
      return (
        (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999) ||
        b.rating - a.rating ||
        a.price_inr - b.price_inr ||
        a.id.localeCompare(b.id)
      );
    }
    return (
      b.rating - a.rating ||
      a.price_inr - b.price_inr ||
      (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999) ||
      a.id.localeCompare(b.id)
    );
  });

  const chosen = eligible[0]!;
  let reason: string;
  switch (targetKind) {
    case 'less_spicy':
      reason = `milder (spice ${chosen.spice_level}/5 vs ${sourceSpiceLevel}/5)`;
      break;
    case 'more_spicy':
      reason = `spicier (spice ${chosen.spice_level}/5 vs ${sourceSpiceLevel}/5)`;
      break;
    case 'cheaper':
      reason = `₹${sourceItem.unit_price_inr - chosen.price_inr} cheaper (₹${chosen.price_inr} vs ₹${sourceItem.unit_price_inr})`;
      break;
    case 'faster':
      reason = `faster (~${chosen.estimated_eta_minutes}m vs ~${sourceEtaMinutes}m ETA)`;
      break;
    case 'different_restaurant':
      reason = `from another open restaurant (${chosen.restaurant_name})`;
      break;
    case 'different':
      reason = `different eligible dish (${chosen.rating.toFixed(1)}★, ₹${chosen.price_inr})`;
      break;
  }

  return { candidate: chosen, reason };
}

export interface RemoveItemIntent {
  reference: string;
  keepReference?: string;
}

/**
 * Recognizes explicit single-item removal, ordinal removal ("remove the second item"),
 * Hinglish ("yeh hata do"), and compound keep/remove ("keep the biryani but remove the starter").
 */
export function parseRemoveItemIntent(message: string): RemoveItemIntent | null {
  const trimmed = message.trim();
  const compound =
    /^(?:keep|leave)\s+(.+?),?\s+(?:but|and)\s+(?:remove|drop|delete|take off)\s+(.+?)[.!?]*$/i.exec(
      trimmed,
    );
  if (compound?.[1] && compound[2]) {
    return { keepReference: compound[1].trim(), reference: compound[2].trim() };
  }
  const removeEn =
    /^(?:please\s+|actually,?\s*)?(?:remove|delete|drop|take off)\s+(the\s+(?:first|1st|second|2nd|third|3rd|fourth|4th|last)(?:\s+(?:item|dish|one))?|that item|this item|it)[.!?]*$/i.exec(
      trimmed,
    );
  if (removeEn?.[1]) {
    return { reference: removeEn[1].trim() };
  }
  const removeHi = /^(yeh|ye|isko|is\s+item\s+ko)\s+hata\s*do[.!?]*$/i.exec(trimmed);
  if (removeHi) {
    return { reference: 'this item' };
  }
  return null;
}
