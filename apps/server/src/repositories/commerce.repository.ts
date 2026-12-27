import type { SupabaseClient } from '@supabase/supabase-js';
import type { OrderStatus } from '@twiggy/shared';
import { measureDbCall } from '../utils/requestTiming.js';

export interface CartDbRow {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  status: 'active' | 'converted' | 'abandoned';
  version: number;
  created_at: string;
  updated_at: string;
}

export interface CartItemDbRow {
  id: string;
  cart_id: string;
  restaurant_id: string;
  dish_id: string;
  quantity: number;
  created_at: string;
  updated_at: string;
}

export interface ConfirmationDbRow {
  id: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  approved_total_paise: number;
  checkout_snapshot: Record<string, unknown>;
  snapshot_hash: string;
  requires_high_value_approval: boolean;
  high_value_approved: boolean;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}

export interface OrderDbRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  confirmation_id: string;
  checkout_group_id?: string | null;
  status: OrderStatus;
  subtotal_paise: number;
  delivery_fee_paise: number;
  discount_paise: number;
  total_paise: number;
  delivery_address_snapshot: Record<string, unknown>;
  estimated_delivery_minutes: number;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderItemDbRow {
  id: string;
  order_id: string;
  dish_id: string;
  dish_name_snapshot: string;
  unit_price_paise: number;
  quantity: number;
  created_at: string;
}

const CART_COLUMNS = 'id, user_id, restaurant_id, status, version, created_at, updated_at';
const CART_ITEM_COLUMNS = 'id, cart_id, restaurant_id, dish_id, quantity, created_at, updated_at';
const CONFIRMATION_COLUMNS =
  'id, user_id, cart_id, cart_version, approved_total_paise, checkout_snapshot, snapshot_hash, requires_high_value_approval, high_value_approved, created_at, expires_at, used_at, revoked_at';
const ORDER_COLUMNS =
  'id, user_id, restaurant_id, confirmation_id, checkout_group_id, status, subtotal_paise, delivery_fee_paise, discount_paise, total_paise, delivery_address_snapshot, estimated_delivery_minutes, cancellation_reason, cancelled_at, created_at, updated_at';
const ORDER_ITEM_COLUMNS =
  'id, order_id, dish_id, dish_name_snapshot, unit_price_paise, quantity, created_at';

export async function findActiveCartByUser(
  adminClient: SupabaseClient,
  userId: string,
): Promise<CartDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('carts')
      .select(CART_COLUMNS)
      .eq('user_id', userId)
      .eq('status', 'active')
      .maybeSingle(),
  );

  if (error) throw error;
  return data as CartDbRow | null;
}

/**
 * Safely creates an active cart under concurrency: handles Postgres 23505
 * (partial unique index carts_one_active_per_user_idx) by re-reading the winner row.
 */
export async function createActiveCart(
  adminClient: SupabaseClient,
  userId: string,
  restaurantId: string | null,
): Promise<CartDbRow> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('carts')
      .insert({ user_id: userId, restaurant_id: restaurantId, status: 'active' })
      .select(CART_COLUMNS)
      .single(),
  );

  if (!error && data) {
    return data as CartDbRow;
  }

  if (error?.code === '23505') {
    const existing = await findActiveCartByUser(adminClient, userId);
    if (existing) return existing;
  }

  throw error ?? new Error('Failed to create active cart');
}

export async function listCartItems(
  adminClient: SupabaseClient,
  cartId: string,
): Promise<CartItemDbRow[]> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('cart_items')
      .select(CART_ITEM_COLUMNS)
      .eq('cart_id', cartId)
      .order('dish_id', { ascending: true }),
  );

  if (error) throw error;
  return (data ?? []) as CartItemDbRow[];
}

export async function findCartItemByDish(
  adminClient: SupabaseClient,
  cartId: string,
  dishId: string,
): Promise<CartItemDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('cart_items')
      .select(CART_ITEM_COLUMNS)
      .eq('cart_id', cartId)
      .eq('dish_id', dishId)
      .maybeSingle(),
  );

  if (error) throw error;
  return data as CartItemDbRow | null;
}

export async function insertCartItem(
  adminClient: SupabaseClient,
  input: { cart_id: string; restaurant_id: string; dish_id: string; quantity: number },
): Promise<CartItemDbRow> {
  const { data, error } = await measureDbCall(() =>
    adminClient.from('cart_items').insert(input).select(CART_ITEM_COLUMNS).single(),
  );

  if (error) throw error;
  return data as CartItemDbRow;
}

