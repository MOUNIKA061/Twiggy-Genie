import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  integerRupeesToPaise,
  MAX_ITEM_QUANTITY,
  paiseToRupees,
  type GenieStreamEvent,
  type GenieTurnMetrics,
  type OrderDto,
} from '@twiggy/shared';
import { stepCountIs, streamText, type LanguageModel } from 'ai';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { assertDishSafe } from '../guardrails/dietAllergen.js';
import { evaluateRestaurantAvailability } from '../guardrails/openingHours.js';
import {
  findDishById,
  findRestaurantById,
  listAllRestaurants,
} from '../repositories/catalog.repository.js';
import { findProfileByUserId } from '../repositories/profile.repository.js';
import {
  clearCart,
  getCart,
  removeCartItem,
  updateCartItemQty,
  addCartItem,
} from '../services/cart.service.js';
import { getRestaurantMenu, searchRestaurants } from '../services/catalog.service.js';
import {
  appendConversationMessage,
  getOrCreateConversation,
  getOwnedConversation,
} from '../services/conversation.service.js';
import { listOrders } from '../services/order.service.js';
import { computeRemainingEtaMinutes, isActiveOrderStatus } from '../simulator/orderLifecycle.js';
import {
  buildLocalRecallReply,
  isCapabilityQuestion,
  isCasualSmallTalk,
  isClearCartIntent,
  isConversationRecallQuery,
  isFinishOrderingIntent,
  parseNamedOrderRestaurant,
  parseRecommendationSelectionIntent,
  suggestMealPairing,
} from './intentRouter.js';
import { loadActivePendingApproval } from './approvalController.js';
import {
  buildBoundedModelHistory,
  computeRemainingOrderBudgetInr,
  extractActiveConstraints,
  extractLastRecommendations,
  extractLatestConfirmationId,
  formatActiveConstraintsSummary,
  formatRecommendationsSummary,
  isDuplicateTurnId,
  parseSpokenNumber,
} from './conversationState.js';
import { classifyAiProviderError, extractRetryAfterMs } from './errors.js';
import { inferExplicitCuisine, resolveMealContext } from './mealContext.js';
import { createGenieMcpSession, type GenieMcpSession } from './mcpClient.js';
import { estimateModelCostUsd } from './model.js';
import {
  isFailoverEligibleErrorCode,
  markProviderCooldown,
  resolveOrderedAiProviders,
  type AiProviderId,
  type ResolvedAiProvider,
} from './providers.js';
import {
  extractPreferenceMemory,
  formatPreferenceMemorySummary,
  isPreferenceMemoryQuery,
} from './preferenceMemory.js';
import {
  classifyConflictReply,
  detectSoftPreferenceConflict,
  extractAcknowledgedConflictTopics,
  extractPendingPreferenceConflict,
} from './preferenceConflicts.js';
import {
  classifyProfileConfirmReply,
  extractPendingProfileUpdate,
  formatProfilePreferencesSummary,
  isHardConstraintEditAttempt,
  isShowPreferencesQuery,
  parsePermanentProfileUpdateIntent,
} from './profileIntent.js';
import { updateOwnProfile } from '../services/profile.service.js';
import {
  parseDescriptiveTarget,
  parseDishSubstitutionIntent,
  parseRemoveItemIntent,
  resolveCartSourceItem,
  resolveExplicitReplacementId,
  selectDescriptiveReplacement,
  type DishSubstitutionIntent,
} from './substitution.js';
import type { CandidateDish } from './discovery.js';
import { buildGenieSystemPrompt } from './systemPrompt.js';
import {
  buildGenieTools,
  type GenieToolScope,
  type ToolAdapterResultState,
} from './toolAdapter.js';

export interface RunGenieTurnOptions {
  env: EnvConfig;
  adminClient: SupabaseClient;
  userId: string;
  conversationId?: string;
  turnId?: string;
  userMessage: string;
  logger: Logger;
  emit: (event: GenieStreamEvent) => void;
  abortSignal?: AbortSignal;
  /** Optional dependency injections for deterministic CI tests & controlled benchmarks. */
  modelOverride?: LanguageModel;
  modelNameOverride?: string;
  providersOverride?: ResolvedAiProvider[];
  preferredProvider?: AiProviderId;
  mcpEndpointUrl?: string;
  createMcpSession?: () => Promise<GenieMcpSession>;
  now?: () => Date;
}

export interface QuantityEditIntent {
  mode: 'set' | 'increment' | 'decrement';
  value: number;
  explicitDishId?: string;
}

export { parseDishSubstitutionIntent, type DishSubstitutionIntent };

/**
 * Deterministically distinguishes absolute quantity edits ("make it two",
 * "change quantity to 2", "reduce it to one", "isko do kar do") from relative deltas
 * ("add two more", "ek aur add karo", "remove one"). Prevents small LLMs from calling
 * add_to_cart instead of update_cart_item and corrupting cart quantities.
 */
export function resolveQuantityEditIntent(message: string): QuantityEditIntent | null {
  const m = message.trim().toLowerCase();
  const dishMatch = /\b(D\d{4,})\b/i.exec(message);
  const explicitDishId = dishMatch?.[1]?.toUpperCase();

  const incMatch =
    /\badd\s+(\d+|one|ek|two|do|three|teen|four|five)\s+more\b|\b(\d+|one|ek|two|do|three|teen)\s+aur\s+(?:add\s+karo|daal\s*do|de\s*do)\b/.exec(
      m,
    );
  const incTok = incMatch?.[1] ?? incMatch?.[2];
  if (incTok) {
    const val = parseSpokenNumber(incTok);
    if (val !== null && val >= 1) {
      return { mode: 'increment', value: val, ...(explicitDishId ? { explicitDishId } : {}) };
    }
  }

  const decMatch =
    /\b(?:remove|take off|minus)\s+(\d+|one|ek|two|do|three|teen)\b|\b(\d+|one|ek|two|do)\s+less\b/.exec(
      m,
    );
  const decTok = decMatch?.[1] ?? decMatch?.[2];
  if (decTok && !/\bthis item\b|\bthat item\b/.test(m)) {
    const val = parseSpokenNumber(decTok);
    if (val !== null && val >= 1) {
      return { mode: 'decrement', value: val, ...(explicitDishId ? { explicitDishId } : {}) };
    }
  }

  const setMatch =
    /^(?:actually,?\s*|no,?\s*|please\s*)?(?:make\s+(?:it|the\s+quantity|quantity|d\d{4,}\s+quantity)|reduce\s+(?:it|the\s+quantity|quantity)\s+to|(?:change|set|update)\s+(?:the\s+|d\d{4,}\s+)?(?:quantity|qty)\s+(?:back\s+)?to|just)\s+(\d+|one|ek|two|do|three|teen|four|char|five|paanch)(?:\s+in\s+my\s+cart|\s+please)?[.!]*$/i.exec(
      m,
    );
  const hiSetMatch =
    /^(?:isko|ye|yeh|ise)\s+(\d+|one|ek|two|do|three|teen|four|char|five|paanch)\s+kar\s*(?:do|de)[.!]*$/i.exec(
      m,
    );
  const setTok = setMatch?.[1] ?? hiSetMatch?.[1];
  if (setTok) {
    const val = parseSpokenNumber(setTok);
    if (val !== null && val >= 1 && val <= MAX_ITEM_QUANTITY) {
      return { mode: 'set', value: val, ...(explicitDishId ? { explicitDishId } : {}) };
    }
  }

  return null;
}

function extractTokenCount(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw && typeof raw === 'object' && 'total' in raw) {
    const total = (raw as { total?: unknown }).total;
    if (typeof total === 'number' && Number.isFinite(total)) return total;
  }
  return null;
}

function isSimpleGreeting(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(hi|hello|hey|hey genie|hi genie|hello genie|namaste|good morning|good afternoon|good evening|yo|sup)[.!?]*$/.test(
    m,
  );
}

function isSimpleOrderTrackingQuery(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(where is my order|track my order|track order|order status|status of my order|check my order|is my order delivered|has my food been delivered|how long until it arrives|what is my eta|what is my estimated delivery time|eta of my order|mera order kahan hai|order kahan hai|show my orders|list my orders|my order history|recent orders|show my recent orders)\??[.!]*$/.test(
    m,
  );
}

function isSimpleViewCartQuery(message: string): boolean {
  const m = message.trim().toLowerCase();
  return /^(show my cart|view cart|view my cart|my cart|check my cart|check my current cart|what is in my cart|what's in my cart|what is my cart total|cart total|mera cart dikhao)\??[.!]*$/.test(
    m,
  );
}

export function isNegatedCancelRequest(message: string): boolean {
  const m = message.trim().toLowerCase();
  return (
    /\b(don't|dont|do not|never|no|not|mat|nahi|stop)\b[\s\w]{0,20}\bcancel\b|\bcancel\s+(mat|nahi|no)\b/.test(
      m,
    ) ||
    /\b(nahi|no),?\s*(abhi\s+)?(order|place)\s+mat\s+karo\b|\b(don't|dont|do not)\s+(place|submit|confirm)\s+(my\s+|the\s+|this\s+)?order\b|\border\s+mat\s+karo\b/.test(
      m,
    )
  );
}

