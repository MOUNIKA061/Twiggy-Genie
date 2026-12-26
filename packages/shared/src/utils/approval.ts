export type ApprovalUtteranceDecision = 'confirm' | 'decline' | 'ambiguous';

/**
 * Single source of truth for classifying explicit human confirmation utterances
 * in BOTH text chat and Genie Live voice mode while an order preview is actively
 * awaiting approval.
 *
 * Safety invariants:
 * - Recognizes clear contextual confirmations ("Confirm", "Yes", "Go ahead",
 *   "Place the order", "Yes, place it", "Haan, confirm karo").
 * - Rejects negations ("don't confirm", "cancel", "nahi") as 'decline'.
 * - Rejects questions, hedging ("maybe", "I think so", "what is the total?"),
 *   and low-confidence speech (< 0.65 when exposed) as 'ambiguous'.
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

  if (
    /\b(maybe|probably|think so|not sure|unsure|what is|how much|total|price|explain|check|hmm|uh)\b/.test(
      clean,
    ) ||
    clean.includes('?')
  ) {
    return 'ambiguous';
  }

  if (
    /\b(don't|dont|do not|never|no|not|cancel|stop|wait|hold|nahi|mat|abort|decline)\b/.test(clean)
  ) {
    return 'decline';
  }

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
