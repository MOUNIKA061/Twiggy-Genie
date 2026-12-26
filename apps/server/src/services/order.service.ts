import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Logger } from 'pino';
import {
  integerRupeesToPaise,
  paiseToRupees,
  type ApproveHighValueRequest,
  type CancelOrderRequest,
  type OrderDto,
  type OrderItemDto,
  type OrderPreviewDto,
  type PreviewOrderRequest,
} from '@twiggy/shared';
import { assertDishSafe } from '../guardrails/dietAllergen.js';
import { evaluateRestaurantAvailability } from '../guardrails/openingHours.js';
import { findDishesByIds, findRestaurantById } from '../repositories/catalog.repository.js';
import {
  advanceOrderStatusStep,
  findActiveCartByUser,
  findConfirmationById,
  findOrderByIdAndUser,
  insertConfirmation,
  listCartItems,
  listOrderItemsByOrderIds,
  listOrdersByUser,
  markHighValueApproved,
  revokeActiveConfirmationsForCart,
  type OrderDbRow,
  type OrderItemDbRow,
} from '../repositories/commerce.repository.js';
import { findProfileByUserId } from '../repositories/profile.repository.js';
import {
  getPendingOrderTransitions,
  type OrderLifecycleOptions,
} from '../simulator/orderLifecycle.js';
import { AppError } from '../utils/errors.js';
import {
  recordCheckoutRpcDuration,
  recordGuardrailDuration,
  setTimingOperation,
} from '../utils/requestTiming.js';
import { toRestaurantDto } from './catalog.service.js';
import { estimateDeliveryEta } from './eta.service.js';

export interface OrderServiceConfig {
  confirmationTtlSeconds: number;
  highValueThresholdInr: number;
}

