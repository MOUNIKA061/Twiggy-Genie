-- Migration 6 (Phase 8): Multi-restaurant cart & atomic grouped checkout.
-- FORWARD-ONLY & NON-DESTRUCTIVE:
-- - Does NOT drop existing orders, order_items, carts, confirmations, or profiles.
-- - Existing single-restaurant carts keep their restaurant_id values intact.
-- - Existing orders remain accessible with nullable checkout_group_id.
-- - Incompatible unconsumed legacy confirmations are safely revoked so customers
--   receive a fresh grouped preview before placing orders under the new schema.
-- - DO NOT apply to Supabase Cloud without explicit developer approval.

-- 1. Parent entity connecting one confirmation to 1..N per-restaurant orders.
create table if not exists public.checkout_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (user_id) on delete restrict,
  confirmation_id uuid not null unique references public.confirmations (id) on delete restrict,
  status text not null default 'PLACED',
  subtotal_paise integer not null check (subtotal_paise > 0),
  delivery_fee_paise integer not null default 0 check (delivery_fee_paise >= 0),
  discount_paise integer not null default 0 check (discount_paise >= 0),
  total_paise integer not null check (total_paise >= 0 and total_paise = subtotal_paise + delivery_fee_paise - discount_paise),
  order_count integer not null default 1 check (order_count >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint checkout_groups_status_check
    check (status in ('PLACED', 'PARTIALLY_CANCELLED', 'CANCELLED', 'COMPLETED'))
);

create index if not exists checkout_groups_user_created_idx
  on public.checkout_groups (user_id, created_at desc);

-- RLS & least-privilege grants (backend service_role creates groups; users can only read their own).
alter table public.checkout_groups enable row level security;

revoke all on table public.checkout_groups from public, anon, authenticated;
grant select on table public.checkout_groups to authenticated;
grant all on table public.checkout_groups to service_role;

create policy checkout_groups_select_own
  on public.checkout_groups
  for select
  to authenticated
  using (user_id = (select auth.uid()));

-- 2. Link orders to optional checkout_group_id and allow multiple orders per confirmation
--    (one order per restaurant within a grouped checkout).
alter table public.orders
  add column if not exists checkout_group_id uuid references public.checkout_groups (id) on delete restrict;

create index if not exists orders_checkout_group_id_idx
  on public.orders (checkout_group_id)
  where checkout_group_id is not null;

-- Drop single-order-per-confirmation UNIQUE constraint (uniqueness is now enforced on
-- checkout_groups.confirmation_id AND orders(confirmation_id, restaurant_id)).
alter table public.orders
  drop constraint if exists orders_confirmation_id_key;

create unique index if not exists orders_confirmation_restaurant_unique_idx
  on public.orders (confirmation_id, restaurant_id);

-- 3. Relax carts & cart_items from single-restaurant to multi-restaurant while keeping
--    declarative cart_items_dish_restaurant_fk guaranteeing every item matches its true restaurant.
alter table public.cart_items
  drop constraint if exists cart_items_cart_restaurant_fk;

alter table public.cart_items
  add constraint cart_items_cart_id_fk
  foreign key (cart_id) references public.carts (id) on delete cascade;

alter table public.carts
  drop constraint if exists carts_id_restaurant_unique;

alter table public.carts
  alter column restaurant_id drop not null;

-- Safely revoke any stale unconsumed confirmations created under the single-restaurant schema.
update public.confirmations
   set revoked_at = now()
 where used_at is null
   and revoked_at is null
   and not (checkout_snapshot ? 'restaurant_groups');

