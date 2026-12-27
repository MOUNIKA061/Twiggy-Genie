import type { SupabaseClient } from '@supabase/supabase-js';
import {
  paiseToRupees,
  type ApprovalAction,
  type GenieApprovalPreview,
  type GenieApprovalState,
  type OrderDto,
  type OrderPreviewDto,
} from '@twiggy/shared';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { findDishesByIds, findRestaurantById } from '../repositories/catalog.repository.js';
import {
  findActiveCartByUser,
  findConfirmationById,
  markHighValueApproved,
  revokeActiveConfirmationsForCart,
  type ConfirmationDbRow,
} from '../repositories/commerce.repository.js';
import { findConversationByIdAndUser } from '../repositories/conversation.repository.js';
import { getOrder } from '../services/order.service.js';
import { AppError } from '../utils/errors.js';
import { createGenieMcpSession, type GenieMcpSession } from './mcpClient.js';

export function buildApprovalPreviewFromOrderPreview(
  conversationId: string,
  preview: OrderPreviewDto,
): GenieApprovalPreview {
  const warnings: string[] = [];
  if (preview.budget_warning) {
    warnings.push(preview.budget_warning);
  }
  if (preview.requires_high_value_approval && !preview.high_value_approved) {
    warnings.push(
      `High-value order (above ₹${preview.high_value_threshold_inr}): requires a separate explicit high-value approval step before confirmation.`,
    );
  }

  const state: GenieApprovalState =
    preview.requires_high_value_approval && !preview.high_value_approved
      ? 'HIGH_VALUE_APPROVAL_REQUIRED'
      : 'AWAITING_APPROVAL';

  // SECURITY: Never includes high_value_challenge.
  return {
    confirmation_id: preview.confirmation_id,
    conversation_id: conversationId,
    cart_id: preview.cart_id,
    cart_version: preview.cart_version,
    restaurant_id: preview.restaurant.id,
    restaurant_name: preview.restaurant.name,
    items: preview.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price_inr: item.unit_price_inr,
      line_total_inr: item.line_total_inr,
    })),
    subtotal_inr: preview.subtotal_inr,
    delivery_fee_inr: preview.delivery_fee_inr,
    total_inr: preview.total_inr,
    estimated_delivery_minutes: preview.estimated_delivery_minutes,
    delivery_address: preview.delivery_address,
    expires_at: preview.expires_at,
    requires_high_value_approval: preview.requires_high_value_approval,
    high_value_approved: preview.high_value_approved,
    high_value_threshold_inr: preview.high_value_threshold_inr,
    warnings,
    state,
  };
}

/**
 * Reconstructs the authoritative pending approval preview directly from
 * backend-only public.confirmations and public.carts (never trusting client-writable messages).
 */