export interface OrderDiagnosticContext {
  logger?: Logger;
  requestId?: string;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeHashMatch(aHex: string, bHex: string): boolean {
  const aBuf = Buffer.from(aHex, 'utf8');
  const bBuf = Buffer.from(bHex, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

function normalizeCanonicalAddress(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function computeCheckoutSnapshotHash(snapshot: {
  user_id: string;
  cart_id: string;
  cart_version: number;
  restaurant_id: string;
  items: ReadonlyArray<{ dish_id: string; quantity: number; unit_price_paise: number }>;
  subtotal_paise: number;
  diet: string;
  allergens: ReadonlyArray<string>;
  address: string | null;
  max_budget_paise: number | null;
}): string {
  const canonical = JSON.stringify({
    user_id: snapshot.user_id,
    cart_id: snapshot.cart_id,
    cart_version: snapshot.cart_version,
    restaurant_id: snapshot.restaurant_id,
    items: [...snapshot.items].sort((a, b) => a.dish_id.localeCompare(b.dish_id)),
    subtotal_paise: snapshot.subtotal_paise,
    diet: snapshot.diet,
    allergens: [...new Set(snapshot.allergens)].sort(),
    address: normalizeCanonicalAddress(snapshot.address),
    max_budget_paise: snapshot.max_budget_paise,
  });
  return sha256Hex(canonical);
}

export function mapRpcError(
  error: { message?: string; code?: string },
  operation: 'place_order_atomic' | 'cancel_order_atomic',
  diagnostics?: OrderDiagnosticContext,
): AppError {
  const dbCode = error.code ?? undefined;
  const raw = error.message ?? 'Checkout failed';

  if (dbCode === 'PGRST202' || dbCode === '42883') {
    diagnostics?.logger?.error(
      {
        requestId: diagnostics.requestId,
        operation,
        dbCode,
      },
      'Required PostgreSQL RPC function is missing (migration may not be applied)',
    );
    return new AppError({
      statusCode: 503,
      code: 'DATABASE_MIGRATION_MISSING',
      message: `Order service is unavailable because database function ${operation} is missing. Apply pending SQL migrations.`,
    });
  }

  const match = /^([A-Z_]+):\s*(.*)$/.exec(raw);
  const code = match?.[1] ?? 'CHECKOUT_FAILED';
  const message = match?.[2] || raw;

  switch (code) {
    case 'CONFIRMATION_INVALID':
    case 'ORDER_NOT_FOUND':
      return new AppError({ statusCode: 404, code, message });
    case 'CONFIRMATION_EXPIRED':
    case 'CONFIRMATION_USED':
    case 'CONFIRMATION_MISMATCH':
    case 'RESTAURANT_CLOSED':
    case 'DISH_UNAVAILABLE':
    case 'ORDER_NOT_CANCELLABLE':
    case 'EMPTY_CART':
      return new AppError({ statusCode: 409, code, message });
    case 'HIGH_VALUE_APPROVAL_REQUIRED':
    case 'DIET_CONFLICT':
    case 'ALLERGEN_CONFLICT':
    case 'ALLERGEN_INFORMATION_UNKNOWN':
    case 'BUDGET_EXCEEDED':
    case 'PROFILE_INCOMPLETE':
    case 'INVALID_ETA':
      return new AppError({ statusCode: 422, code, message });
    default:
      diagnostics?.logger?.error(
        {
          requestId: diagnostics.requestId,
          operation,
          dbCode,
        },
        'Unexpected database RPC failure during order operation',
      );
      return new AppError({
        statusCode: 500,
        code: 'CHECKOUT_FAILED',
        message: 'Could not complete order request',
      });
  }
}

export async function previewOrder(
  adminClient: SupabaseClient,
  userId: string,
  input: PreviewOrderRequest,
  config: OrderServiceConfig,
  now: Date = new Date(),
): Promise<OrderPreviewDto> {
  setTimingOperation('preview_order');
  const [cart, profile] = await Promise.all([
    findActiveCartByUser(adminClient, userId),
    findProfileByUserId(adminClient, userId),
  ]);

  if (!profile || !profile.city || !profile.diet) {
    throw new AppError({
      statusCode: 422,
      code: 'PROFILE_INCOMPLETE',
      message: 'Please complete your delivery city and dietary profile before ordering',
    });
  }

  if (!cart) {
    throw new AppError({ statusCode: 409, code: 'EMPTY_CART', message: 'Your cart is empty' });
  }

  const [cartItems, restaurant] = await Promise.all([
    listCartItems(adminClient, cart.id),
    findRestaurantById(adminClient, cart.restaurant_id),
  ]);

  if (cartItems.length === 0) {
    throw new AppError({ statusCode: 409, code: 'EMPTY_CART', message: 'Your cart is empty' });
  }

  if (!restaurant) {
    throw new AppError({
      statusCode: 404,
      code: 'RESTAURANT_NOT_FOUND',
      message: 'Restaurant no longer exists',
    });
  }

  const availability = evaluateRestaurantAvailability(restaurant, now);
  if (!availability.currentlyOpen) {
    throw new AppError({
      statusCode: 409,
      code: 'RESTAURANT_CLOSED',
      message: `${restaurant.name} is currently closed: ${availability.reason}`,
    });
  }

  const dishes = await findDishesByIds(
    adminClient,
    cartItems.map((i) => i.dish_id),
  );
  const dishById = new Map(dishes.map((d) => [d.id, d]));

  let subtotalPaise = 0;
  let maxPrepMinutes = 0;
  const previewItems = [];
  const snapshotItems = [];

  for (const row of cartItems) {
    const dish = dishById.get(row.dish_id);
    if (!dish) {
      throw new AppError({
        statusCode: 409,
        code: 'DISH_UNAVAILABLE',
        message: `Dish ${row.dish_id} is no longer available`,
      });
    }

    const gStart = performance.now();
    assertDishSafe(dish, {
      diet: profile.diet,
      allergens: profile.allergens,
    });
    recordGuardrailDuration(performance.now() - gStart);

    const lineTotalPaise = dish.price_paise * row.quantity;
    subtotalPaise += lineTotalPaise;
    if (dish.prep_minutes > maxPrepMinutes) {
      maxPrepMinutes = dish.prep_minutes;
    }

    previewItems.push({
      id: row.id,
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      allergens: [...(dish.allergens ?? [])],
      spice_level: dish.spice_level,
      prep_minutes: dish.prep_minutes,
      unit_price_paise: dish.price_paise,
      unit_price_inr: paiseToRupees(dish.price_paise),
      quantity: row.quantity,
      line_total_paise: lineTotalPaise,
      line_total_inr: paiseToRupees(lineTotalPaise),
      is_available: dish.is_available,
    });

    snapshotItems.push({
      dish_id: dish.id,
      quantity: row.quantity,
      unit_price_paise: dish.price_paise,
    });
  }

  const deliveryFeePaise = 0;
  const discountPaise = 0;
  const totalPaise = subtotalPaise + deliveryFeePaise - discountPaise;

  const maxBudgetPaise =
    input.max_budget_inr !== undefined ? integerRupeesToPaise(input.max_budget_inr) : null;

  if (maxBudgetPaise !== null && totalPaise > maxBudgetPaise) {
    throw new AppError({
      statusCode: 422,
      code: 'BUDGET_EXCEEDED',
      message: `Order total ₹${paiseToRupees(totalPaise)} exceeds your explicit budget of ₹${input.max_budget_inr}`,
      details: {
        total_paise: totalPaise,
        max_budget_paise: maxBudgetPaise,
      },
    });
  }

  let budgetWarning: string | null = null;
  if (profile.default_budget_paise !== null && totalPaise > profile.default_budget_paise) {
    budgetWarning = `Order total ₹${paiseToRupees(totalPaise)} exceeds your saved default budget of ₹${paiseToRupees(profile.default_budget_paise)}.`;
  }

  const effectiveAddress = normalizeCanonicalAddress(input.delivery_address ?? profile.address);
  const profileAddressSnapshot = normalizeCanonicalAddress(profile.address);
  const effectiveLat = input.latitude ?? profile.latitude ?? null;
  const effectiveLng = input.longitude ?? profile.longitude ?? null;

  const eta = estimateDeliveryEta({
    restaurantLat: restaurant.lat,
    restaurantLng: restaurant.lng,
    restaurantCity: restaurant.city,
    prepMinutes: maxPrepMinutes || 15,
    userLat: effectiveLat,
    userLng: effectiveLng,
  });

  const estimatedMinutes = eta.etaMinutes ?? (maxPrepMinutes || 15) + 15;
  const highValueThresholdPaise = integerRupeesToPaise(config.highValueThresholdInr);
  const requiresHighValueApproval = totalPaise > highValueThresholdPaise;
  const highValueChallenge = requiresHighValueApproval
    ? `hv_${randomBytes(24).toString('base64url')}`
    : null;

  const snapshotHash = computeCheckoutSnapshotHash({
    user_id: userId,
    cart_id: cart.id,
    cart_version: cart.version,
    restaurant_id: restaurant.id,
    items: snapshotItems,
    subtotal_paise: subtotalPaise,
    diet: profile.diet,
    allergens: profile.allergens,
    address: effectiveAddress,
    max_budget_paise: maxBudgetPaise,
  });

  const deliveryAddressSnapshot = {
    city: profile.city,
    address: effectiveAddress,
    latitude: effectiveLat,
    longitude: effectiveLng,
  };

  // Supersede previous unconsumed confirmations on this cart so only the latest preview is active.
  await revokeActiveConfirmationsForCart(adminClient, cart.id, userId);

  const expiresAt = new Date(now.getTime() + config.confirmationTtlSeconds * 1000).toISOString();

  const confirmation = await insertConfirmation(adminClient, {
    user_id: userId,
    cart_id: cart.id,
    cart_version: cart.version,
    approved_total_paise: totalPaise,
    checkout_snapshot: {
      items: snapshotItems,
      subtotal_paise: subtotalPaise,
      diet: profile.diet,
      allergens: [...new Set(profile.allergens)].sort(),
      delivery_address_snapshot: deliveryAddressSnapshot,
      profile_address_snapshot: profileAddressSnapshot,
      max_budget_paise: maxBudgetPaise,
      ...(highValueChallenge ? { high_value_challenge_hash: sha256Hex(highValueChallenge) } : {}),
    },
    snapshot_hash: snapshotHash,
    requires_high_value_approval: requiresHighValueApproval,
    expires_at: expiresAt,
  });

  return {
    confirmation_id: confirmation.id,
    cart_id: cart.id,
    cart_version: cart.version,
    restaurant: toRestaurantDto(restaurant, {
      userLat: effectiveLat,
      userLng: effectiveLng,
      prepMinutes: maxPrepMinutes || 15,
      now,
    }),
    items: previewItems,
    subtotal_paise: subtotalPaise,
    subtotal_inr: paiseToRupees(subtotalPaise),
    delivery_fee_paise: deliveryFeePaise,
    delivery_fee_inr: paiseToRupees(deliveryFeePaise),
    discount_paise: discountPaise,
    discount_inr: paiseToRupees(discountPaise),
    total_paise: totalPaise,
    total_inr: paiseToRupees(totalPaise),
    estimated_delivery_minutes: estimatedMinutes,
    delivery_address: effectiveAddress,
    budget_warning: budgetWarning,
    requires_high_value_approval: requiresHighValueApproval,
    high_value_approved: false,
    high_value_threshold_inr: config.highValueThresholdInr,
    high_value_challenge: highValueChallenge,
    expires_at: expiresAt,
  };
}

export async function approveHighValueConfirmation(
  adminClient: SupabaseClient,
  userId: string,
  confirmationId: string,
  input: ApproveHighValueRequest,
  now: Date = new Date(),
): Promise<{ confirmation_id: string; high_value_approved: true }> {
  const confirmation = await findConfirmationById(adminClient, confirmationId);
  if (!confirmation || confirmation.user_id !== userId) {
    throw new AppError({
      statusCode: 404,
      code: 'CONFIRMATION_INVALID',
      message: 'Confirmation not found for this account',
    });
  }

  if (confirmation.revoked_at) {
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_INVALID',
      message: 'Confirmation has been revoked',
    });
  }

  if (confirmation.used_at) {
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_USED',
      message: 'Confirmation has already been used',
    });
  }

