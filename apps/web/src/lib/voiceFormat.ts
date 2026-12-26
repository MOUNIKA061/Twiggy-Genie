import type { GenieRecommendationItem, OrderDto } from '@twiggy/shared';

export type VoiceLanguageOption = 'en-IN' | 'hi-IN';

export type VoiceApprovalDecision = 'confirm' | 'decline' | 'ambiguous';

export type VoiceSessionState =
  | 'idle'
  | 'requesting_permission'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'executing'
  | 'speaking'
  | 'paused'
  | 'error'
  | 'ended';

/**
 * Strips Markdown, tables, JSON, UUIDs, and technical symbols so Genie never reads
 * raw markup aloud. Normalizes currency, ETAs, and ratings while keeping factual values exact.
 */
export function formatTextForSpeech(raw: string): string {
  if (!raw.trim()) return '';
  let text = raw;

  // Remove fenced code blocks and inline JSON payloads.
  text = text.replace(/```[\s\S]*?```/g, ' ');
  // Remove Markdown table separator lines and pipe syntax.
  text = text.replace(/^\s*\|?[\s:-]+\|[\s|:-]+\s*$/gm, ' ');
  text = text.replace(/\|/g, ', ');
  // Replace full UUIDs with short spoken reference.
  text = text.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    'your order',
  );
  // Replace internal dish/restaurant codes like (dish_id D0001) or [R046].
  text = text.replace(/\(?\bdish_id\s*[:=]?\s*D\d{4,}\)?/gi, '');
  text = text.replace(/\[\s*[RD]\d{3,}\s*\]/gi, '');
  text = text.replace(/#\b([0-9a-f]{8})\b/gi, 'order $1');

  // Normalize currency, ETA, ratings, symbols.
  text = text.replace(/₹\s*(\d+(?:\.\d+)?)/g, '$1 rupees');
  text = text.replace(/~\s*(\d+)\s*m(?:in(?:s|utes?)?)?\b/gi, 'about $1 minutes');
  text = text.replace(/\b(\d+)\s*m\s+ETA\b/gi, '$1 minutes delivery time');
  text = text.replace(/(\d(?:\.\d)?)\s*★/g, '$1 stars');
  text = text.replace(/\bETA\b/g, 'estimated delivery time');
  text = text.replace(/\bPLACED\b/g, 'placed');
  text = text.replace(/\bACCEPTED\b/g, 'accepted');
  text = text.replace(/\bPREPARING\b/g, 'being prepared');
  text = text.replace(/\bOUT_FOR_DELIVERY\b/g, 'out for delivery');
  text = text.replace(/\bDELIVERED\b/g, 'delivered');
  text = text.replace(/\bCANCELLED\b/g, 'cancelled');

  // Strip remaining Markdown formatting tokens.
  text = text.replace(/[*_`#>]+/g, '');
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  text = text.replace(/\s+/g, ' ').trim();

  return text;
}

/**
 * Generates a concise spoken summary from authoritative recommendation cards
 * without reading an entire table aloud or calling an extra LLM.
 */
export function buildConciseSpokenDiscoverySummary(
  items: ReadonlyArray<GenieRecommendationItem>,
): string {
  if (items.length === 0) {
    return 'I could not find any matching eligible dishes right now.';
  }
  const exact = items.filter((i) => !i.is_alternative);
  const alts = items.filter((i) => i.is_alternative);
  const list = exact.length > 0 ? exact : items;
  const restaurantCount = new Set(list.map((i) => i.restaurant_id)).size;

  const fastest = list.find((i) => i.is_fastest);
  const highest = list.find((i) => i.is_highest_rated);
  const cheapest = list.find((i) => i.is_cheapest);

  const parts: string[] = [
    `I found ${list.length} suitable ${list.length === 1 ? 'option' : 'options'} across ${restaurantCount} ${restaurantCount === 1 ? 'restaurant' : 'restaurants'}.`,
  ];

  if (fastest) {
    parts.push(
      `The fastest is ${fastest.dish_name} for ${fastest.price_inr} rupees${fastest.estimated_eta_minutes ? `, arriving in about ${fastest.estimated_eta_minutes} minutes` : ''}.`,
    );
  }
  if (highest && highest.dish_id !== fastest?.dish_id) {
    parts.push(
      `The highest-rated is ${highest.dish_name} at ${highest.rating.toFixed(1)} stars for ${highest.price_inr} rupees.`,
    );
  }
  if (cheapest && cheapest.dish_id !== fastest?.dish_id && cheapest.dish_id !== highest?.dish_id) {
    parts.push(`The lowest price is ${cheapest.dish_name} for ${cheapest.price_inr} rupees.`);
  }
  if (!fastest && !highest && !cheapest && list[0]) {
    const top = list[0];
    parts.push(
      `My top match is ${top.dish_name} from ${top.restaurant_name} for ${top.price_inr} rupees.`,
    );
  }
  if (alts.length > 0) {
    parts.push(
      `I also added ${alts.length} ${alts.length === 1 ? 'alternative' : 'alternatives'} on screen.`,
    );
  }

  parts.push('Which would you prefer?');
  return parts.join(' ');
}

export function buildSpokenOrderSummary(order: OrderDto): string {
  return `Your order from ${order.restaurant_name ?? 'the restaurant'} for ${order.total_inr} rupees is currently ${formatTextForSpeech(order.status)}, with an estimated delivery time of about ${order.estimated_delivery_minutes} minutes.`;
}

/**
 * Strictly classifies voice utterances during a pending checkout preview.
 * Only clear, unambiguous confirmations return 'confirm'.
 * Ambiguous speech ("maybe", "i think so", "what is the total") ALWAYS returns 'ambiguous'.
 */
export function classifyVoiceApprovalUtterance(
  transcript: string,
  confidence?: number,
): VoiceApprovalDecision {
  const clean = transcript.trim().toLowerCase();
  if (!clean) return 'ambiguous';

  // Reject low-confidence speech automatically when browser exposes confidence score.
  if (typeof confidence === 'number' && confidence > 0 && confidence < 0.65) {
    return 'ambiguous';
  }

  // Always check negation/decline/question FIRST so "don't confirm" never triggers 'confirm'.
  if (
    /\b(don't|dont|do not|never|no|not|cancel|stop|wait|hold|nahi|mat|abort|decline)\b/.test(
      clean,
    ) ||
    clean.includes('?') ||
    /\b(maybe|probably|think so|not sure|unsure|what is|how much|total|price)\b/.test(clean)
  ) {
    if (/\b(maybe|probably|think so|not sure|unsure|what is|how much|total|price)\b/.test(clean)) {
      return 'ambiguous';
    }
    return 'decline';
  }

  if (
    /^(yes,?\s*)?(confirm|place)(\s+(my|the|this))?\s+order(\s+now|\s+please)?[.!]*$/.test(clean) ||
    /^(yes,?\s*)?(go ahead and )?place it[.!]*$/.test(clean) ||
    /^(haan|ha),?\s*(order\s+)?confirm(\s+karo|\s+kar do)?[.!]*$/.test(clean)
  ) {
    return 'confirm';
  }

  return 'ambiguous';
}

/**
 * Splits a streaming buffer into completed sentences for prompt TTS playback
 * while leaving the trailing incomplete fragment buffered.
 */
export function splitCompletedSentences(buffer: string): {
  sentences: string[];
  remainder: string;
} {
  const sentences: string[] = [];
  let remainder = buffer;
  const re = /^([\s\S]*?[.!?])(?:\s+|$)/;
  let match: RegExpExecArray | null;
  while ((match = re.exec(remainder)) !== null) {
    const sent = match[1]?.trim();
    if (sent && sent.length >= 6) {
      sentences.push(sent);
    }
    remainder = remainder.slice(match[0].length);
  }
  return { sentences, remainder };
}
