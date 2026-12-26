import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  integerRupeesToPaise,
  MAX_ITEM_QUANTITY,
  paiseToRupees,
  type CartItemDto,
  type GenieRecommendationItem,
  type GenieStreamEvent,
  type GenieTurnMetrics,
  type OrderDto,
} from '@twiggy/shared';
import { stepCountIs, streamText, type LanguageModel } from 'ai';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { assertDishSafe } from '../guardrails/dietAllergen.js';
import { evaluateRestaurantAvailability } from '../guardrails/openingHours.js';
import { findDishById, findRestaurantById } from '../repositories/catalog.repository.js';
import { findProfileByUserId } from '../repositories/profile.repository.js';
import {
  addCartItem,
  getCart,
  removeCartItem,
  updateCartItemQty,
} from '../services/cart.service.js';
import {
  appendConversationMessage,
  getOrCreateConversation,
  getOwnedConversation,
} from '../services/conversation.service.js';
import { listOrders } from '../services/order.service.js';
import { computeRemainingEtaMinutes, isActiveOrderStatus } from '../simulator/orderLifecycle.js';
import { loadActivePendingApproval } from './approvalController.js';
import {
  buildBoundedModelHistory,
  extractActiveConstraints,
  extractLastRecommendations,
  extractLatestConfirmationId,
  formatActiveConstraintsSummary,
  formatRecommendationsSummary,
  isDuplicateTurnId,
  parseSpokenNumber,
} from './conversationState.js';
import { classifyAiProviderError, extractRetryAfterMs } from './errors.js';
import { resolveMealContext } from './mealContext.js';
import { createGenieMcpSession, type GenieMcpSession } from './mcpClient.js';
import { estimateModelCostUsd } from './model.js';
import {
  isFailoverEligibleErrorCode,
  markProviderCooldown,
  resolveOrderedAiProviders,
  type AiProviderId,
  type ResolvedAiProvider,
} from './providers.js';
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

export interface DishSubstitutionIntent {
  from: string;
  to: string;
}

/**
 * Recognises an explicit, reversible cart substitution. Resolution happens only
 * against the current cart and the latest persisted recommendation cards.
 */
export function parseDishSubstitutionIntent(message: string): DishSubstitutionIntent | null {
  const match = /^(?:please\s+)?(?:replace|swap)\s+(.+?)\s+(?:with|for)\s+(.+?)[.!?]*$/i.exec(
    message.trim(),
  );
  if (!match?.[1] || !match[2]) return null;
  return { from: match[1].trim(), to: match[2].trim() };
}

function resolveCartReference(
  reference: string,
  items: ReadonlyArray<CartItemDto>,
): CartItemDto | null {
  const normalized = reference.trim().toLowerCase();
  if (['it', 'that', 'this', 'that one', 'this one'].includes(normalized)) {
    return items.length === 1 ? (items[0] ?? null) : null;
  }
  const dishId = /\bD\d{4,}\b/i.exec(reference)?.[0]?.toUpperCase();
  if (dishId) return items.find((item) => item.dish_id === dishId) ?? null;
  return (
    items.find((item) => item.name.trim().toLowerCase() === normalized) ??
    items.find((item) => item.name.toLowerCase().includes(normalized)) ??
    null
  );
}

function resolveReplacementReference(
  reference: string,
  recommendations: ReadonlyArray<GenieRecommendationItem>,
): string | null {
  const normalized = reference.trim().toLowerCase();
  const numbered =
    /^(?:the\s+)?(first|second|third|1st|2nd|3rd)\s+(?:option|one|recommendation)$/i.exec(
      normalized,
    )?.[1];
  const rank = numbered
    ? { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3 }[numbered]
    : undefined;
  if (rank) return recommendations.find((item) => item.rank === rank)?.dish_id ?? null;

  const dishId = /\bD\d{4,}\b/i.exec(reference)?.[0]?.toUpperCase();
  if (dishId) return dishId;
  return (
    recommendations.find((item) => item.dish_name.trim().toLowerCase() === normalized)?.dish_id ??
    recommendations.find((item) => item.dish_name.toLowerCase().includes(normalized))?.dish_id ??
    null
  );
}

/**
 * Deterministically distinguishes absolute quantity edits ("make it two",
 * "change quantity to 2", "actually just one") from relative deltas
 * ("add two more", "remove one"). Prevents small LLMs from calling add_to_cart
 * instead of update_cart_item and corrupting cart quantities.
 */