  if (new Date(confirmation.expires_at).getTime() <= now.getTime()) {
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_EXPIRED',
      message: 'Confirmation has expired',
    });
  }

  if (!confirmation.requires_high_value_approval) {
    return { confirmation_id: confirmation.id, high_value_approved: true };
  }

  const storedHash = confirmation.checkout_snapshot.high_value_challenge_hash;
  if (
    typeof storedHash !== 'string' ||
    !constantTimeHashMatch(storedHash, sha256Hex(input.challenge))
  ) {
    throw new AppError({
      statusCode: 403,
      code: 'INVALID_HIGH_VALUE_CHALLENGE',
      message: 'High-value confirmation challenge is invalid',
    });
  }

  const activeCart = await findActiveCartByUser(adminClient, userId);
  if (
    !activeCart ||
    activeCart.id !== confirmation.cart_id ||
    activeCart.version !== confirmation.cart_version
  ) {
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_MISMATCH',
      message: 'Cart changed since preview; please preview the order again',
    });
  }

  await markHighValueApproved(adminClient, confirmation.id, userId);
  return { confirmation_id: confirmation.id, high_value_approved: true };
}

function toOrderItemDto(row: OrderItemDbRow): OrderItemDto {
  const lineTotalPaise = row.unit_price_paise * row.quantity;
  return {
    id: row.id,
    dish_id: row.dish_id,
    dish_name_snapshot: row.dish_name_snapshot,
    unit_price_paise: row.unit_price_paise,
    unit_price_inr: paiseToRupees(row.unit_price_paise),
    quantity: row.quantity,
    line_total_paise: lineTotalPaise,
    line_total_inr: paiseToRupees(lineTotalPaise),
  };
}