export function classifyToolScope(message: string): GenieToolScope {
  const m = message.trim().toLowerCase();
  const isPrefDiscovery = isPreferenceMemoryQuery(message);
  const isOrderManagement =
    /\b(track|cancel|delivered|reorder|previous|yesterday|last meal|history|eta|order status|where is my order|my orders|recent orders)\b/.test(
      m,
    );
  const isOrderingFoodPhrase =
    /\border\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an|some|me|from)\b/.test(
      m,
    );
  const mentionsOrder =
    isOrderManagement || (/\b(order|orders)\b/.test(m) && !isOrderingFoodPhrase);
  const mentionsCartMutation =
    /\b(add|cart|make it|quantity|update|remove|delete|clear|preview|checkout|place|buy|isko|hata)\b/.test(
      m,
    ) || isOrderingFoodPhrase;
  const looksLikeSearch =
    inferExplicitCuisine(message) !== null ||
    /\b(show|find|suggest|recommend|search|cheaper|fastest|best|highest|rated|spicy|mild|veg|vegetarian|jain|lunch|dinner|breakfast|snack|dessert|sweet|mithai|drink|beverage|eat|hungry|tired|comforting|light|celebrate|surprise|under|below|i want|feel like|craving|chahiye|karo|dikhao|please)\b/.test(
      m,
    ) ||
    /^get me (?:a |an |some )?(?!d\d{4,})[a-z\s]+$/.test(m);

  // Preference-memory + recommendation queries need both order history and discover_dishes.
  if (isPrefDiscovery) {
    return 'full';
  }
  // Explicit "Get me Masala Dosa from R001 and prepare a preview" or "order 10 paneer biryanis" stays full scope.
  if (isOrderManagement && !mentionsCartMutation) {
    return 'order';
  }
  if (looksLikeSearch && !mentionsOrder && !mentionsCartMutation) {
    return 'discovery';
  }
  if (mentionsOrder && !looksLikeSearch && !mentionsCartMutation) {
    return 'order';
  }
  return 'full';
}

function formatRecentOrdersSummary(orders: ReadonlyArray<OrderDto>): string {
  if (orders.length === 0) return 'none';
  return orders
    .slice(0, 5)
    .map(
      (o) =>
        `order_id=${o.id}, status=${o.status}, restaurant=${o.restaurant_name ?? o.restaurant_id}, total=₹${o.total_inr}, cancellable=${o.status === 'PLACED' || o.status === 'ACCEPTED'}`,
    )
    .join('; ');
}