export async function updateCartItemQuantity(
  adminClient: SupabaseClient,
  cartItemId: string,
  quantity: number,
): Promise<CartItemDbRow> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('cart_items')
      .update({ quantity })
      .eq('id', cartItemId)
      .select(CART_ITEM_COLUMNS)
      .single(),
  );

  if (error) throw error;
  return data as CartItemDbRow;
}

export async function deleteCartItem(
  adminClient: SupabaseClient,
  cartId: string,
  dishId: string,
): Promise<boolean> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('cart_items')
      .delete()
      .eq('cart_id', cartId)
      .eq('dish_id', dishId)
      .select('id'),
  );

  if (error) throw error;
  return (data ?? []).length > 0;
}

export async function clearAndAbandonCart(
  adminClient: SupabaseClient,
  cartId: string,
  userId: string,
): Promise<void> {
  const { error: delError } = await measureDbCall(() =>
    adminClient.from('cart_items').delete().eq('cart_id', cartId),
  );
  if (delError) throw delError;

  const { error: updError } = await measureDbCall(() =>
    adminClient
      .from('carts')
      .update({ status: 'abandoned' })
      .eq('id', cartId)
      .eq('user_id', userId),
  );
  if (updError) throw updError;
}

export async function revokeActiveConfirmationsForCart(
  adminClient: SupabaseClient,
  cartId: string,
  userId: string,
): Promise<void> {
  const { error } = await measureDbCall(() =>
    adminClient
      .from('confirmations')
      .update({ revoked_at: new Date().toISOString() })
      .eq('cart_id', cartId)
      .eq('user_id', userId)
      .is('used_at', null)
      .is('revoked_at', null),
  );

  if (error) throw error;
}

export async function insertConfirmation(
  adminClient: SupabaseClient,
  input: {
    user_id: string;
    cart_id: string;
    cart_version: number;
    approved_total_paise: number;
    checkout_snapshot: Record<string, unknown>;
    snapshot_hash: string;
    requires_high_value_approval: boolean;
    expires_at: string;
  },
): Promise<ConfirmationDbRow> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('confirmations')
      .insert({
        ...input,
        high_value_approved: false,
      })
      .select(CONFIRMATION_COLUMNS)
      .single(),
  );

  if (error) throw error;
  return data as ConfirmationDbRow;
}

export async function findConfirmationById(
  adminClient: SupabaseClient,
  confirmationId: string,
): Promise<ConfirmationDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('confirmations')
      .select(CONFIRMATION_COLUMNS)
      .eq('id', confirmationId)
      .maybeSingle(),
  );

  if (error) throw error;
  return data as ConfirmationDbRow | null;
}

export async function markHighValueApproved(
  adminClient: SupabaseClient,
  confirmationId: string,
  userId: string,
): Promise<ConfirmationDbRow> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('confirmations')
      .update({ high_value_approved: true })
      .eq('id', confirmationId)
      .eq('user_id', userId)
      .is('used_at', null)
      .is('revoked_at', null)
      .select(CONFIRMATION_COLUMNS)
      .single(),
  );

  if (error) throw error;
  return data as ConfirmationDbRow;
}

export async function listOrdersByUser(
  adminClient: SupabaseClient,
  userId: string,
): Promise<OrderDbRow[]> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('orders')
      .select(ORDER_COLUMNS)
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
  );

  if (error) throw error;
  return (data ?? []) as OrderDbRow[];
}

export async function findOrderByIdAndUser(
  adminClient: SupabaseClient,
  orderId: string,
  userId: string,
): Promise<OrderDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('orders')
      .select(ORDER_COLUMNS)
      .eq('id', orderId)
      .eq('user_id', userId)
      .maybeSingle(),
  );

  if (error) throw error;
  return data as OrderDbRow | null;
}

export async function listOrderItemsByOrderIds(
  adminClient: SupabaseClient,
  orderIds: ReadonlyArray<string>,
): Promise<OrderItemDbRow[]> {
  if (orderIds.length === 0) return [];
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('order_items')
      .select(ORDER_ITEM_COLUMNS)
      .in('order_id', [...orderIds])
      .order('dish_id', { ascending: true }),
  );

  if (error) throw error;
  return (data ?? []) as OrderItemDbRow[];
}

export async function advanceOrderStatusStep(
  adminClient: SupabaseClient,
  orderId: string,
  fromStatus: OrderStatus,
  toStatus: OrderStatus,
): Promise<boolean> {
  const { data, error } = await measureDbCall(() =>
    adminClient
      .from('orders')
      .update({ status: toStatus })
      .eq('id', orderId)
      .eq('status', fromStatus)
      .select('id'),
  );

  if (error) return false;
  return (data ?? []).length > 0;
}