function toOrderDto(
  row: OrderDbRow,
  items: OrderItemDbRow[],
  restaurantName: string | null,
): OrderDto {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    restaurant_name: restaurantName,
    confirmation_id: row.confirmation_id,
    status: row.status,
    subtotal_paise: row.subtotal_paise,
    subtotal_inr: paiseToRupees(row.subtotal_paise),
    delivery_fee_paise: row.delivery_fee_paise,
    delivery_fee_inr: paiseToRupees(row.delivery_fee_paise),
    discount_paise: row.discount_paise,
    discount_inr: paiseToRupees(row.discount_paise),
    total_paise: row.total_paise,
    total_inr: paiseToRupees(row.total_paise),
    estimated_delivery_minutes: row.estimated_delivery_minutes,
    delivery_address_snapshot: row.delivery_address_snapshot ?? {},
    cancellation_reason: row.cancellation_reason,
    cancelled_at: row.cancelled_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    items: items.map(toOrderItemDto),
  };
}

/**
 * Places an order atomically through PostgreSQL RPC public.place_order_atomic.
 * Recomputes live snapshot hash before calling RPC so profile/address/price drift is caught immediately.
 */
export async function placeOrder(
  adminClient: SupabaseClient,
  userId: string,
  confirmationId: string,
  now: Date = new Date(),
  diagnostics?: OrderDiagnosticContext,
): Promise<OrderDto> {
  setTimingOperation('place_order');
  // Fetch confirmation, active cart, and profile in parallel (3 round trips -> 1).
  const [confirmation, cart, profile] = await Promise.all([
    findConfirmationById(adminClient, confirmationId),
    findActiveCartByUser(adminClient, userId),
    findProfileByUserId(adminClient, userId),
  ]);
  if (!confirmation || confirmation.user_id !== userId) {
    throw new AppError({
      statusCode: 404,
      code: 'CONFIRMATION_INVALID',
      message: 'Confirmation not found for this account',
    });
  }

  if (!profile || !profile.city || !profile.diet) {
    throw new AppError({
      statusCode: 422,
      code: 'PROFILE_INCOMPLETE',
      message: 'Profile city and diet are required before placing an order',
    });
  }

  if (!cart || cart.id !== confirmation.cart_id) {
    if (confirmation.used_at) {
      throw new AppError({
        statusCode: 409,
        code: 'CONFIRMATION_USED',
        message: 'Confirmation has already been used',
      });
    }
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_MISMATCH',
      message: 'Active cart does not match this confirmation',
    });
  }

  const [cartItems, restaurant] = await Promise.all([
    listCartItems(adminClient, cart.id),
    findRestaurantById(adminClient, cart.restaurant_id),
  ]);

  if (!restaurant) {
    throw new AppError({
      statusCode: 404,
      code: 'RESTAURANT_NOT_FOUND',
      message: 'Restaurant no longer exists',
    });
  }

  const availability = evaluateRestaurantAvailability(restaurant, now);
  const dishes = await findDishesByIds(
    adminClient,
    cartItems.map((i) => i.dish_id),
  );
  const dishById = new Map(dishes.map((d) => [d.id, d]));

  let subtotalPaise = 0;
  let maxPrepMinutes = 0;
  const snapshotItems = [];

  for (const row of cartItems) {
    const dish = dishById.get(row.dish_id);
    if (!dish) {
      throw new AppError({
        statusCode: 409,
        code: 'DISH_UNAVAILABLE',
        message: `Dish ${row.dish_id} is no longer available`,
      });
    }
    subtotalPaise += dish.price_paise * row.quantity;
    if (dish.prep_minutes > maxPrepMinutes) {
      maxPrepMinutes = dish.prep_minutes;
    }
    snapshotItems.push({
      dish_id: dish.id,
      quantity: row.quantity,
      unit_price_paise: dish.price_paise,
    });
  }

  const snapAddrObj =
    (confirmation.checkout_snapshot.delivery_address_snapshot as
      | { address?: string | null; latitude?: number | null; longitude?: number | null }
      | undefined) ?? {};
  const hasProfileAddrSnap = Object.prototype.hasOwnProperty.call(
    confirmation.checkout_snapshot,
    'profile_address_snapshot',
  );
  const snapProfileAddress = hasProfileAddrSnap
    ? normalizeCanonicalAddress(
        confirmation.checkout_snapshot.profile_address_snapshot as string | null | undefined,
      )
    : undefined;
  const liveProfileAddress = normalizeCanonicalAddress(profile.address);

  // Detect real saved-address drift since preview (when snapshot recorded it).
  if (hasProfileAddrSnap && snapProfileAddress !== liveProfileAddress) {
    diagnostics?.logger?.warn(
      {
        requestId: diagnostics.requestId,
        confirmationId,
        diffFields: ['profile_address'],
      },
      'Checkout snapshot mismatch detected before RPC',
    );
    throw new AppError({
      statusCode: 409,
      code: 'CONFIRMATION_MISMATCH',
      message: 'Your saved delivery address changed since preview; please preview the order again',
    });
  }

  // Use the exact previewed effective address (handles explicit delivery_address overrides
  // like "deliver to Office" without breaking snapshot verification against profile.address!).
  const effectiveAddress = normalizeCanonicalAddress(snapAddrObj.address ?? profile.address);

  const maxBudgetPaise =
    typeof confirmation.checkout_snapshot.max_budget_paise === 'number'
      ? confirmation.checkout_snapshot.max_budget_paise
      : null;

  const expectedHash = computeCheckoutSnapshotHash({
    user_id: userId,
    cart_id: cart.id,
    cart_version: cart.version,
    restaurant_id: restaurant.id,
    items: snapshotItems,
    subtotal_paise: subtotalPaise,
    diet: profile.diet,
    allergens: profile.allergens,
    address: effectiveAddress,
    max_budget_paise: maxBudgetPaise,
  });

  if (expectedHash !== confirmation.snapshot_hash) {
    const diffFields: string[] = [];
    if (cart.version !== confirmation.cart_version) diffFields.push('cart_version');
    if (subtotalPaise !== confirmation.approved_total_paise) diffFields.push('subtotal_paise');
    if (profile.diet !== confirmation.checkout_snapshot.diet) diffFields.push('diet');
    const snapAllergens = Array.isArray(confirmation.checkout_snapshot.allergens)
      ? [...new Set(confirmation.checkout_snapshot.allergens as string[])].sort().join(',')
      : '';
    if ([...new Set(profile.allergens)].sort().join(',') !== snapAllergens) {
      diffFields.push('allergens');
    }
    diagnostics?.logger?.warn(
      {
        requestId: diagnostics.requestId,
        confirmationId,
        diffFields,
        cartVersion: cart.version,
        confCartVersion: confirmation.cart_version,
      },
      'Checkout snapshot hash mismatch detected before RPC',
    );
  }

  const eta = estimateDeliveryEta({
    restaurantLat: restaurant.lat,
    restaurantLng: restaurant.lng,
    restaurantCity: restaurant.city,
    prepMinutes: maxPrepMinutes || 15,
    userLat: snapAddrObj.latitude ?? profile.latitude ?? null,
    userLng: snapAddrObj.longitude ?? profile.longitude ?? null,
  });

  const rpcStart = performance.now();
  const { data: orderId, error } = await adminClient.rpc('place_order_atomic', {
    p_user_id: userId,
    p_confirmation_id: confirmationId,
    p_expected_snapshot_hash: expectedHash,
    p_restaurant_currently_open: availability.currentlyOpen,
    p_estimated_delivery_minutes: eta.etaMinutes ?? (maxPrepMinutes || 15) + 15,
  });
  recordCheckoutRpcDuration(performance.now() - rpcStart);

  if (error || typeof orderId !== 'string') {
    throw mapRpcError(
      error ?? { message: 'CHECKOUT_FAILED: Failed to create order' },
      'place_order_atomic',
      diagnostics,
    );
  }

  return getOrder(adminClient, userId, orderId, now);
}

