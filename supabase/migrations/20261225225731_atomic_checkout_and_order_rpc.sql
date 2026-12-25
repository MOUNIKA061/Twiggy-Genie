-- Migration 5: Atomic checkout & cancellation RPC functions (backend service_role only).
--
-- Security posture:
-- - SECURITY INVOKER with search_path = '' and fully qualified public.* references.
-- - Explicitly revoked from PUBLIC, anon, and authenticated.
-- - Granted exclusively to service_role (backend enforces authenticated caller identity).
-- - Consistent lock order: confirmations -> carts -> profiles -> restaurants -> dishes (by id)
--   to prevent deadlocks under concurrent requests.

create or replace function public.place_order_atomic(
  p_user_id uuid,
  p_confirmation_id uuid,
  p_expected_snapshot_hash text,
  p_restaurant_currently_open boolean,
  p_estimated_delivery_minutes integer
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conf public.confirmations%rowtype;
  v_cart public.carts%rowtype;
  v_profile public.profiles%rowtype;
  v_rest public.restaurants%rowtype;
  v_item record;
  v_item_count integer := 0;
  v_subtotal_paise integer := 0;
  v_max_budget_paise integer;
  v_order_id uuid;
  v_address_snapshot jsonb;
begin
  -- 1. Lock confirmation row FOR UPDATE and validate ownership/state.
  select * into v_conf
    from public.confirmations
   where id = p_confirmation_id
     for update;

  if not found or v_conf.user_id <> p_user_id then
    raise exception 'CONFIRMATION_INVALID: Confirmation not found for this user'
      using errcode = 'P0001';
  end if;

  if v_conf.revoked_at is not null then
    raise exception 'CONFIRMATION_INVALID: Confirmation has been revoked'
      using errcode = 'P0001';
  end if;

  if v_conf.used_at is not null then
    raise exception 'CONFIRMATION_USED: Confirmation has already been used'
      using errcode = 'P0001';
  end if;

  if v_conf.expires_at <= now() then
    raise exception 'CONFIRMATION_EXPIRED: Confirmation has expired'
      using errcode = 'P0001';
  end if;

  if v_conf.requires_high_value_approval and not v_conf.high_value_approved then
    raise exception 'HIGH_VALUE_APPROVAL_REQUIRED: Additional confirmation required above threshold'
      using errcode = 'P0001';
  end if;

  -- 2. Lock cart row FOR UPDATE and verify active status & exact cart_version.
  select * into v_cart
    from public.carts
   where id = v_conf.cart_id
     for update;

  if not found or v_cart.user_id <> p_user_id or v_cart.status <> 'active' then
    raise exception 'CONFIRMATION_MISMATCH: Cart is no longer active'
      using errcode = 'P0001';
  end if;

  if v_cart.version <> v_conf.cart_version then
    raise exception 'CONFIRMATION_MISMATCH: Cart has been modified since preview'
      using errcode = 'P0001';
  end if;

  -- 3. Lock profile row FOR SHARE to revalidate latest saved safety preferences.
  select * into v_profile
    from public.profiles
   where user_id = p_user_id
     for share;

  if not found or v_profile.city is null or v_profile.diet is null then
    raise exception 'PROFILE_INCOMPLETE: Profile city and diet are required before ordering'
      using errcode = 'P0001';
  end if;

  -- Verify deterministic snapshot hash matches the latest recomputed checkout context.
  if v_conf.snapshot_hash <> p_expected_snapshot_hash then
    raise exception 'CONFIRMATION_MISMATCH: Checkout details or preferences changed since preview'
      using errcode = 'P0001';
  end if;

  -- 4. Lock restaurant row FOR SHARE and verify availability.
  select * into v_rest
    from public.restaurants
   where id = v_cart.restaurant_id
     for share;

  if not found or not v_rest.is_open or not p_restaurant_currently_open then
    raise exception 'RESTAURANT_CLOSED: Restaurant is currently closed'
      using errcode = 'P0001';
  end if;

  -- 5. Lock cart dishes deterministically by dish_id, revalidate safety, and sum live prices.
  for v_item in
    select
      ci.dish_id,
      ci.quantity,
      d.name,
      d.price_paise,
      d.veg_type,
      d.jain_friendly,
      d.allergens,
      d.is_available
    from public.cart_items ci
    join public.dishes d on d.id = ci.dish_id and d.restaurant_id = ci.restaurant_id
    where ci.cart_id = v_cart.id
    order by ci.dish_id asc
    for share of d
  loop
    v_item_count := v_item_count + 1;

    if not v_item.is_available then
      raise exception 'DISH_UNAVAILABLE: Dish % is no longer available', v_item.dish_id
        using errcode = 'P0001';
    end if;

    -- Diet check matching shared guardrail rules.
    if (v_profile.diet = 'jain' and (v_item.veg_type <> 'veg' or not v_item.jain_friendly))
       or (v_profile.diet = 'veg' and v_item.veg_type <> 'veg')
       or (v_profile.diet = 'eggetarian' and v_item.veg_type not in ('veg', 'egg')) then
      raise exception 'DIET_CONFLICT: Dish % conflicts with % diet', v_item.dish_id, v_profile.diet
        using errcode = 'P0001';
    end if;

    -- Allergen overlap check.
    if v_item.allergens is null then
      raise exception 'ALLERGEN_INFORMATION_UNKNOWN: Dish % lacks allergen info', v_item.dish_id
        using errcode = 'P0001';
    end if;

    if cardinality(v_profile.allergens) > 0 and v_item.allergens && v_profile.allergens then
      raise exception 'ALLERGEN_CONFLICT: Dish % contains a restricted allergen', v_item.dish_id
        using errcode = 'P0001';
    end if;

    v_subtotal_paise := v_subtotal_paise + (v_item.price_paise * v_item.quantity);
  end loop;

  if v_item_count = 0 then
    raise exception 'EMPTY_CART: Cart contains no items'
      using errcode = 'P0001';
  end if;

  -- Verify authoritative live total matches approved preview total.
  if v_subtotal_paise <> v_conf.approved_total_paise then
    raise exception 'CONFIRMATION_MISMATCH: Menu prices changed since preview'
      using errcode = 'P0001';
  end if;

  -- Revalidate explicit max budget if recorded in preview snapshot.
  if (v_conf.checkout_snapshot ? 'max_budget_paise')
     and jsonb_typeof(v_conf.checkout_snapshot -> 'max_budget_paise') = 'number' then
    v_max_budget_paise := (v_conf.checkout_snapshot ->> 'max_budget_paise')::integer;
    if v_subtotal_paise > v_max_budget_paise then
      raise exception 'BUDGET_EXCEEDED: Order total exceeds explicit budget'
        using errcode = 'P0001';
    end if;
  end if;

  if p_estimated_delivery_minutes is null or p_estimated_delivery_minutes <= 0 then
    raise exception 'INVALID_ETA: Estimated delivery minutes must be positive'
      using errcode = 'P0001';
  end if;

  v_address_snapshot := coalesce(
    v_conf.checkout_snapshot -> 'delivery_address_snapshot',
    jsonb_build_object('city', v_profile.city, 'address', v_profile.address)
  );

  -- 6. Create order, snapshot items, consume confirmation, and clear/convert cart atomically.
  insert into public.orders (
    user_id,
    restaurant_id,
    confirmation_id,
    status,
    subtotal_paise,
    delivery_fee_paise,
    discount_paise,
    total_paise,
    delivery_address_snapshot,
    estimated_delivery_minutes
  ) values (
    p_user_id,
    v_cart.restaurant_id,
    v_conf.id,
    'PLACED',
    v_subtotal_paise,
    0,
    0,
    v_subtotal_paise,
    v_address_snapshot,
    p_estimated_delivery_minutes
  )
  returning id into v_order_id;

  insert into public.order_items (
    order_id,
    dish_id,
    dish_name_snapshot,
    unit_price_paise,
    quantity
  )
  select
    v_order_id,
    ci.dish_id,
    d.name,
    d.price_paise,
    ci.quantity
  from public.cart_items ci
  join public.dishes d on d.id = ci.dish_id and d.restaurant_id = ci.restaurant_id
  where ci.cart_id = v_cart.id
  order by ci.dish_id asc;

  update public.confirmations
     set used_at = now()
   where id = v_conf.id;

  delete from public.cart_items
   where cart_id = v_cart.id;

  update public.carts
     set status = 'converted'
   where id = v_cart.id;

  return v_order_id;
end;
$$;

create or replace function public.cancel_order_atomic(
  p_user_id uuid,
  p_order_id uuid,
  p_reason text default null
)
returns public.orders
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found or v_order.user_id <> p_user_id then
    raise exception 'ORDER_NOT_FOUND: Order not found for this user'
      using errcode = 'P0001';
  end if;

  if v_order.status not in ('PLACED', 'ACCEPTED') then
    raise exception 'ORDER_NOT_CANCELLABLE: Order in status % cannot be cancelled', v_order.status
      using errcode = 'P0001';
  end if;

  update public.orders
     set status = 'CANCELLED',
         cancelled_at = now(),
         cancellation_reason = p_reason
   where id = v_order.id
  returning * into v_order;

  return v_order;
end;
$$;

revoke all on function
  public.place_order_atomic(uuid, uuid, text, boolean, integer),
  public.cancel_order_atomic(uuid, uuid, text)
from public, anon, authenticated;

grant execute on function
  public.place_order_atomic(uuid, uuid, text, boolean, integer),
  public.cancel_order_atomic(uuid, uuid, text)
to service_role;