export async function runGenieTurn(options: RunGenieTurnOptions): Promise<void> {
  const { env, adminClient, userId, userMessage, logger, emit } = options;
  const nowFn = options.now ?? (() => new Date());
  const turnStart = performance.now();
  const lifecycleOpts = {
    mode: env.ORDER_SIM_MODE,
    timeMultiplier: env.ORDER_SIM_TIME_MULTIPLIER,
  };

  // Resolve candidate providers early so missing AI config returns 503 before streaming.
  const providers: ResolvedAiProvider[] = options.providersOverride
    ? options.providersOverride
    : options.modelOverride
      ? [
          {
            provider: options.preferredProvider ?? 'gemini',
            model: options.modelOverride,
            modelName: options.modelNameOverride ?? 'mock-model',
          },
        ]
      : resolveOrderedAiProviders(env, nowFn().getTime(), options.preferredProvider);

  // Resolve/create conversation owned by authenticated user.
  const conversation = await getOrCreateConversation(
    adminClient,
    userId,
    options.conversationId,
    userMessage,
  );
  emit({ type: 'conversation', conversationId: conversation.id, title: conversation.title });

  // Load conversation history early if turnId is provided for strict backend deduplication.
  const userMeta = options.turnId ? { turn_id: options.turnId } : {};

  // Instant 0-token / 0-MCP / 0-profile-cart-order fast path for greetings.
  if (isSimpleGreeting(userMessage)) {
    await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'user', content: userMessage, metadata: userMeta },
      nowFn(),
    );
    const replyText =
      'Hi! I’m Genie. Tell me what you’re in the mood for, or ask about your cart or orders.';
    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: 0,
      tool_call_count: 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-greeting',
      pricing_note:
        'Deterministic greeting fast path (zero LLM tokens, zero MCP/profile/cart/order calls).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  // Instant 0-token / 0-MCP fast path for casual small talk ("thanks", "ok", "bye").
  if (isCasualSmallTalk(userMessage)) {
    await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'user', content: userMessage, metadata: userMeta },
      nowFn(),
    );
    const lower = userMessage.trim().toLowerCase();
    const replyText = /\b(bye|goodbye|see you)\b/.test(lower)
      ? 'Take care! Come back anytime you’re hungry.'
      : /\b(thanks|thank you|thx|shukriya|dhanyavad)\b/.test(lower)
        ? 'You’re welcome! Let me know whenever you need anything else.'
        : 'Got it! Just tell me what you’d like to do next.';
    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: 0,
      tool_call_count: 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-casual',
      pricing_note: 'Deterministic casual reply fast path (zero LLM/MCP/DB lookup calls).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  const isUnspecifiedCraving = /^(?:something nice|(?:i )?don['’]t know what to eat)[.!?]*$/i.test(
    userMessage.trim(),
  );
  // A broad craving needs one useful question before catalogue access.
  if (isUnspecifiedCraving || isCapabilityQuestion(userMessage)) {
    await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'user', content: userMessage, metadata: userMeta },
      nowFn(),
    );
    const replyText = isUnspecifiedCraving
      ? 'Are you in the mood for a full meal, a snack, or something sweet?'
      : 'I can find dishes matching your diet, allergies, budget, and delivery time, manage your cart (including swaps and quantity edits), prepare checkout previews for your explicit confirmation, and track or cancel eligible orders.';
    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: 0,
      tool_call_count: 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: isUnspecifiedCraving ? 'deterministic-clarification' : 'deterministic-capability',
      pricing_note: 'Deterministic reply fast path (zero LLM/MCP/profile/cart calls).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  // Instant 0-token conversation recall ("what did you just recommend?", "what was the second option?").
  if (isConversationRecallQuery(userMessage)) {
    const detail = await getOwnedConversation(adminClient, userId, conversation.id);
    const lastRecs = extractLastRecommendations(detail.messages);
    const lastUser = [...detail.messages].reverse().find((m) => m.role === 'user')?.content ?? null;
    await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'user', content: userMessage, metadata: userMeta },
      nowFn(),
    );
    const replyText = buildLocalRecallReply(lastRecs, lastUser, userMessage);
    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: 0,
      tool_call_count: 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-recall',
      pricing_note:
        'Deterministic conversation-recall fast path (zero LLM/MCP/profile/cart/order calls).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  // Deterministic clear-cart fast path (zero LLM tokens, authoritative shared service).
  if (isClearCartIntent(userMessage)) {
    emit({ type: 'progress', message: 'Clearing your cart…' });
    const callId = randomUUID();
    const t0 = performance.now();
    emit({
      type: 'tool_start',
      callId,
      toolName: 'clear_cart',
      label: 'Clearing cart',
      args: { confirm_clear: true },
    });
    const [, clearedCart] = await Promise.all([
      appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        { role: 'user', content: userMessage, metadata: userMeta },
        nowFn(),
      ),
      clearCart(adminClient, userId),
    ]);
    emit({ type: 'cart_updated', cart: clearedCart });
    const toolDur = Math.round((performance.now() - t0) * 100) / 100;
    emit({
      type: 'tool_result',
      callId,
      toolName: 'clear_cart',
      label: 'Clearing cart',
      ok: true,
      durationMs: toolDur,
      summary: 'Cart cleared.',
    });
    const replyText =
      'Done — I cleared your cart. Tell me whenever you want to find something new!';
    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: toolDur,
      tool_call_count: 1,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-clear-cart',
      pricing_note: 'Deterministic clear-cart fast path (zero LLM tokens used).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  // Deterministic safety guard for negated cancellation / negated ordering
  // ("don't cancel my order", "cancel mat", "nahi, abhi order mat karo").
  if (isNegatedCancelRequest(userMessage)) {
    emit({ type: 'progress', message: 'Confirming no action requested…' });
    await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'user', content: userMessage, metadata: userMeta },
      nowFn(),
    );
    const isOrderNeg =
      /\border\b/.test(userMessage.toLowerCase()) && !/\bcancel\b/.test(userMessage.toLowerCase());
    const replyText = isOrderNeg
      ? 'Understood — I have **not** placed any order. Your cart remains unchanged.'
      : 'Understood — I have **not** cancelled any order. Everything remains as is.';
    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: 0,
      tool_call_count: 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-safety-guard',
      pricing_note: 'Deterministic negated-cancel safety guard (zero LLM tokens used).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  // Deterministic P0 quantity semantics fast path ("make it two", "add two more", "remove one").
  const qtyIntent = resolveQuantityEditIntent(userMessage);
  if (qtyIntent) {
    emit({ type: 'progress', message: 'Updating item quantity…' });
    const callId = randomUUID();
    const t0 = performance.now();
    const [, cartBefore] = await Promise.all([
      appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        { role: 'user', content: userMessage, metadata: userMeta },
        nowFn(),
      ),
      getCart(adminClient, userId, nowFn()),
    ]);

    let replyText: string;
    let toolOk = true;
    let usedTool: string;

    if (cartBefore.items.length === 0) {
      toolOk = false;
      replyText = 'Your cart is empty right now — what would you like to add?';
    } else {
      const target = qtyIntent.explicitDishId
        ? cartBefore.items.find((i) => i.dish_id === qtyIntent.explicitDishId)
        : cartBefore.items.length === 1
          ? cartBefore.items[0]
          : undefined;

      if (!target) {
        toolOk = false;
        const names = cartBefore.items.map((i) => i.name).join(' or ');
        replyText = `You have multiple items in your cart — would you like to update ${names}?`;
      } else {
        const nextQty =
          qtyIntent.mode === 'set'
            ? qtyIntent.value
            : qtyIntent.mode === 'increment'
              ? target.quantity + qtyIntent.value
              : target.quantity - qtyIntent.value;

        usedTool = nextQty <= 0 ? 'remove_from_cart' : 'update_cart_item';
        emit({
          type: 'tool_start',
          callId,
          toolName: usedTool,
          label: nextQty <= 0 ? 'Removing item from cart' : 'Updating item quantity',
          args: { dish_id: target.dish_id, ...(nextQty > 0 ? { quantity: nextQty } : {}) },
        });

        try {
          const updatedCart =
            nextQty <= 0
              ? await removeCartItem(adminClient, userId, target.dish_id, nowFn())
              : await updateCartItemQty(
                  adminClient,
                  userId,
                  target.dish_id,
                  { quantity: Math.min(MAX_ITEM_QUANTITY, nextQty) },
                  nowFn(),
                );
          emit({ type: 'cart_updated', cart: updatedCart });
          const dur = Math.round((performance.now() - t0) * 100) / 100;
          emit({
            type: 'tool_result',
            callId,
            toolName: usedTool,
            label: nextQty <= 0 ? 'Removing item from cart' : 'Updating item quantity',
            ok: true,
            durationMs: dur,
            summary: `Cart updated (${updatedCart.item_count} item(s), ₹${updatedCart.total_inr}).`,
          });
          replyText =
            nextQty <= 0
              ? `Removed **${target.name}** from your cart.`
              : `Updated **${target.name}** quantity to **${nextQty}**. Your cart total is **₹${updatedCart.total_inr}**.`;
        } catch (err) {
          toolOk = false;
          const msg = err instanceof Error ? err.message : 'Could not update cart item.';
          const dur = Math.round((performance.now() - t0) * 100) / 100;
          emit({
            type: 'tool_result',
            callId,
            toolName: usedTool,
            label: 'Updating item quantity',
            ok: false,
            durationMs: dur,
            summary: msg,
          });
          replyText = msg;
        }
      }
    }

    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: toolOk ? Math.round((performance.now() - t0) * 100) / 100 : 0,
      tool_call_count: toolOk ? 1 : 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-quantity-updater',
      pricing_note: 'Deterministic quantity update fast path (zero LLM tokens used).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  // Deterministic cart removal ("remove the second item", "yeh hata do",
  // "keep the biryani but remove the starter").
  const removeIntent = parseRemoveItemIntent(userMessage);
  if (removeIntent) {
    emit({ type: 'progress', message: 'Updating your cart…' });
    const callId = randomUUID();
    const t0 = performance.now();
    const [, cartBefore] = await Promise.all([
      appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        { role: 'user', content: userMessage, metadata: userMeta },
        nowFn(),
      ),
      getCart(adminClient, userId, nowFn()),
    ]);

    let replyText: string;
    let toolOk = false;
    const resolution = resolveCartSourceItem(removeIntent.reference, cartBefore.items);

    if (cartBefore.items.length === 0) {
      replyText = 'Your cart is currently empty, so there is nothing to remove.';
    } else if (resolution.status === 'ambiguous') {
      const names = resolution.candidates.map((i) => i.name).join(', ');
      replyText = `Multiple items match (${names}). Which one should I remove?`;
    } else if (resolution.status === 'not_found') {
      replyText = `I could not find **${removeIntent.reference}** in your cart. Your cart remains unchanged.`;
    } else {
      const target = resolution.item;
      emit({
        type: 'tool_start',
        callId,
        toolName: 'remove_from_cart',
        label: 'Removing item from cart',
        args: { dish_id: target.dish_id },
      });
      try {
        const updatedCart = await removeCartItem(adminClient, userId, target.dish_id, nowFn());
        emit({ type: 'cart_updated', cart: updatedCart });
        toolOk = true;
        const dur = Math.round((performance.now() - t0) * 100) / 100;
        emit({
          type: 'tool_result',
          callId,
          toolName: 'remove_from_cart',
          label: 'Removing item from cart',
          ok: true,
          durationMs: dur,
          summary: `Removed ${target.name}. Cart has ${updatedCart.item_count} item(s).`,
        });
        replyText =
          updatedCart.items.length === 0
            ? `Removed **${target.name}**. Your cart is now empty.`
            : `Removed **${target.name}**${removeIntent.keepReference ? ` and kept your remaining item(s)` : ''}. Your cart total is **₹${updatedCart.total_inr}**.`;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not remove that item.';
        replyText = msg;
        emit({
          type: 'tool_result',
          callId,
          toolName: 'remove_from_cart',
          label: 'Removing item from cart',
          ok: false,
          durationMs: Math.round((performance.now() - t0) * 100) / 100,
          summary: msg,
        });
      }
    }

    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: toolOk ? Math.round((performance.now() - t0) * 100) / 100 : 0,
      tool_call_count: toolOk ? 1 : 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-cart-remover',
      pricing_note: 'Deterministic cart removal fast path (zero LLM tokens used).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  // Deterministic multi-turn substitution (supports BOTH explicit IDs/recommendations
  // AND descriptive targets like "something less spicy", "something cheaper",
  // "faster", "another restaurant").
  //
  // Safety guarantee (NOT DB-atomic — compensating rollback explicitly audited):
  // 1) Resolve source cart item (stripping articles/fillers; ask 1 question if ambiguous).
  // 2) Pre-validate replacement dish safety, availability, qty limits, strict descriptive
  //    predicate (e.g., strictly lower spice / strictly lower price), and INTENDED FINAL
  //    cart total (never penalising the temporary source+replacement combined sum).
  // 3) Add replacement first (never risk losing the original item if add fails).
  // 4) Remove original; if removal fails, run compensating rollback and disclose if rollback fails.
  // 5) If neither explicit nor descriptive target is recognized, DO NOT swallow the turn —
  //    fall through cleanly to the LLM tool flow.
  const substitution = parseDishSubstitutionIntent(userMessage);
  if (substitution) {
    const [cartBefore, detail, profile] = await Promise.all([
      getCart(adminClient, userId, nowFn()),
      getOwnedConversation(adminClient, userId, conversation.id),
      findProfileByUserId(adminClient, userId),
    ]);
    const sourceResolution = resolveCartSourceItem(substitution.from, cartBefore.items);
    const activeConstraints = extractActiveConstraints(detail.messages, userMessage);
    const explicitReplacementId = resolveExplicitReplacementId(
      substitution.to,
      extractLastRecommendations(detail.messages),
    );
    const descriptiveKind = explicitReplacementId ? null : parseDescriptiveTarget(substitution.to);

    // Only intercept when we can handle the intent deterministically (exact target,
    // recognized descriptive constraint, or genuine cart ambiguity). Otherwise fall through to LLM.
    if (
      sourceResolution.status === 'ambiguous' ||
      explicitReplacementId !== null ||
      descriptiveKind !== null
    ) {
      emit({ type: 'progress', message: 'Comparing available options for your swap…' });
      const callId = randomUUID();
      const t0 = performance.now();
      await appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        { role: 'user', content: userMessage, metadata: userMeta },
        nowFn(),
      );

      let replyText = 'I could not complete the swap, so your cart remains unchanged.';
      let toolOk = false;
      let swapReasonSuffix = '';
      let replacementId: string | null = explicitReplacementId;

      if (cartBefore.items.length === 0) {
        replyText = 'Your cart is currently empty, so there is no dish to replace.';
      } else if (sourceResolution.status === 'ambiguous') {
        const names = sourceResolution.candidates.map((i) => i.name).join(', ');
        replyText = `Multiple items in your cart match (${names}). Which one would you like to replace?`;
      } else if (sourceResolution.status === 'not_found') {
        replyText = `I could not find **${substitution.from}** in your cart. Your cart remains unchanged.`;
      } else {
        const source = sourceResolution.item;

        // Live catalogue discovery for descriptive substitution targets.
        if (!replacementId && descriptiveKind !== null) {
          const sourceRestId = source.restaurant_id ?? cartBefore.restaurant?.id ?? '';
          const sourceDishRow = await findDishById(adminClient, source.dish_id);
          const sourceRestRow = sourceRestId
            ? await findRestaurantById(adminClient, sourceRestId)
            : null;
          const searchCity = profile?.city ?? sourceRestRow?.city;
          const searchRes = await searchRestaurants(
            adminClient,
            {
              ...(searchCity ? { city: searchCity } : {}),
              open_now: true,
              page: 1,
              limit: 8,
              sort: 'rating_desc',
            },
            profile
              ? {
                  diet: profile.diet,
                  allergens: profile.allergens,
                  latitude: profile.latitude,
                  longitude: profile.longitude,
                }
              : {},
            nowFn(),
          );
          const targetRestIds = new Set<string>(
            descriptiveKind === 'different_restaurant' || !sourceRestId ? [] : [sourceRestId],
          );
          for (const r of searchRes.restaurants) {
            if (descriptiveKind === 'different_restaurant' && r.id === source.restaurant_id) {
              continue;
            }
            if (targetRestIds.size >= 5) break;
            targetRestIds.add(r.id);
          }
          const menuResults = await Promise.all(
            [...targetRestIds].map((restId) =>
              getRestaurantMenu(
                adminClient,
                restId,
                { available_only: true },
                profile
                  ? {
                      diet: profile.diet,
                      allergens: profile.allergens,
                      latitude: profile.latitude,
                      longitude: profile.longitude,
                    }
                  : {},
                nowFn(),
              ).catch(() => null),
            ),
          );
          const candidates: CandidateDish[] = [];
          let sourceEta: number | null = null;
          for (const m of menuResults) {
            if (!m) continue;
            for (const d of m.dishes) {
              if (d.id === source.dish_id) {
                sourceEta = d.estimated_eta_minutes;
              }
              candidates.push({
                id: d.id,
                name: d.name,
                price_inr: d.price_inr,
                veg_type: d.veg_type,
                jain_friendly: d.jain_friendly,
                spice_level: d.spice_level,
                allergens: d.allergens,
                rating: d.rating,
                is_available: d.is_available,
                estimated_eta_minutes: d.estimated_eta_minutes,
                restaurant_id: m.restaurant.id,
                restaurant_name: m.restaurant.name,
                cuisine: m.restaurant.cuisine,
                city: m.restaurant.city,
              });
            }
          }
          const picked = selectDescriptiveReplacement({
            sourceItem: source,
            sourceSpiceLevel: sourceDishRow?.spice_level ?? 3,
            sourceEtaMinutes: sourceEta,
            targetKind: descriptiveKind,
            candidates,
            cart: cartBefore,
            diet: profile?.diet ?? null,
            allergens: profile?.allergens ?? [],
            ...(activeConstraints.maxBudgetInr !== undefined
              ? { activeBudgetInr: activeConstraints.maxBudgetInr }
              : {}),
            multiRestaurantEnabled: env.MULTI_RESTAURANT_CART,
          });
          if (!picked) {
            replyText = `I kept **${source.name}** in your cart because no ${descriptiveKind.replace('_', ' ')} eligible dish currently satisfies your dietary, allergen, availability, and budget constraints.`;
          } else {
            replacementId = picked.candidate.id;
            swapReasonSuffix = ` (${picked.reason})`;
          }
        }

        if (replacementId === source.dish_id) {
          replyText = `**${source.name}** is already in your cart.`;
        } else if (replacementId) {
          emit({
            type: 'tool_start',
            callId,
            toolName: 'substitute_cart_item',
            label: 'Swapping cart item',
            args: {
              remove_dish_id: source.dish_id,
              add_dish_id: replacementId,
              quantity: source.quantity,
            },
          });
          let addedReplacement = false;
          const existingReplacement = cartBefore.items.find((i) => i.dish_id === replacementId);
          const priorReplacementQty = existingReplacement?.quantity ?? 0;

          try {
            const replacementDish = await findDishById(adminClient, replacementId);
            if (!replacementDish) {
              throw new Error(`Replacement dish ${replacementId} was not found.`);
            }
            const replacementRest = await findRestaurantById(
              adminClient,
              replacementDish.restaurant_id,
            );
            if (!replacementRest) {
              throw new Error('Replacement restaurant was not found.');
            }
            const availability = evaluateRestaurantAvailability(replacementRest, nowFn());
            if (!availability.currentlyOpen) {
              throw new Error(
                `${replacementRest.name} is currently closed: ${availability.reason}`,
              );
            }
            assertDishSafe(replacementDish, {
              diet: profile?.diet ?? null,
              allergens: profile?.allergens ?? [],
            });

            if (
              !env.MULTI_RESTAURANT_CART &&
              cartBefore.items.some(
                (i) =>
                  i.dish_id !== source.dish_id && i.restaurant_id !== replacementDish.restaurant_id,
              )
            ) {
              throw new Error(
                'Your cart currently contains items from another restaurant. Enable multi-restaurant ordering or replace the cart explicitly.',
              );
            }

            const intendedReplacementQty = priorReplacementQty + source.quantity;
            if (intendedReplacementQty > MAX_ITEM_QUANTITY) {
              throw new Error(
                `Replacement quantity would exceed the maximum of ${MAX_ITEM_QUANTITY}.`,
              );
            }

            // Validate INTENDED FINAL cart total against explicit active budget constraint.
            const finalTotalPaise =
              cartBefore.subtotal_paise -
              source.line_total_paise +
              replacementDish.price_paise * source.quantity +
              cartBefore.delivery_fee_paise -
              cartBefore.discount_paise;
            if (activeConstraints.maxBudgetInr !== undefined) {
              const maxBudgetPaise = integerRupeesToPaise(activeConstraints.maxBudgetInr);
              if (finalTotalPaise > maxBudgetPaise) {
                throw new Error(
                  `Swapping to ${replacementDish.name} would bring your final cart total to ₹${paiseToRupees(finalTotalPaise)}, which exceeds your ₹${activeConstraints.maxBudgetInr} budget. Your original item remains unchanged.`,
                );
              }
            }

            // Step 1: Add replacement first (never risk losing original if add fails).
            await addCartItem(
              adminClient,
              userId,
              { dish_id: replacementId, quantity: source.quantity },
              nowFn(),
              { multiRestaurantEnabled: env.MULTI_RESTAURANT_CART },
            );
            addedReplacement = true;

            // Step 2: Remove original dish.
            const updatedCart = await removeCartItem(adminClient, userId, source.dish_id, nowFn());
            emit({ type: 'cart_updated', cart: updatedCart });
            toolOk = true;
            const replacement = updatedCart.items.find((item) => item.dish_id === replacementId);
            replyText = `Replaced **${source.name}** with **${replacement?.name ?? replacementDish.name}**${swapReasonSuffix}. Your cart total is **₹${updatedCart.total_inr}**.`;
            emit({
              type: 'tool_result',
              callId,
              toolName: 'substitute_cart_item',
              label: 'Swapping cart item',
              ok: true,
              durationMs: Math.round((performance.now() - t0) * 100) / 100,
              summary: `Cart updated (${updatedCart.item_count} item(s), ₹${updatedCart.total_inr}).`,
            });
          } catch (err) {
            let rollbackFailed = false;
            if (addedReplacement) {
              try {
                if (priorReplacementQty > 0) {
                  await updateCartItemQty(
                    adminClient,
                    userId,
                    replacementId,
                    { quantity: priorReplacementQty },
                    nowFn(),
                  );
                } else {
                  await removeCartItem(adminClient, userId, replacementId, nowFn());
                }
                const restored = await getCart(adminClient, userId, nowFn());
                emit({ type: 'cart_updated', cart: restored });
              } catch (rollbackErr) {
                rollbackFailed = true;
                logger.error(
                  {
                    userId,
                    replacementId,
                    sourceDishId: source.dish_id,
                    err: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
                  },
                  'Compensating rollback failed during dish substitution — manual cart review required',
                );
              }
            }
            const message =
              err instanceof Error ? err.message : 'Could not complete this dish swap.';
            replyText = rollbackFailed
              ? `The swap failed and automatic cart rollback also failed (${message}). Please review your cart before checking out.`
              : `I could not complete the swap, so your original item was kept in your cart. ${message}`;
            emit({
              type: 'tool_result',
              callId,
              toolName: 'substitute_cart_item',
              label: 'Swapping cart item',
              ok: false,
              durationMs: Math.round((performance.now() - t0) * 100) / 100,
              summary: rollbackFailed ? `Swap and rollback failed: ${message}` : message,
            });
          }
        }
      }

      emit({ type: 'text_delta', delta: replyText });
      const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
      const metrics: GenieTurnMetrics = {
        ttft_ms: totalMs,
        total_ms: totalMs,
        model_duration_ms: 0,
        tool_duration_ms: toolOk ? Math.round((performance.now() - t0) * 100) / 100 : 0,
        tool_call_count: toolOk ? 2 : 0,
        step_count: 0,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: 0,
        provider: 'fast_path',
        fallback_used: false,
        model: 'deterministic-cart-substitution',
        pricing_note:
          'Deterministic add-then-remove cart substitution with compensating rollback (not DB-atomic; zero LLM tokens used).',
      };
      const saved = await appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        { role: 'assistant', content: replyText, metadata: { metrics } },
        nowFn(),
      );
      emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
      return;
    }
  }

  // Deterministic fast path for unambiguous cart view / total queries (0 LLM tokens).
  if (isSimpleViewCartQuery(userMessage)) {
    emit({ type: 'progress', message: 'Checking your cart…' });
    const callId = randomUUID();
    const t0 = performance.now();
    emit({
      type: 'tool_start',
      callId,
      toolName: 'view_cart',
      label: 'Checking your cart',
      args: {},
    });

    const [, cart] = await Promise.all([
      appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        { role: 'user', content: userMessage, metadata: userMeta },
        nowFn(),
      ),
      getCart(adminClient, userId, nowFn()),
    ]);
    const toolDur = Math.round((performance.now() - t0) * 100) / 100;
    emit({ type: 'cart_updated', cart });
    emit({
      type: 'tool_result',
      callId,
      toolName: 'view_cart',
      label: 'Checking your cart',
      ok: true,
      durationMs: toolDur,
      summary:
        cart.items.length === 0
          ? 'Your cart is currently empty.'
          : `${cart.item_count} item(s), ₹${cart.total_inr}.`,
    });

    const replyText =
      cart.items.length === 0
        ? 'Your cart is currently empty. Ask me to suggest dishes whenever you are ready!'
        : cart.is_multi_restaurant && cart.restaurant_groups && cart.restaurant_groups.length > 1
          ? `Your cart has **${cart.item_count}** item(s) across **${cart.restaurant_groups.length} restaurants** (${cart.restaurant_groups.map((g) => `${g.restaurant.name}: ₹${g.subtotal_inr}`).join(', ')}) totaling **₹${cart.total_inr}** (max est. ~${cart.estimated_delivery_minutes ?? 30} min ETA; orders may arrive separately).`
          : `Your cart from **${cart.restaurant?.name ?? 'your restaurant'}** has **${cart.item_count}** item(s) totaling **₹${cart.total_inr}** (est. ~${cart.estimated_delivery_minutes ?? 30} min ETA).`;
    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: toolDur,
      tool_call_count: 1,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-cart-viewer',
      pricing_note: 'Deterministic DB fast path (zero LLM tokens used).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
    return;
  }

  // Deterministic fast path for unambiguous order-tracking/history queries (0 LLM tokens).
  if (isSimpleOrderTrackingQuery(userMessage)) {
    emit({ type: 'progress', message: 'Checking your order status…' });
    const callId = randomUUID();
    const t0 = performance.now();
    emit({
      type: 'tool_start',
      callId,
      toolName: 'list_orders',
      label: 'Checking your orders',
      args: {},
    });

    const [, recentOrders] = await Promise.all([
      appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        { role: 'user', content: userMessage, metadata: userMeta },
        nowFn(),
      ),
      listOrders(adminClient, userId, nowFn(), lifecycleOpts),
    ]);
    const latestOrders = recentOrders.slice(0, 5);
    const activeOrders = latestOrders.filter((o) => isActiveOrderStatus(o.status));
    const toolDur = Math.round((performance.now() - t0) * 100) / 100;

    emit({
      type: 'tool_result',
      callId,
      toolName: 'list_orders',
      label: 'Checking your orders',
      ok: true,
      durationMs: toolDur,
      summary: `Found ${latestOrders.length} order(s).`,
    });

    if (latestOrders.length > 0) {
      emit({ type: 'order_list', orders: latestOrders });
    }

    let replyText: string;
    if (latestOrders.length === 0) {
      replyText = "You haven't placed any orders yet.";
    } else if (activeOrders.length > 1) {
      const summaries = activeOrders.slice(0, 5).map((o) => {
        const rem = computeRemainingEtaMinutes(
          o.status,
          o.created_at,
          o.estimated_delivery_minutes,
          nowFn(),
          { ...lifecycleOpts, estimatedDeliveryMinutes: o.estimated_delivery_minutes },
        );
        return `**${o.restaurant_name ?? o.restaurant_id}** (₹${o.total_inr}): **${o.status}** (~${rem} min remaining)`;
      });
      replyText = `You have **${activeOrders.length} active orders** (simulated lifecycle): ${summaries.join('; ')}.`;
    } else if (activeOrders.length === 1) {
      const top = activeOrders[0]!;
      const rem = computeRemainingEtaMinutes(
        top.status,
        top.created_at,
        top.estimated_delivery_minutes,
        nowFn(),
        { ...lifecycleOpts, estimatedDeliveryMinutes: top.estimated_delivery_minutes },
      );
      replyText = `Your latest active order from **${top.restaurant_name ?? top.restaurant_id}** (₹${top.total_inr}) is currently **${top.status}** (est. ~${rem} min remaining, simulated lifecycle).`;
    } else {
      const top = latestOrders[0]!;
      replyText = `You have no active orders right now. Your most recent order from **${top.restaurant_name ?? top.restaurant_id}** (₹${top.total_inr}) is **${top.status}**.`;
    }

    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: toolDur,
      tool_call_count: 1,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-order-tracker',
      pricing_note: 'Deterministic DB fast path (zero LLM tokens used).',
    };

    const savedAssistant = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      {
        role: 'assistant',
        content: replyText,
        metadata: { order_ids: latestOrders.map((o) => o.id), metrics },
      },
      nowFn(),
    );

    emit({
      type: 'done',
      conversationId: conversation.id,
      messageId: savedAssistant.id,
      metrics,
    });
    return;
  }

  // Hybrid LLM path: classify compact tool scope & skip unnecessary recentOrders read on pure discovery.
  const toolScope = classifyToolScope(userMessage);
  const needsPreferenceMemory = isPreferenceMemoryQuery(userMessage);
  emit({
    type: 'progress',
    message:
      toolScope === 'discovery'
        ? 'Understanding your request…'
        : needsPreferenceMemory
          ? 'Checking your preferences and past orders…'
          : toolScope === 'order'
            ? 'Checking your order status…'
            : 'Understanding your request…',
  });

  // Lazy intent-based context hydration:
  // - Authoritative profile is read fresh whenever discovery or cart/checkout safety needs it;
  //   pure order tracking never needs dietary data and skips that unrelated query.
  // - Cart fetched ONLY when not a pure discovery turn.
  // - Orders fetched ONLY for order/history/personalization turns.
  const ctxStart = performance.now();
  const looksLikeDirectSelection = parseRecommendationSelectionIntent(userMessage) !== null;
  const looksLikeFinishOrdering = isFinishOrderingIntent(userMessage);
  const shouldLoadOrders = toolScope === 'order' || needsPreferenceMemory;
  const shouldLoadCart =
    (!looksLikeDirectSelection && (toolScope === 'full' || toolScope === 'cart')) ||
    looksLikeFinishOrdering ||
    /\btotal\s+budget\b/i.test(userMessage) ||
    /\bremaining\s+budget\b/i.test(userMessage);
  const shouldLoadProfile = toolScope !== 'order' && !looksLikeDirectSelection;
  const [detail, profile, initialActiveCart, recentOrders] = await Promise.all([
    getOwnedConversation(adminClient, userId, conversation.id),
    shouldLoadProfile ? findProfileByUserId(adminClient, userId) : Promise.resolve(null),
    shouldLoadCart ? getCart(adminClient, userId, nowFn()) : Promise.resolve(null),
    shouldLoadOrders
      ? listOrders(adminClient, userId, nowFn(), lifecycleOpts)
      : Promise.resolve([]),
  ]);
  const preliminaryConstraints = extractActiveConstraints(detail.messages, userMessage);
  const activeCart =
    initialActiveCart ??
    (preliminaryConstraints.totalOrderBudgetInr !== undefined
      ? await getCart(adminClient, userId, nowFn())
      : null);

  // Strict backend deduplication: never reprocess an identical client turn_id.
  if (isDuplicateTurnId(detail.messages, options.turnId)) {
    emit({
      type: 'error',
      code: 'DUPLICATE_TURN',
      message: 'This message was already submitted and is not being duplicated.',
      recoverable: false,
    });
    return;
  }

  // Persist incoming user message without blocking pendingApproval check.
  const persistUserPromise = appendConversationMessage(
    adminClient,
    userId,
    conversation.id,
    { role: 'user', content: userMessage, metadata: userMeta },
    nowFn(),
  );

  // Small helper for local turns which need no provider or commerce tools.
  const emitLocalGovernanceReply = async (
    replyText: string,
    modelTag: string,
    extraMeta: Record<string, unknown> = {},
  ): Promise<void> => {
    await persistUserPromise;
    emit({ type: 'text_delta', delta: replyText });
    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const metrics: GenieTurnMetrics = {
      ttft_ms: totalMs,
      total_ms: totalMs,
      model_duration_ms: 0,
      tool_duration_ms: 0,
      tool_call_count: 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: modelTag,
      pricing_note: 'Deterministic response (zero LLM tokens used).',
    };
    const saved = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'assistant', content: replyText, metadata: { ...extraMeta, metrics } },
      nowFn(),
    );
    emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
  };

  // 1) Resolve pending explicit permanent profile update confirmation.
  const pendingProfileUpdate = extractPendingProfileUpdate(detail.messages);
  if (pendingProfileUpdate) {
    const decision = classifyProfileConfirmReply(userMessage);
    if (decision === 'confirm') {
      await updateOwnProfile(adminClient, userId, pendingProfileUpdate.patch, adminClient);
      await emitLocalGovernanceReply(
        `Done — I updated your profile to ${pendingProfileUpdate.summary}. Any outdated order previews have been cleared so your next preview uses the new settings.`,
        'deterministic-profile-update-confirmed',
        { profile_updated: true },
      );
      return;
    }
    if (decision === 'cancel') {
      await emitLocalGovernanceReply(
        'No problem — I left your saved profile unchanged.',
        'deterministic-profile-update-cancelled',
      );
      return;
    }
  }

  // 2) Refuse conversational changes to hard safety constraints (diet, allergens).
  if (isHardConstraintEditAttempt(userMessage)) {
    await emitLocalGovernanceReply(
      'For your safety, your diet and allergen restrictions can only be changed on your authenticated **Profile** page with explicit review, never through chat.',
      'deterministic-hard-constraint-guard',
    );
    return;
  }

  // 3) Read-only food preferences summary.
  if (isShowPreferencesQuery(userMessage)) {
    const loadedProfile = profile ?? (await findProfileByUserId(adminClient, userId));
    await emitLocalGovernanceReply(
      formatProfilePreferencesSummary(loadedProfile),
      'deterministic-profile-summary',
    );
    return;
  }

  // 4) Explicit permanent soft-preference or default-budget edit requires confirmation first.
  const proposedProfileUpdate = parsePermanentProfileUpdateIntent(userMessage);
  if (proposedProfileUpdate) {
    await emitLocalGovernanceReply(
      `Would you like me to permanently ${proposedProfileUpdate.summary}? Reply **yes** to save it, or **no** to keep your current profile.`,
      'deterministic-profile-update-confirm',
      { pending_profile_update: proposedProfileUpdate },
    );
    return;
  }

  // 5) Soft-preference conflict handling (same-response warning + compatible dishes; never edits profile or authorizes checkout).
  let effectiveUserMessage = userMessage;
  let extraAssistantMetadata: Record<string, unknown> = {};
  let sameTurnPreferenceAlert: string | null = null;
  const acknowledgedTopics = extractAcknowledgedConflictTopics(detail.messages);
  const pendingConflict = extractPendingPreferenceConflict(detail.messages);
  if (pendingConflict) {
    const conflictDecision = classifyConflictReply(userMessage);
    if (conflictDecision === 'accept') {
      acknowledgedTopics.add(pendingConflict.topic);
      extraAssistantMetadata = {
        acknowledged_preference_exceptions: [...acknowledgedTopics],
      };
      effectiveUserMessage = pendingConflict.originalRequest;
    } else if (conflictDecision === 'decline') {
      effectiveUserMessage =
        pendingConflict.topic === 'avoid_desserts'
          ? 'Show me lighter sweet dessert alternatives like fruit custard within my dietary and allergy safety rules.'
          : 'Show me suitable options from other cuisines within my dietary and allergy safety rules.';
    }
  } else {
    const conflict = detectSoftPreferenceConflict(profile, userMessage, acknowledgedTopics);
    if (conflict) {
      sameTurnPreferenceAlert = conflict.prompt;
      emit({ type: 'preference_alert', topic: conflict.topic, message: conflict.prompt });
      extraAssistantMetadata = {
        pending_preference_conflict: {
          topic: conflict.topic,
          original_request: userMessage,
          prompt: conflict.prompt,
        },
      };
    }
  }

  // 6) Direct recommendation selection fast path ("first one", "second one", "the cheaper one", "dusra wala add karo").
  // Executes strictly through the authenticated user-scoped /mcp add_to_cart contract so safety,
  // ownership, availability, and schema validation are never bypassed.
  const selectionIntent = parseRecommendationSelectionIntent(userMessage);
  const lastRecsForSelection = extractLastRecommendations(detail.messages);
  if (selectionIntent && lastRecsForSelection.length > 0 && !sameTurnPreferenceAlert) {
    const picked =
      selectionIntent.mode === 'rank'
        ? (lastRecsForSelection.find((r) => r.rank === selectionIntent.rank) ??
          lastRecsForSelection[selectionIntent.rank - 1])
        : selectionIntent.mode === 'cheaper'
          ? [...lastRecsForSelection].sort((a, b) => a.price_inr - b.price_inr)[0]
          : selectionIntent.mode === 'faster'
            ? [...lastRecsForSelection].sort(
                (a, b) => (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999),
              )[0]
            : [...lastRecsForSelection].sort((a, b) => b.rating - a.rating)[0];

    if (picked) {
      const callId = randomUUID();
      const t0 = performance.now();
      emit({ type: 'progress', message: 'Updating your cart…' });
      emit({
        type: 'tool_start',
        callId,
        toolName: 'add_to_cart',
        label: 'Adding item to cart',
        args: { dish_id: picked.dish_id, quantity: 1 },
      });
      let selectionMcpSession: GenieMcpSession | null = null;
      try {
        selectionMcpSession = options.createMcpSession
          ? await options.createMcpSession()
          : await createGenieMcpSession({
              env,
              adminClient,
              userId,
              ...(options.mcpEndpointUrl ? { mcpEndpointUrl: options.mcpEndpointUrl } : {}),
              now: nowFn(),
            });
        const mcpRes = await selectionMcpSession.callTool('add_to_cart', {
          dish_id: picked.dish_id,
          quantity: 1,
        });
        if (mcpRes.isError) {
          throw new Error(
            typeof mcpRes.structuredContent.message === 'string'
              ? mcpRes.structuredContent.message
              : mcpRes.text || 'Could not add that item to your cart.',
          );
        }
        const updatedCart = await getCart(adminClient, userId, nowFn());
        emit({ type: 'cart_updated', cart: updatedCart });
        const toolDur = Math.round((performance.now() - t0) * 100) / 100;
        emit({
          type: 'tool_result',
          callId,
          toolName: 'add_to_cart',
          label: 'Adding item to cart',
          ok: true,
          durationMs: toolDur,
          summary: `Added ${picked.dish_name}. Cart total: ₹${updatedCart.total_inr}.`,
        });
        // If user explicitly selected a dish right after a soft-preference warning, record a
        // scoped ONE-TIME exception bound strictly to topic + dish + user + conversation
        // (never mutates saved profile and never authorizes checkout).
        let exceptionMetadata: Record<string, unknown> = {};
        let exceptionNote = '';
        if (pendingConflict) {
          acknowledgedTopics.add(pendingConflict.topic);
          exceptionMetadata = {
            acknowledged_preference_exceptions: [...acknowledgedTopics],
            scoped_preference_exceptions: [
              {
                topic: pendingConflict.topic,
                dish_id: picked.dish_id,
                user_id: userId,
                conversation_id: conversation.id,
                created_at: nowFn().toISOString(),
              },
            ],
          };
          exceptionNote = ' (one-time exception noted; your saved profile is unchanged)';
        }
        const activeC = extractActiveConstraints(detail.messages, userMessage);
        const remBudget = computeRemainingOrderBudgetInr(
          activeC.totalOrderBudgetInr,
          updatedCart.total_paise,
        );
        const pairing = suggestMealPairing(picked.dish_name);
        const multiRestNote =
          updatedCart.is_multi_restaurant &&
          updatedCart.restaurant_groups &&
          updatedCart.restaurant_groups.length > 1
            ? ` across ${updatedCart.restaurant_groups.length} restaurants`
            : '';
        const budgetNote =
          remBudget !== null
            ? ` (₹${remBudget} remaining in your order budget after applicable charges)`
            : '';
        const followUp =
          pairing && updatedCart.item_count === 1
            ? ` Would you like ${pairing} with that, or is that everything?`
            : ' Would you like anything else?';
        const replyText = `Added **${picked.dish_name}** for **₹${picked.price_inr}**${exceptionNote}. Your cart total is **₹${updatedCart.total_inr}**${multiRestNote}${budgetNote}.${followUp}`;
        await persistUserPromise;
        emit({ type: 'text_delta', delta: replyText });
        const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
        const metrics: GenieTurnMetrics = {
          ttft_ms: totalMs,
          total_ms: totalMs,
          model_duration_ms: 0,
          tool_duration_ms: toolDur,
          tool_call_count: 1,
          step_count: 0,
          input_tokens: 0,
          output_tokens: 0,
          estimated_cost_usd: 0,
          provider: 'fast_path',
          fallback_used: false,
          model: 'deterministic-selection-add-mcp',
          pricing_note:
            'Zero-LLM recommendation selection routed through authenticated /mcp add_to_cart.',
        };
        const saved = await appendConversationMessage(
          adminClient,
          userId,
          conversation.id,
          { role: 'assistant', content: replyText, metadata: { ...exceptionMetadata, metrics } },
          nowFn(),
        );
        emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not add that item to your cart.';
        const toolDur = Math.round((performance.now() - t0) * 100) / 100;
        emit({
          type: 'tool_result',
          callId,
          toolName: 'add_to_cart',
          label: 'Adding item to cart',
          ok: false,
          durationMs: toolDur,
          summary: msg,
        });
        await emitLocalGovernanceReply(msg, 'deterministic-selection-blocked');
        return;
      } finally {
        if (selectionMcpSession) {
          await selectionMcpSession.close();
        }
      }
    }
  }

  // 7) Finish-ordering preview fast path ("that's all", "bas itna hi", "proceed").
  // Executes strictly through the authenticated user-scoped /mcp preview_order contract.
  if (isFinishOrderingIntent(userMessage) && !pendingConflict && !sameTurnPreferenceAlert) {
    const cartForPreview = activeCart ?? (await getCart(adminClient, userId, nowFn()));
    if (cartForPreview.items.length === 0) {
      await emitLocalGovernanceReply(
        'Your cart is currently empty. Tell me what you would like to order first!',
        'deterministic-empty-preview',
      );
      return;
    }
    const callId = randomUUID();
    const t0 = performance.now();
    emit({ type: 'progress', message: 'Preparing your order preview…' });
    emit({
      type: 'tool_start',
      callId,
      toolName: 'preview_order',
      label: 'Preparing order preview',
      args: {},
    });
    let previewMcpSession: GenieMcpSession | null = null;
    try {
      const activeC = extractActiveConstraints(detail.messages, userMessage);
      previewMcpSession = options.createMcpSession
        ? await options.createMcpSession()
        : await createGenieMcpSession({
            env,
            adminClient,
            userId,
            ...(options.mcpEndpointUrl ? { mcpEndpointUrl: options.mcpEndpointUrl } : {}),
            now: nowFn(),
          });
      const mcpRes = await previewMcpSession.callTool(
        'preview_order',
        activeC.totalOrderBudgetInr ? { max_budget_inr: activeC.totalOrderBudgetInr } : {},
      );
      if (mcpRes.isError) {
        throw new Error(
          typeof mcpRes.structuredContent.message === 'string'
            ? mcpRes.structuredContent.message
            : mcpRes.text || 'Could not prepare your order preview.',
        );
      }
      const sc = mcpRes.structuredContent;
      const rest = (sc.restaurant ?? {}) as { id?: string; name?: string };
      const rawItems = Array.isArray(sc.items)
        ? (sc.items as Array<{
            dish_id: string;
            name: string;
            quantity: number;
            unit_price_inr: number;
            line_total_inr: number;
          }>)
        : [];
      const requiresHv = Boolean(sc.requires_high_value_approval);
      const hvApproved = Boolean(sc.high_value_approved);
      const approval = {
        confirmation_id: String(sc.confirmation_id ?? ''),
        conversation_id: conversation.id,
        cart_id: String(sc.cart_id ?? ''),
        cart_version: Number(sc.cart_version ?? 1),
        restaurant_id: String(rest.id ?? ''),
        restaurant_name: String(rest.name ?? 'Multiple restaurants'),
        items: rawItems,
        subtotal_inr: Number(sc.subtotal_inr ?? 0),
        delivery_fee_inr: Number(sc.delivery_fee_inr ?? 0),
        total_inr: Number(sc.total_inr ?? 0),
        estimated_delivery_minutes: Number(sc.estimated_delivery_minutes ?? 30),
        delivery_address: typeof sc.delivery_address === 'string' ? sc.delivery_address : null,
        expires_at: String(sc.expires_at ?? nowFn().toISOString()),
        requires_high_value_approval: requiresHv,
        high_value_approved: hvApproved,
        high_value_threshold_inr: Number(
          sc.high_value_threshold_inr ?? env.HIGH_VALUE_ORDER_THRESHOLD,
        ),
        warnings: Array.isArray(sc.warnings) ? (sc.warnings as string[]) : [],
        state: (requiresHv && !hvApproved
          ? 'HIGH_VALUE_APPROVAL_REQUIRED'
          : 'AWAITING_APPROVAL') as 'HIGH_VALUE_APPROVAL_REQUIRED' | 'AWAITING_APPROVAL',
      };
      const toolDur = Math.round((performance.now() - t0) * 100) / 100;
      emit({ type: 'approval_required', preview: approval });
      emit({
        type: 'tool_result',
        callId,
        toolName: 'preview_order',
        label: 'Preparing order preview',
        ok: true,
        durationMs: toolDur,
        summary: `Preview ready (₹${approval.total_inr}). Waiting for your approval.`,
      });
      const itemSummary = approval.items.map((i) => `${i.quantity} × ${i.name}`).join(', ');
      const replyText = approval.requires_high_value_approval
        ? `Your order preview is **${itemSummary}** from **${approval.restaurant_name}** for **₹${approval.total_inr}** (~${approval.estimated_delivery_minutes}m ETA). Because this is above ₹${approval.high_value_threshold_inr}, please complete the high-value approval step on screen first.`
        : `Your order preview is **${itemSummary}** from **${approval.restaurant_name}** for **₹${approval.total_inr}** (~${approval.estimated_delivery_minutes}m ETA). Shall I place the order?`;
      await persistUserPromise;
      emit({ type: 'text_delta', delta: replyText });
      const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
      const metrics: GenieTurnMetrics = {
        ttft_ms: totalMs,
        total_ms: totalMs,
        model_duration_ms: 0,
        tool_duration_ms: toolDur,
        tool_call_count: 1,
        step_count: 0,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: 0,
        provider: 'fast_path',
        fallback_used: false,
        model: 'deterministic-order-preview-mcp',
        pricing_note: 'Zero-LLM checkout preview routed through authenticated /mcp preview_order.',
      };
      const saved = await appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        {
          role: 'assistant',
          content: replyText,
          metadata: { confirmation_id: approval.confirmation_id, metrics },
        },
        nowFn(),
      );
      emit({ type: 'done', conversationId: conversation.id, messageId: saved.id, metrics });
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not prepare your order preview.';
      emit({
        type: 'tool_result',
        callId,
        toolName: 'preview_order',
        label: 'Preparing order preview',
        ok: false,
        durationMs: Math.round((performance.now() - t0) * 100) / 100,
        summary: msg,
      });
      await emitLocalGovernanceReply(msg, 'deterministic-preview-blocked');
      return;
    } finally {
      if (previewMcpSession) {
        await previewMcpSession.close();
      }
    }
  }

  const restaurantRequest = parseNamedOrderRestaurant(effectiveUserMessage);
  let requestedRestaurant: { id: string; name: string } | undefined;
  if (restaurantRequest) {
    const target = restaurantRequest.toLowerCase().replace(/\s+/g, ' ');
    const matches = (await listAllRestaurants(adminClient)).filter(
      (restaurant) =>
        (!profile?.city || profile.city === restaurant.city) &&
        (restaurant.id.toLowerCase() === target ||
          restaurant.name.trim().toLowerCase().replace(/\s+/g, ' ') === target),
    );
    if (matches.length !== 1) {
      await emitLocalGovernanceReply(
        'I couldn’t match that restaurant in your delivery city. Which restaurant did you mean?',
        'deterministic-restaurant-clarification',
      );
      return;
    }
    const match = matches[0]!;
    if (!evaluateRestaurantAvailability(match, nowFn()).currentlyOpen) {
      await emitLocalGovernanceReply(
        'That restaurant is closed right now. Would you like me to look for another restaurant?',
        'deterministic-restaurant-unavailable',
      );
      return;
    }
    requestedRestaurant = { id: match.id, name: match.name };
  }

  const lastRecommendations = extractLastRecommendations(detail.messages);
  const latestConfId = extractLatestConfirmationId(detail.messages);
  const activeConstraints = extractActiveConstraints(detail.messages, effectiveUserMessage);
  const pendingApproval =
    shouldLoadCart && latestConfId
      ? await loadActivePendingApproval(
          adminClient,
          userId,
          conversation.id,
          latestConfId,
          env.HIGH_VALUE_ORDER_THRESHOLD,
          nowFn(),
        )
      : null;
  await persistUserPromise;
  const contextDurationMs = Math.round((performance.now() - ctxStart) * 100) / 100;

  const mealContext = resolveMealContext(nowFn());

  const activeCartSummary =
    activeCart === null
      ? 'not loaded (call view_cart if needed)'
      : activeCart.items.length === 0
        ? 'empty'
        : `${activeCart.restaurant?.name ?? 'Multiple restaurants'} (${activeCart.items.map((i) => `${i.name} [${i.dish_id}] x${i.quantity}`).join(', ')}), total=₹${activeCart.total_inr}`;

  const pendingApprovalSummary = pendingApproval
    ? `confirmation_id=${pendingApproval.confirmation_id}, state=${pendingApproval.state}, total=₹${pendingApproval.total_inr}`
    : 'none';

  const preferenceMemory = shouldLoadOrders ? extractPreferenceMemory(recentOrders, nowFn()) : null;
  const preferenceMemorySummary = preferenceMemory
    ? formatPreferenceMemorySummary(preferenceMemory)
    : undefined;

  const effectiveProfileForLlm =
    profile ?? (toolScope !== 'order' ? await findProfileByUserId(adminClient, userId) : null);

  const systemPrompt = buildGenieSystemPrompt({
    profile: effectiveProfileForLlm,
    activeCartSummary,
    recentOrdersSummary: shouldLoadOrders
      ? formatRecentOrdersSummary(recentOrders)
      : 'check list_orders if needed',
    ...(preferenceMemorySummary ? { preferenceMemorySummary } : {}),
    lastRecommendationsSummary: formatRecommendationsSummary(lastRecommendations),
    pendingApprovalSummary,
    activeConstraintsSummary: formatActiveConstraintsSummary(activeConstraints),
    mealContext,
  });

  const modelMessages = [
    ...buildBoundedModelHistory(detail.messages),
    { role: 'user' as const, content: effectiveUserMessage },
  ];

  const toolState: ToolAdapterResultState = {
    recommendations: [],
    lastCart: null,
    pendingApproval: null,
    ordersSeen: [],
    toolTrace: [],
    toolCallCount: 0,
    totalToolDurationMs: 0,
    hasMutatedState: false,
  };

  let mcpSession: GenieMcpSession | null = null;
  const timeoutController = new AbortController();
  const timeoutHandle = setTimeout(() => timeoutController.abort(), env.GENIE_REQUEST_TIMEOUT_MS);
  const combinedSignal = options.abortSignal
    ? AbortSignal.any([options.abortSignal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const mcpStart = performance.now();
    mcpSession = options.createMcpSession
      ? await options.createMcpSession()
      : await createGenieMcpSession({
          env,
          adminClient,
          userId,
          ...(options.mcpEndpointUrl ? { mcpEndpointUrl: options.mcpEndpointUrl } : {}),
          now: nowFn(),
        });
    const mcpInitDurationMs = Math.round((performance.now() - mcpStart) * 100) / 100;

    const tools = await buildGenieTools({
      mcpSession,
      adminClient,
      userId,
      conversationId: conversation.id,
      mealContext,
      emit,
      state: toolState,
      now: nowFn,
      profile: effectiveProfileForLlm,
      toolScope,
      activeConstraints,
      activeCart,
      requestedCuisine: inferExplicitCuisine(effectiveUserMessage),
      ...(requestedRestaurant ? { requestedRestaurant } : {}),
      lifecycleOptions: lifecycleOpts,
    });

    let succeeded = false;
    let assistantText = '';
    if (sameTurnPreferenceAlert) {
      assistantText = `${sameTurnPreferenceAlert}\n\n`;
      emit({ type: 'text_delta', delta: assistantText });
    }
    let ttftMs: number | null = null;
    let stepCount = 0;
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let usedProvider: ResolvedAiProvider = providers[0]!;
    let fallbackUsed = false;
    let lastError: unknown = null;
    const modelStart = performance.now();

    for (let i = 0; i < providers.length; i += 1) {
      const candidate = providers[i]!;
      let retriedOnce = false;

      if (i > 0) {
        fallbackUsed = true;
        emit({
          type: 'provider_fallback',
          from: providers[i - 1]!.provider,
          to: candidate.provider,
          model: candidate.modelName,
          reason: 'Primary AI provider temporarily unavailable; switched to fallback.',
        });
      }

      while (true) {
        let capturedProviderError: unknown = null;
        let chunkEmitted = false;
        try {
          const result = streamText({
            model: candidate.model,
            system: systemPrompt,
            messages: modelMessages,
            tools,
            maxOutputTokens: env.GENIE_MAX_OUTPUT_TOKENS,
            stopWhen: stepCountIs(env.GENIE_MAX_STEPS),
            abortSignal: combinedSignal,
            onError: ({ error }) => {
              capturedProviderError = error;
            },
          });

          for await (const delta of result.textStream) {
            if (ttftMs === null) {
              ttftMs = Math.round((performance.now() - turnStart) * 100) / 100;
            }
            chunkEmitted = true;
            assistantText += delta;
            emit({ type: 'text_delta', delta });
          }

          if (capturedProviderError !== null) {
            throw capturedProviderError;
          }

          const [steps, usage] = await Promise.all([result.steps, result.totalUsage]);
          stepCount = Array.isArray(steps) ? steps.length : 1;
          inputTokens = extractTokenCount(usage?.inputTokens);
          outputTokens = extractTokenCount(usage?.outputTokens);
          usedProvider = candidate;
          succeeded = true;
          break;
        } catch (err) {
          const rawErr = capturedProviderError ?? err;
          lastError = rawErr;
          const classified = classifyAiProviderError(rawErr);
          const retryAfterMs = extractRetryAfterMs(rawErr);

          if (
            !retriedOnce &&
            classified.retryable &&
            classified.code === 'AI_RATE_LIMITED' &&
            retryAfterMs !== null &&
            retryAfterMs > 0 &&
            retryAfterMs <= 2000 &&
            !toolState.hasMutatedState &&
            !chunkEmitted
          ) {
            retriedOnce = true;
            await new Promise((r) => setTimeout(r, retryAfterMs));
            continue;
          }

          const canFailover =
            i + 1 < providers.length &&
            classified.failoverEligible &&
            isFailoverEligibleErrorCode(classified.code) &&
            !toolState.hasMutatedState &&
            !chunkEmitted;

          if (classified.failoverEligible && isFailoverEligibleErrorCode(classified.code)) {
            markProviderCooldown(
              candidate.provider,
              retryAfterMs
                ? Math.max(env.AI_PROVIDER_COOLDOWN_MS, retryAfterMs)
                : env.AI_PROVIDER_COOLDOWN_MS,
              nowFn().getTime(),
            );
          }

          logger.warn(
            {
              userId,
              conversationId: conversation.id,
              provider: candidate.provider,
              model: candidate.modelName,
              errorCode: classified.code,
              willFailover: canFailover,
              hasMutatedState: toolState.hasMutatedState,
              chunkEmitted,
            },
            'AI provider attempt failed',
          );

          if (!canFailover) {
            throw rawErr;
          }
          break;
        }
      }

      if (succeeded) break;
    }

    if (!succeeded) {
      throw lastError ?? new Error('All configured AI providers failed');
    }

    if (!assistantText.trim()) {
      assistantText = toolState.pendingApproval
        ? 'I prepared your order preview below. Please review the details and click Confirm to place the order.'
        : 'Done! Let me know what you would like to do next.';
      emit({ type: 'text_delta', delta: assistantText });
    }

    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const modelDurationMs = Math.max(
      0,
      Math.round((performance.now() - modelStart - toolState.totalToolDurationMs) * 100) / 100,
    );
    const { costUsd, pricingNote } = estimateModelCostUsd(
      usedProvider.modelName,
      inputTokens,
      outputTokens,
    );

    const metrics: GenieTurnMetrics = {
      ttft_ms: ttftMs,
      total_ms: totalMs,
      model_duration_ms: modelDurationMs,
      tool_duration_ms: Math.round(toolState.totalToolDurationMs * 100) / 100,
      tool_call_count: toolState.toolCallCount,
      step_count: stepCount,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      estimated_cost_usd: costUsd,
      provider: usedProvider.provider,
      fallback_used: fallbackUsed,
      model: usedProvider.modelName,
      pricing_note: pricingNote,
    };

    const savedAssistant = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      {
        role: 'assistant',
        content: assistantText,
        metadata: {
          ...extraAssistantMetadata,
          tool_trace: toolState.toolTrace,
          ...(toolState.recommendations.length > 0
            ? { recommendations: toolState.recommendations }
            : {}),
          ...(toolState.pendingApproval
            ? { confirmation_id: toolState.pendingApproval.confirmation_id }
            : {}),
          ...(toolState.ordersSeen.length > 0
            ? { order_ids: toolState.ordersSeen.map((o) => o.id) }
            : {}),
          metrics,
        },
      },
      nowFn(),
    );

    logger.info(
      {
        userId,
        conversationId: conversation.id,
        provider: usedProvider.provider,
        fallbackUsed,
        model: usedProvider.modelName,
        toolScope,
        contextDurationMs,
        mcpInitDurationMs,
        ttftMs,
        totalMs,
        modelDurationMs,
        toolDurationMs: metrics.tool_duration_ms,
        toolCallCount: toolState.toolCallCount,
        stepCount,
        inputTokens,
        outputTokens,
      },
      'Genie turn completed',
    );

    emit({
      type: 'done',
      conversationId: conversation.id,
      messageId: savedAssistant.id,
      metrics,
    });
  } catch (err) {
    const classified = classifyAiProviderError(err);
    emit({
      type: 'error',
      code: classified.code,
      message: classified.message,
      recoverable: classified.recoverable,
    });
  } finally {
    clearTimeout(timeoutHandle);
    if (mcpSession) {
      await mcpSession.close();
    }
  }
}