async function advanceAndSyncOrder(
  adminClient: SupabaseClient,
  order: OrderDbRow,
  now: Date,
  lifecycleOptions?: OrderLifecycleOptions,
): Promise<OrderDbRow> {
  const transitions = getPendingOrderTransitions(order.status, order.created_at, now, {
    ...lifecycleOptions,
    estimatedDeliveryMinutes: order.estimated_delivery_minutes,
  });
  let current = order;

  for (const nextStatus of transitions) {
    const advanced = await advanceOrderStatusStep(
      adminClient,
      current.id,
      current.status,
      nextStatus,
    );
    if (!advanced) {
      // Another concurrent read or cancel won the race; stop advancing and re-read.
      const fresh = await findOrderByIdAndUser(adminClient, current.id, current.user_id);
      return fresh ?? current;
    }
    current = { ...current, status: nextStatus };
  }

  return current;
}

export async function listOrders(
  adminClient: SupabaseClient,
  userId: string,
  now: Date = new Date(),
  lifecycleOptions?: OrderLifecycleOptions,
): Promise<OrderDto[]> {
  setTimingOperation('list_orders');
  const rawOrders = await listOrdersByUser(adminClient, userId);
  if (rawOrders.length === 0) return [];

  const syncedOrders = await Promise.all(
    rawOrders.map((order) => advanceAndSyncOrder(adminClient, order, now, lifecycleOptions)),
  );
  const allItems = await listOrderItemsByOrderIds(
    adminClient,
    syncedOrders.map((o) => o.id),
  );

  const itemsByOrder = new Map<string, OrderItemDbRow[]>();
  for (const item of allItems) {
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push(item);
    itemsByOrder.set(item.order_id, list);
  }

  const uniqueRestaurantIds = [...new Set(syncedOrders.map((o) => o.restaurant_id))];
  const restaurantPairs = await Promise.all(
    uniqueRestaurantIds.map(async (id) => [id, await findRestaurantById(adminClient, id)] as const),
  );
  const restNameById = new Map(restaurantPairs.map(([id, r]) => [id, r?.name ?? null]));

  return syncedOrders.map((order) =>
    toOrderDto(
      order,
      itemsByOrder.get(order.id) ?? [],
      restNameById.get(order.restaurant_id) ?? null,
    ),
  );
}