export async function loadActivePendingApproval(
  adminClient: SupabaseClient,
  userId: string,
  conversationId: string,
  confirmationId: string | null,
  highValueThresholdInr: number,
  now: Date = new Date(),
): Promise<GenieApprovalPreview | null> {
  if (!confirmationId) return null;

  const [conf, cart] = await Promise.all([
    findConfirmationById(adminClient, confirmationId),
    findActiveCartByUser(adminClient, userId),
  ]);

  if (!conf || conf.user_id !== userId || conf.used_at || conf.revoked_at) {
    return null;
  }

  if (new Date(conf.expires_at).getTime() <= now.getTime()) {
    return null;
  }

  if (!cart || cart.id !== conf.cart_id || cart.version !== conf.cart_version) {
    return null;
  }

  const rawItems = Array.isArray(conf.checkout_snapshot.items)
    ? (conf.checkout_snapshot.items as Array<{
        dish_id: string;
        quantity: number;
        unit_price_paise: number;
        name?: string;
      }>)
    : [];
  const displayItems = Array.isArray(conf.checkout_snapshot.display_items)
    ? (conf.checkout_snapshot.display_items as Array<{ dish_id: string; name: string }>)
    : [];
  const displayNameById = new Map(displayItems.map((d) => [d.dish_id, d.name]));

  const missingDishIds = [
    ...new Set(
      rawItems
        .filter((i) => !i.name && !displayNameById.has(i.dish_id))
        .map((i) => i.dish_id)
        .filter(Boolean),
    ),
  ];
  const dishRows =
    missingDishIds.length > 0 ? await findDishesByIds(adminClient, missingDishIds) : [];
  const dishNameById = new Map([
    ...displayNameById.entries(),
    ...dishRows.map((d): [string, string] => [d.id, d.name]),
  ]);

  const inferredSubtotalPaise =
    typeof conf.checkout_snapshot.subtotal_paise === 'number'
      ? conf.checkout_snapshot.subtotal_paise
      : rawItems.reduce((sum, i) => sum + i.unit_price_paise * i.quantity, 0);
  const deliveryFeePaise =
    typeof conf.checkout_snapshot.delivery_fee_paise === 'number'
      ? conf.checkout_snapshot.delivery_fee_paise
      : Math.max(0, conf.approved_total_paise - inferredSubtotalPaise);

  const snapshotGroups = Array.isArray(conf.checkout_snapshot.restaurant_groups)
    ? (conf.checkout_snapshot.restaurant_groups as Array<{
        restaurant_id?: string;
        estimated_delivery_minutes?: number;
      }>)
    : [];
  const maxGroupEta = snapshotGroups.reduce<number | null>((max, g) => {
    const eta =
      typeof g.estimated_delivery_minutes === 'number' ? g.estimated_delivery_minutes : null;
    if (eta === null) return max;
    return max === null ? eta : Math.max(max, eta);
  }, null);
  const estimatedMinutes =
    typeof conf.checkout_snapshot.estimated_delivery_minutes === 'number'
      ? conf.checkout_snapshot.estimated_delivery_minutes
      : (maxGroupEta ?? 30);

  const primaryRestId =
    cart.restaurant_id ??
    (snapshotGroups.length === 1 && typeof snapshotGroups[0]?.restaurant_id === 'string'
      ? snapshotGroups[0].restaurant_id
      : null);
  const restaurant = primaryRestId ? await findRestaurantById(adminClient, primaryRestId) : null;

  const totalInr = paiseToRupees(conf.approved_total_paise);
  const deliverySnap = (conf.checkout_snapshot.delivery_address_snapshot ?? {}) as {
    address?: string | null;
  };
  const state: GenieApprovalState =
    conf.requires_high_value_approval && !conf.high_value_approved
      ? 'HIGH_VALUE_APPROVAL_REQUIRED'
      : 'AWAITING_APPROVAL';

  return {
    confirmation_id: conf.id,
    conversation_id: conversationId,
    cart_id: conf.cart_id,
    cart_version: conf.cart_version,
    restaurant_id: primaryRestId ?? 'MULTI',
    restaurant_name:
      restaurant?.name ??
      (snapshotGroups.length > 1
        ? `${snapshotGroups.length} restaurants`
        : (primaryRestId ?? 'Multiple restaurants')),
    items: rawItems.map((i) => ({
      dish_id: i.dish_id,
      name: i.name ?? dishNameById.get(i.dish_id) ?? 'Menu item',
      quantity: i.quantity,
      unit_price_inr: paiseToRupees(i.unit_price_paise),
      line_total_inr: paiseToRupees(i.unit_price_paise * i.quantity),
    })),
    subtotal_inr: paiseToRupees(inferredSubtotalPaise),
    delivery_fee_inr: paiseToRupees(deliveryFeePaise),
    total_inr: totalInr,
    estimated_delivery_minutes: estimatedMinutes,
    delivery_address: deliverySnap.address ?? null,
    expires_at: conf.expires_at,
    requires_high_value_approval: conf.requires_high_value_approval,
    high_value_approved: conf.high_value_approved,
    high_value_threshold_inr: highValueThresholdInr,
    warnings:
      conf.requires_high_value_approval && !conf.high_value_approved
        ? [
            `High-value order (above ₹${highValueThresholdInr}): requires a separate explicit high-value approval step before confirmation.`,
          ]
        : [],
    state,
  };
}

function assertConfirmationUsable(
  conf: ConfirmationDbRow | null,
  userId: string,
  now: Date,
): asserts conf is ConfirmationDbRow {
  if (!conf || conf.user_id !== userId) {
    throw new AppError({
      statusCode: 404,
      code: 'CONFIRMATION_INVALID',
      message: 'Confirmation not found for this account',
    });
  }
  if (conf.revoked_at) {
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_INVALID',
      message: 'This preview has been invalidated. Please request a fresh preview.',
    });
  }
  if (conf.used_at) {
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_USED',
      message: 'This confirmation has already been used to place an order.',
    });
  }
  if (new Date(conf.expires_at).getTime() <= now.getTime()) {
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_EXPIRED',
      message: 'This order preview has expired. Please preview the order again.',
    });
  }
}

