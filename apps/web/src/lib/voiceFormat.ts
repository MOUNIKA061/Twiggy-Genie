import {
  classifyApprovalUtterance,
  isUncertainApprovalHedge,
  type ApprovalUtteranceDecision,
  type GenieApprovalPreview,
  type GenieRecommendationItem,
  type OrderDto,
} from '@twiggy/shared';

export type VoiceLanguageOption = 'en-IN' | 'hi-IN';

export type VoiceApprovalDecision = ApprovalUtteranceDecision;

export type VoiceSessionState =
  | 'idle'
  | 'requesting_permission'
  | 'welcoming'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'executing'
  | 'speaking'
  | 'paused'
  | 'error'
  | 'ended';

/**
 * Local, time-aware, zero-LLM greeting for Genie Live voice sessions.
 * Uses only the already-available first name and never invokes profile fetches or LLMs.
 */
export function buildLocalVoiceWelcome(
  displayName?: string | null,
  options: { now?: Date; returning?: boolean } = {},
): string {
  const firstName = displayName?.trim().split(/\s+/)[0];
  if (!firstName) {
    return options.returning ? 'Welcome back! Shall we continue?' : 'Hi! How can I help you today?';
  }
  if (options.returning) {
    return `Welcome back, ${firstName}! Shall we continue?`;
  }
  const hour = (options.now ?? new Date()).getHours();
  if (hour < 12) return `Good morning, ${firstName}! How can I help you today?`;
  if (hour < 17) return `Good afternoon, ${firstName}! What would you like to order?`;
  return `Good evening, ${firstName}! How can I help you?`;
}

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
 * Generates a concise spoken summary for up to TWO choices in the EXACT same order
 * as the visual cards, never reading technical IDs or calling an extra LLM.
 */
export function buildConciseSpokenDiscoverySummary(
  items: ReadonlyArray<GenieRecommendationItem>,
  options: { preferenceAlert?: string | null } = {},
): string {
  if (items.length === 0) {
    return 'I could not find any matching eligible dishes right now.';
  }
  const two = items.slice(0, 2);
  const parts: string[] = [];
  if (options.preferenceAlert) {
    parts.push(formatTextForSpeech(options.preferenceAlert));
  }
  const first = two[0]!;
  parts.push(
    `I'd recommend ${formatTextForSpeech(first.dish_name)} for ${first.price_inr} rupees` +
      `, rated ${first.rating.toFixed(1)}` +
      `${first.estimated_eta_minutes ? `, arriving in about ${first.estimated_eta_minutes} minutes` : ''}.`,
  );
  if (two[1]) {
    const second = two[1];
    const diffParts: string[] = [];
    if (second.price_inr < first.price_inr) {
      diffParts.push(`saves ${first.price_inr - second.price_inr} rupees`);
    }
    if (
      second.estimated_eta_minutes !== null &&
      first.estimated_eta_minutes !== null &&
      second.estimated_eta_minutes < first.estimated_eta_minutes
    ) {
      diffParts.push(
        `arrives about ${first.estimated_eta_minutes - second.estimated_eta_minutes} minutes sooner`,
      );
    }
    if (second.rating > first.rating) {
      diffParts.push(`rated ${second.rating.toFixed(1)}`);
    }
    const diffSuffix = diffParts.length > 0 ? `, which ${diffParts.join(' and ')}` : '';
    parts.push(
      `There's also ${formatTextForSpeech(second.dish_name)} for ${second.price_inr} rupees${diffSuffix}.`,
    );
  }
  parts.push('Which one would you like?');
  return parts.join(' ');
}

export function buildSpokenOrderSummary(order: OrderDto): string {
  return `Your order from ${order.restaurant_name ?? 'the restaurant'} for ${order.total_inr} rupees is currently ${formatTextForSpeech(order.status)}, with an estimated delivery time of about ${order.estimated_delivery_minutes} minutes.`;
}

/**
 * Reads the complete order preview aloud before asking for confirmation:
 * every item + quantity, restaurant name, total, ETA, and explicit approval prompt.
 * Never speaks dish IDs, UUIDs, JSON, or Markdown.
 */
export function buildSpokenApprovalPreview(preview: GenieApprovalPreview): string {
  const itemParts = preview.items.map((item) => {
    const cleanName = formatTextForSpeech(item.name);
    return `${item.quantity} ${cleanName}`;
  });
  const itemsText =
    itemParts.length === 0
      ? 'your cart items'
      : itemParts.length === 1
        ? itemParts[0]!
        : `${itemParts.slice(0, -1).join(', ')} and ${itemParts[itemParts.length - 1]}`;
  const where = preview.restaurant_name
    ? `from ${formatTextForSpeech(preview.restaurant_name)}`
    : 'across your selected restaurants';
  const etaPart = preview.estimated_delivery_minutes
    ? `, arriving in about ${preview.estimated_delivery_minutes} minutes`
    : '';
  const summary = `Your order preview is ${itemsText} ${where}. The total is ${preview.total_inr} rupees${etaPart}.`;
  return preview.requires_high_value_approval && !preview.high_value_approved
    ? `${summary} Because this is above ${preview.high_value_threshold_inr} rupees, please approve it on screen first.`
    : `${summary} Say yes to confirm and place it, or tell me what to change.`;
}

export { isUncertainApprovalHedge };

/**
 * Delegates directly to the shared single-source-of-truth approval classifier
 * used identically by both text chat and Genie Live voice mode.
 */
export function classifyVoiceApprovalUtterance(
  transcript: string,
  confidence?: number,
): VoiceApprovalDecision {
  return classifyApprovalUtterance(transcript, confidence);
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
