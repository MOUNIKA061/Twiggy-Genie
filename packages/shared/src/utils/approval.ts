export type ApprovalUtteranceDecision = 'confirm' | 'decline' | 'ambiguous';

/**
 * Single source of truth for classifying explicit human confirmation utterances
 * in BOTH text chat and Genie Live voice mode while an order preview is actively
 * awaiting approval.
 *
 * Safety invariants:
 * - Recognizes ONLY clear standalone confirmations ("Yes", "Confirm", "Go ahead",
 *   "Place the order", "Yes, confirm my order", "Haan, confirm karo").
 * - Recognizes ONLY clear standalone declines ("No", "Cancel", "Cancel my order",
 *   "Don't confirm", "Nahi", "No thanks").
 * - Routes edits, instructions, and questions ("No, make it two", "Add a naan",
 *   "Not so spicy", "How much is delivery?") to 'ambiguous' so the agent handles
 *   them cleanly instead of accidentally confirming or discarding the preview.
 * - Rejects hedging ("maybe", "I think so") and low-confidence speech (< 0.65).
 */
export function classifyApprovalUtterance(
  input: string,
  confidence?: number,
): ApprovalUtteranceDecision {
  const clean = input.trim().toLowerCase();
  if (!clean) return 'ambiguous';

  if (typeof confidence === 'number' && confidence > 0 && confidence < 0.65) {
    return 'ambiguous';
  }

  // Questions and edits MUST never be treated as standalone confirm or decline.
  if (
    clean.includes('?') ||
    /\b(maybe|probably|think so|not sure|unsure|what is|how much|delivery|fee|eta|long|total|price|explain|check|hmm|uh|make it|change|update|swap|replace|add|remove|delete|spicy|mild|less|more|quantity|qty|naan|roti|rice|dosa|biryani|paneer|dessert)\b/.test(
      clean,
    )
  ) {
    return 'ambiguous';
  }

  // Strict standalone declines only (never swallow "no, make it two" or "not so spicy").
  if (
    /^(no|nope|nah|cancel|decline|abort|stop|wait|hold|hold on|nahi|mat karo|cancel karo)(,?\s+(please|thanks|thank you|for now|it|this|that|the order|my order|this order|order|wait|hold on))?[.!]*$/.test(
      clean,
    ) ||
    /^(don't|dont|do not|never)\s+(confirm|place|submit|approve|order)(\s+(it|this|that|my order|the order|this order|now|please))?[.!]*$/.test(
      clean,
    ) ||
    /^(no|nahi),?\s+(abhi\s+)?(don't|dont|do not|cancel|abort|stop|wait|hold|order\s+mat\s+karo|mat\s+karo)(\s+(it|this|that|confirm|place|my order|the order|karo|now|please))*[.!]*$/.test(
      clean,
    )
  ) {
    return 'decline';
  }

  // Strict standalone confirmations only.
  if (
    /^(yes|yeah|yep|yup|confirm|go ahead|place it|place the order|place my order|confirm it|confirm the order|confirm my order|approve|approve it|haan|ha)(,?\s+please)?[.!]*$/.test(
      clean,
    ) ||
    /^(yes|yeah|yep|ok|okay|sure|please),?\s*(please\s*)?(confirm|place|approve|go ahead)(\s+(and\s+place\s+it|my\s+order|the\s+order|this\s+order|it))?(\s+now|\s+please)?[.!]*$/.test(
      clean,
    ) ||
    /^(confirm|place|approve)(\s+(my|the|this))?\s+order(\s+now|\s+please)?[.!]*$/.test(clean) ||
    /^(haan|ha),?\s*(order\s+)?confirm(\s+karo|\s+kar do)?[.!]*$/.test(clean)
  ) {
    return 'confirm';
  }

  return 'ambiguous';
}

/**
 * Returns true when an ambiguous utterance during a pending preview is a pure
 * hedge/uncertain yes rather than an edit or question that the agent should answer.
 */
export function isUncertainApprovalHedge(input: string, confidence?: number): boolean {
  const clean = input.trim().toLowerCase();
  if (!clean) return true;
  if (typeof confidence === 'number' && confidence > 0 && confidence < 0.65) {
    return true;
  }
  return /^(maybe|probably|i think so|think so|not sure|unsure|hmm+|uh+|um+|perhaps|kind of|sort of|i guess)[.!?]*$/.test(
    clean,
  );
}