-- 4. Atomic multi-restaurant checkout RPC (service_role only).
--    Creates 1 checkout_groups row + N per-restaurant orders + immutable order_items snapshots,
--    consumes the confirmation, and converts/clears the cart in a single transaction.
--    If ANY restaurant or dish fails validation, the entire transaction rolls back cleanly.
create or replace function public.place_multi_order_atomic(
  p_user_id uuid,
  p_confirmation_id uuid,
  p_expected_snapshot_hash text,
  p_restaurant_open_map jsonb,
  p_restaurant_eta_map jsonb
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
  v_rest record;
  v_item record;
  v_total_items integer := 0;
  v_grand_subtotal_paise integer := 0;
  v_max_budget_paise integer;
  v_group_id uuid;
  v_order_id uuid;
  v_rest_subtotal_paise integer;
  v_rest_eta integer;
  v_rest_count integer := 0;
  v_address_snapshot jsonb;
begin
  -- 1. Lock confirmation FOR UPDATE and verify ownership/state.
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

  -- 2. Lock cart FOR UPDATE and verify active status & cart_version.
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

  -- 3. Lock profile FOR SHARE and verify snapshot hash.
  select * into v_profile
    from public.profiles
   where user_id = p_user_id
     for share;

  if not found or v_profile.city is null or v_profile.diet is null then
    raise exception 'PROFILE_INCOMPLETE: Profile city and diet are required before ordering'
      using errcode = 'P0001';
  end if;

  if v_conf.snapshot_hash <> p_expected_snapshot_hash then
    raise exception 'CONFIRMATION_MISMATCH: Checkout details or preferences changed since preview'
      using errcode = 'P0001';
  end if;

  -- 4. Lock every restaurant represented in the cart deterministically by restaurant_id.
  for v_rest in
    select r.id, r.is_open
      from public.restaurants r
     where r.id in (select distinct ci.restaurant_id from public.cart_items ci where ci.cart_id = v_cart.id)
     order by r.id asc
     for share of r
  loop
    v_rest_count := v_rest_count + 1;
    if not v_rest.is_open or coalesce((p_restaurant_open_map ->> v_rest.id)::boolean, false) = false then
      raise exception 'RESTAURANT_CLOSED: Restaurant % is currently closed', v_rest.id
        using errcode = 'P0001';
    end if;
  end loop;

  if v_rest_count = 0 then
    raise exception 'EMPTY_CART: Cart contains no items'
      using errcode = 'P0001';
  end if;

  -- 5. Lock every cart dish deterministically by dish_id, revalidate safety, sum combined total.
  for v_item in
    select
      ci.dish_id,
      ci.restaurant_id,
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
    v_total_items := v_total_items + 1;

    if not v_item.is_available then
      raise exception 'DISH_UNAVAILABLE: Dish % is no longer available', v_item.dish_id
        using errcode = 'P0001';
    end if;

    if (v_profile.diet = 'jain' and (v_item.veg_type <> 'veg' or not v_item.jain_friendly))
       or (v_profile.diet = 'veg' and v_item.veg_type <> 'veg')
       or (v_profile.diet = 'eggetarian' and v_item.veg_type not in ('veg', 'egg')) then
      raise exception 'DIET_CONFLICT: Dish % conflicts with % diet', v_item.dish_id, v_profile.diet
        using errcode = 'P0001';
    end if;

    if v_item.allergens is null then
      raise exception 'ALLERGEN_INFORMATION_UNKNOWN: Dish % lacks allergen info', v_item.dish_id
        using errcode = 'P0001';
    end if;

    if cardinality(v_profile.allergens) > 0 and v_item.allergens && v_profile.allergens then
      raise exception 'ALLERGEN_CONFLICT: Dish % contains a restricted allergen', v_item.dish_id
        using errcode = 'P0001';
    end if;

    v_grand_subtotal_paise := v_grand_subtotal_paise + (v_item.price_paise * v_item.quantity);
  end loop;

  if v_total_items = 0 then
    raise exception 'EMPTY_CART: Cart contains no items'
      using errcode = 'P0001';
  end if;

  if v_grand_subtotal_paise <> v_conf.approved_total_paise then
    raise exception 'CONFIRMATION_MISMATCH: Menu prices changed since preview'
      using errcode = 'P0001';
  end if;

  if (v_conf.checkout_snapshot ? 'max_budget_paise')
     and jsonb_typeof(v_conf.checkout_snapshot -> 'max_budget_paise') = 'number' then
    v_max_budget_paise := (v_conf.checkout_snapshot ->> 'max_budget_paise')::integer;
    if v_grand_subtotal_paise > v_max_budget_paise then
      raise exception 'BUDGET_EXCEEDED: Combined checkout total exceeds explicit budget'
        using errcode = 'P0001';
    end if;
  end if;

  v_address_snapshot := coalesce(
    v_conf.checkout_snapshot -> 'delivery_address_snapshot',
    jsonb_build_object('city', v_profile.city, 'address', v_profile.address)
  );

  -- 6. Insert parent checkout group.
  insert into public.checkout_groups (
    user_id,
    confirmation_id,
    status,
    subtotal_paise,
    delivery_fee_paise,
    discount_paise,
    total_paise,
    order_count
  ) values (
    p_user_id,
    v_conf.id,
    'PLACED',
    v_grand_subtotal_paise,
    0,
    0,
    v_grand_subtotal_paise,
    v_rest_count
  )
  returning id into v_group_id;

  -- 7. Insert one order + immutable order_items snapshot per restaurant.
  for v_rest in
    select distinct ci.restaurant_id
      from public.cart_items ci
     where ci.cart_id = v_cart.id
     order by ci.restaurant_id asc
  loop
    select sum(d.price_paise * ci.quantity)::integer into v_rest_subtotal_paise
      from public.cart_items ci
      join public.dishes d on d.id = ci.dish_id and d.restaurant_id = ci.restaurant_id
     where ci.cart_id = v_cart.id
       and ci.restaurant_id = v_rest.restaurant_id;

    v_rest_eta := coalesce((p_restaurant_eta_map ->> v_rest.restaurant_id)::integer, 30);
    if v_rest_eta <= 0 then
      raise exception 'INVALID_ETA: Estimated delivery minutes must be positive for %', v_rest.restaurant_id
        using errcode = 'P0001';
    end if;

    insert into public.orders (
      user_id,
      restaurant_id,
      confirmation_id,
      checkout_group_id,
      status,
      subtotal_paise,
      delivery_fee_paise,
      discount_paise,
      total_paise,
      delivery_address_snapshot,
      estimated_delivery_minutes
    ) values (
      p_user_id,
      v_rest.restaurant_id,
      v_conf.id,
      v_group_id,
      'PLACED',
      v_rest_subtotal_paise,
      0,
      0,
      v_rest_subtotal_paise,
      v_address_snapshot,
      v_rest_eta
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
      and ci.restaurant_id = v_rest.restaurant_id
    order by ci.dish_id asc;
  end loop;

  -- 8. Consume confirmation and clear/convert cart atomically.
  update public.confirmations
     set used_at = now()
   where id = v_conf.id;

  delete from public.cart_items
   where cart_id = v_cart.id;

  update public.carts
     set status = 'converted'
   where id = v_cart.id;

  return v_group_id;
end;
$$;

revoke all on function
  public.place_multi_order_atomic(uuid, uuid, text, jsonb, jsonb)
from public, anon, authenticated;

grant execute on function
  public.place_multi_order_atomic(uuid, uuid, text, jsonb, jsonb)
to service_role;