export function resolveQuantityEditIntent(message: string): QuantityEditIntent | null {
  const m = message.trim().toLowerCase();
  const dishMatch = /\b(D\d{4,})\b/i.exec(message);
  const explicitDishId = dishMatch?.[1]?.toUpperCase();

  const incMatch = /\badd\s+(\d+|one|ek|two|do|three|teen|four|five)\s+more\b/.exec(m);
  if (incMatch?.[1]) {
    const val = parseSpokenNumber(incMatch[1]);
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
    /^(?:actually,?\s*|no,?\s*|please\s*)?(?:make\s+(?:it|the\s+quantity|quantity|d\d{4,}\s+quantity)|(?:change|set|update)\s+(?:the\s+|d\d{4,}\s+)?(?:quantity|qty)\s+(?:back\s+)?to|just)\s+(\d+|one|ek|two|do|three|teen|four|char|five|paanch)(?:\s+in\s+my\s+cart|\s+please)?[.!]*$/i.exec(
      m,
    );
  if (setMatch?.[1]) {
    const val = parseSpokenNumber(setMatch[1]);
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
  return /\b(don't|dont|do not|never|no|not|mat|nahi|stop)\b[\s\w]{0,20}\bcancel\b|\bcancel\s+(mat|nahi|no)\b/.test(
    m,
  );
}

export function classifyToolScope(message: string): GenieToolScope {
  const m = message.trim().toLowerCase();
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
    /\b(add|cart|make it|quantity|update|remove|delete|clear|preview|checkout|place|buy|isko)\b/.test(
      m,
    ) || isOrderingFoodPhrase;
  const looksLikeSearch =
    /\b(show|find|suggest|recommend|search|cheaper|fastest|best|highest|rated|spicy|mild|veg|vegetarian|jain|lunch|dinner|breakfast|snack|eat|hungry|under|below|i want|feel like|craving|chahiye|karo)\b/.test(
      m,
    ) || /^get me (?:a |an |some )?(?!d\d{4,})[a-z\s]+$/.test(m);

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

  // Instant 0-token greeting fast path (no 8s LLM round trip just to say hello).
  if (isSimpleGreeting(userMessage)) {
    const mealCtx = resolveMealContext(nowFn());
    await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'user', content: userMessage, metadata: userMeta },
      nowFn(),
    );
    const replyText = `Hi! It’s ${mealCtx.label.toLowerCase()} time — tell me what you feel like eating (and any budget or spice preference) and I’ll pick the best match for you.`;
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
      pricing_note: 'Deterministic greeting fast path (zero LLM tokens used).',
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

  // Deterministic safety guard for negated cancellation ("don't cancel my order", "cancel mat").
  if (isNegatedCancelRequest(userMessage)) {
    emit({ type: 'progress', message: 'Confirming no cancellation requested…' });
    await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      { role: 'user', content: userMessage, metadata: userMeta },
      nowFn(),
    );
    const replyText = 'Understood — I have **not** cancelled any order. Everything remains as is.';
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
      replyText = 'Your cart is currently empty, so there is no item quantity to update.';
    } else {
      const target = qtyIntent.explicitDishId
        ? cartBefore.items.find((i) => i.dish_id === qtyIntent.explicitDishId)
        : cartBefore.items.length === 1
          ? cartBefore.items[0]
          : undefined;

      if (!target) {
        toolOk = false;
        const names = cartBefore.items.map((i) => `${i.name} (${i.dish_id})`).join(', ');
        replyText = `You have multiple items in your cart (${names}). Which one should I update?`;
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

  // Deterministic multi-turn substitution:
  // 1) Pre-validate replacement dish safety, availability, qty limits, and INTENDED FINAL
  //    cart total (never penalising the temporary source+replacement combined sum).
  // 2) Add replacement first (never risk losing the original item if add fails).
  // 3) Remove original; if removal fails, run compensating rollback so zero duplicates remain.
  const substitution = parseDishSubstitutionIntent(userMessage);
  if (substitution) {
    emit({ type: 'progress', message: 'Checking the dish swap…' });
    const callId = randomUUID();
    const t0 = performance.now();
    const [, cartBefore, detail, profile] = await Promise.all([
      appendConversationMessage(
        adminClient,
        userId,
        conversation.id,
        { role: 'user', content: userMessage, metadata: userMeta },
        nowFn(),
      ),
      getCart(adminClient, userId, nowFn()),
      getOwnedConversation(adminClient, userId, conversation.id),
      findProfileByUserId(adminClient, userId),
    ]);
    const source = resolveCartReference(substitution.from, cartBefore.items);
    const activeConstraints = extractActiveConstraints(detail.messages, userMessage);
    const replacementId = resolveReplacementReference(
      substitution.to,
      extractLastRecommendations(detail.messages),
    );
    let replyText: string;
    let toolOk = false;

    if (!source) {
      replyText =
        cartBefore.items.length > 1
          ? 'I found more than one item in your cart. Please name the dish you want to replace.'
          : 'I could not find that dish in your cart.';
    } else if (!replacementId) {
      replyText =
        'I could not identify the replacement dish. Choose a recent recommendation by name or say “second option”.';
    } else if (replacementId === source.dish_id) {
      replyText = `**${source.name}** is already in your cart.`;
    } else {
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
        // Pre-validate replacement dish & restaurant BEFORE mutating cart state.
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
          throw new Error(`${replacementRest.name} is currently closed: ${availability.reason}`);
        }
        assertDishSafe(replacementDish, {
          diet: profile?.diet ?? null,
          allergens: profile?.allergens ?? [],
        });

        // Respect single-restaurant mode without altering existing cart when disabled.
        if (
          !env.MULTI_RESTAURANT_CART &&
          cartBefore.restaurant &&
          cartBefore.restaurant.id !== replacementDish.restaurant_id
        ) {
          throw new Error(
            'Your cart currently contains items from another restaurant. Enable multi-restaurant ordering or replace the cart explicitly.',
          );
        }

        const intendedReplacementQty = priorReplacementQty + source.quantity;
        if (intendedReplacementQty > MAX_ITEM_QUANTITY) {
          throw new Error(`Replacement quantity would exceed the maximum of ${MAX_ITEM_QUANTITY}.`);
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

        // Step 1: Add replacement first (never remove original before replacement is safely added).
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
        replyText = `Replaced **${source.name}** with **${replacement?.name ?? replacementDish.name}**. Your cart total is **₹${updatedCart.total_inr}**.`;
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
        // Compensating rollback if add succeeded but remove failed so no duplicates persist.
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
          } catch {
            logger.warn(
              { userId, replacementId, sourceDishId: source.dish_id },
              'Compensating rollback failed during dish substitution',
            );
          }
        }
        const message = err instanceof Error ? err.message : 'Could not complete this dish swap.';
        replyText = `I could not complete the swap, so your original item was kept in your cart. ${message}`;
        emit({
          type: 'tool_result',
          callId,
          toolName: 'substitute_cart_item',
          label: 'Swapping cart item',
          ok: false,
          durationMs: Math.round((performance.now() - t0) * 100) / 100,
          summary: message,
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
      tool_call_count: toolOk ? 2 : 0,
      step_count: 0,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: 0,
      provider: 'fast_path',
      fallback_used: false,
      model: 'deterministic-cart-substitution',
      pricing_note: 'Deterministic add-then-remove cart substitution (zero LLM tokens used).',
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
  emit({
    type: 'progress',
    message:
      toolScope === 'discovery'
        ? 'Checking your saved preferences and searching restaurants…'
        : 'Checking your profile, cart, and recent orders…',
  });

  const ctxStart = performance.now();
  const shouldLoadOrders = toolScope !== 'discovery';
  const [detail, profile, activeCart, recentOrders] = await Promise.all([
    getOwnedConversation(adminClient, userId, conversation.id),
    findProfileByUserId(adminClient, userId),
    getCart(adminClient, userId, nowFn()),
    shouldLoadOrders
      ? listOrders(adminClient, userId, nowFn(), lifecycleOpts)
      : Promise.resolve([]),
  ]);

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

  const lastRecommendations = extractLastRecommendations(detail.messages);
  const latestConfId = extractLatestConfirmationId(detail.messages);
  const activeConstraints = extractActiveConstraints(detail.messages, userMessage);
  const pendingApproval = await loadActivePendingApproval(
    adminClient,
    userId,
    conversation.id,
    latestConfId,
    env.HIGH_VALUE_ORDER_THRESHOLD,
    nowFn(),
  );
  await persistUserPromise;
  const contextDurationMs = Math.round((performance.now() - ctxStart) * 100) / 100;

  const mealContext = resolveMealContext(nowFn());

  const activeCartSummary =
    activeCart.items.length === 0
      ? 'empty'
      : `${activeCart.restaurant?.name ?? 'Unknown'} (${activeCart.items.map((i) => `${i.name} [${i.dish_id}] x${i.quantity}`).join(', ')}), total=₹${activeCart.total_inr}`;

  const pendingApprovalSummary = pendingApproval
    ? `confirmation_id=${pendingApproval.confirmation_id}, state=${pendingApproval.state}, total=₹${pendingApproval.total_inr}`
    : 'none';

  const systemPrompt = buildGenieSystemPrompt({
    profile,
    activeCartSummary,
    recentOrdersSummary: shouldLoadOrders
      ? formatRecentOrdersSummary(recentOrders)
      : 'check list_orders if needed',
    lastRecommendationsSummary: formatRecommendationsSummary(lastRecommendations),
    pendingApprovalSummary,
    activeConstraintsSummary: formatActiveConstraintsSummary(activeConstraints),
    mealContext,
  });

  const modelMessages = [
    ...buildBoundedModelHistory(detail.messages),
    { role: 'user' as const, content: userMessage },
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
      profile,
      toolScope,
      lifecycleOptions: lifecycleOpts,
    });

    let succeeded = false;
    let assistantText = '';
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
            isFailoverEligibleErrorCode(classified.code) &&
            !toolState.hasMutatedState &&
            !chunkEmitted;

          if (isFailoverEligibleErrorCode(classified.code)) {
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