export interface HandleApprovalOptions {
  env: EnvConfig;
  adminClient: SupabaseClient;
  userId: string;
  conversationId: string;
  confirmationId: string;
  action: ApprovalAction;
  logger: Logger;
  now?: Date;
  mcpEndpointUrl?: string;
  createMcpSession?: () => Promise<GenieMcpSession>;
}

/**
 * Trusted backend approval controller — strictly OUTSIDE the LLM loop.
 *
 * Security invariants:
 * - Only authenticated human UI actions reach this controller.
 * - Re-verifies conversation ownership, confirmation ownership, expiry, active cart, and cart_version.
 * - High-value orders (> threshold) require TWO distinct human interactions:
 *   1) action: "approve_high_value"
 *   2) action: "confirm_order"
 * - Executes place_order through the real /mcp endpoint using an ephemeral user-scoped MCP token.
 */
export async function handleTrustedOrderApproval(options: HandleApprovalOptions): Promise<{
  state: GenieApprovalState;
  order?: OrderDto;
  confirmation_id: string;
  high_value_approved?: boolean;
}> {
  const { adminClient, userId, conversationId, confirmationId, action } = options;
  const now = options.now ?? new Date();

  const [conversation, conf, activeCart] = await Promise.all([
    findConversationByIdAndUser(adminClient, conversationId, userId),
    findConfirmationById(adminClient, confirmationId),
    findActiveCartByUser(adminClient, userId),
  ]);

  if (!conversation) {
    throw new AppError({
      statusCode: 404,
      code: 'CONVERSATION_NOT_FOUND',
      message: 'Conversation not found for this account',
    });
  }

  assertConfirmationUsable(conf, userId, now);

  if (action === 'decline_order') {
    await revokeActiveConfirmationsForCart(adminClient, conf.cart_id, userId);
    return { state: 'REJECTED', confirmation_id: conf.id };
  }

  if (!activeCart || activeCart.id !== conf.cart_id || activeCart.version !== conf.cart_version) {
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_MISMATCH',
      message: 'Your cart changed since this preview was created. Please preview again.',
    });
  }

  // Distinct second-step interaction for high-value orders (LLM never sees or invokes this).
  if (action === 'approve_high_value') {
    if (!conf.requires_high_value_approval) {
      return {
        state: 'AWAITING_APPROVAL',
        confirmation_id: conf.id,
        high_value_approved: true,
      };
    }
    await markHighValueApproved(adminClient, conf.id, userId);
    return {
      state: 'AWAITING_APPROVAL',
      confirmation_id: conf.id,
      high_value_approved: true,
    };
  }

  // action === 'confirm_order'
  if (conf.requires_high_value_approval && !conf.high_value_approved) {
    throw new AppError({
      statusCode: 422,
      code: 'HIGH_VALUE_APPROVAL_REQUIRED',
      message:
        'This order exceeds the high-value threshold. Complete the separate high-value approval step first.',
    });
  }

  const mcpSession = options.createMcpSession
    ? await options.createMcpSession()
    : await createGenieMcpSession({
        env: options.env,
        adminClient,
        userId,
        ...(options.mcpEndpointUrl ? { mcpEndpointUrl: options.mcpEndpointUrl } : {}),
        now,
      });

  try {
    const result = await mcpSession.callTool('place_order', {
      confirmation_id: conf.id,
    });

    if (result.isError) {
      const code = String(result.structuredContent.error ?? 'CHECKOUT_FAILED');
      const msg = String(result.structuredContent.message ?? 'Order placement failed.');
      throw new AppError({
        statusCode: code === 'CONFIRMATION_USED' || code === 'CONFIRMATION_EXPIRED' ? 409 : 422,
        code,
        message: msg,
      });
    }

    const orderId = String(result.structuredContent.order_id ?? '');
    if (!orderId) {
      throw new AppError({
        statusCode: 500,
        code: 'CHECKOUT_FAILED',
        message: 'Order placement did not return a valid order ID.',
      });
    }

    const order = await getOrder(adminClient, userId, orderId, now);
    options.logger.info(
      { userId, conversationId, orderId, totalInr: order.total_inr },
      'Genie trusted order approval completed via MCP',
    );
    return {
      state: 'ORDER_PLACED',
      order,
      confirmation_id: conf.id,
    };
  } finally {
    await mcpSession.close();
  }
}