export async function getOrder(
  adminClient: SupabaseClient,
  userId: string,
  orderId: string,
  now: Date = new Date(),
  lifecycleOptions?: OrderLifecycleOptions,
): Promise<OrderDto> {
  setTimingOperation('get_order');
  const existing = await findOrderByIdAndUser(adminClient, orderId, userId);
  if (!existing) {
    throw new AppError({
      statusCode: 404,
      code: 'ORDER_NOT_FOUND',
      message: 'Order not found for this account',
    });
  }

  const synced = await advanceAndSyncOrder(adminClient, existing, now, lifecycleOptions);
  const [items, restaurant] = await Promise.all([
    listOrderItemsByOrderIds(adminClient, [synced.id]),
    findRestaurantById(adminClient, synced.restaurant_id),
  ]);

  return toOrderDto(synced, items, restaurant?.name ?? null);
}

export async function cancelOrder(
  adminClient: SupabaseClient,
  userId: string,
  orderId: string,
  input: CancelOrderRequest,
  now: Date = new Date(),
  diagnostics?: OrderDiagnosticContext,
  lifecycleOptions?: OrderLifecycleOptions,
): Promise<OrderDto> {
  setTimingOperation('cancel_order');
  // Bring status up to date before attempting atomic cancellation inside Postgres.
  const existing = await findOrderByIdAndUser(adminClient, orderId, userId);
  if (!existing) {
    throw new AppError({
      statusCode: 404,
      code: 'ORDER_NOT_FOUND',
      message: 'Order not found for this account',
    });
  }
  await advanceAndSyncOrder(adminClient, existing, now, lifecycleOptions);

  const rpcStart = performance.now();
  const { data, error } = await adminClient.rpc('cancel_order_atomic', {
    p_user_id: userId,
    p_order_id: orderId,
    p_reason: input.reason ?? null,
  });
  recordCheckoutRpcDuration(performance.now() - rpcStart);

  if (error || !data) {
    throw mapRpcError(
      error ?? { message: 'ORDER_NOT_CANCELLABLE: Could not cancel order' },
      'cancel_order_atomic',
      diagnostics,
    );
  }

  const cancelledRow = data as OrderDbRow;
  const [items, restaurant] = await Promise.all([
    listOrderItemsByOrderIds(adminClient, [cancelledRow.id]),
    findRestaurantById(adminClient, cancelledRow.restaurant_id),
  ]);

  return toOrderDto(cancelledRow, items, restaurant?.name ?? null);
}
