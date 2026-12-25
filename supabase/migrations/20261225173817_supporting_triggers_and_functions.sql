-- Migration 4: Supporting SECURITY INVOKER triggers and integrity functions.
-- All functions pin search_path = '' to prevent search-path hijacking.

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

create trigger restaurants_set_updated_at
  before update on public.restaurants
  for each row execute function public.set_updated_at();

create trigger dishes_set_updated_at
  before update on public.dishes
  for each row execute function public.set_updated_at();

create trigger carts_set_updated_at
  before update on public.carts
  for each row execute function public.set_updated_at();

create trigger cart_items_set_updated_at
  before update on public.cart_items
  for each row execute function public.set_updated_at();

create trigger orders_set_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

-- Automatically bump cart.version whenever items are added, modified, or removed,
-- invalidating any prior confirmation tied to an older cart_version.
create or replace function public.bump_cart_version_from_items()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  target_cart_id uuid;
begin
  target_cart_id := case when tg_op = 'DELETE' then old.cart_id else new.cart_id end;

  update public.carts
     set version = version + 1,
         updated_at = now()
   where id = target_cart_id;

  return coalesce(new, old);
end;
$$;

create trigger cart_items_bump_cart_version
  after insert or update or delete on public.cart_items
  for each row execute function public.bump_cart_version_from_items();

-- Bump cart.version when checkout-relevant columns on carts change.
create or replace function public.bump_cart_version_on_cart_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.restaurant_id is distinct from old.restaurant_id
     or new.status is distinct from old.status then
    new.version := old.version + 1;
  end if;
  return new;
end;
$$;

create trigger carts_bump_version_on_change
  before update on public.carts
  for each row execute function public.bump_cart_version_on_cart_update();

-- Enforce the required order lifecycle:
-- PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
-- CANCELLED is permitted from PLACED or ACCEPTED only.
create or replace function public.enforce_order_status_transition()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.status = old.status then
    return new;
  end if;

  if (old.status = 'PLACED' and new.status in ('ACCEPTED', 'CANCELLED'))
     or (old.status = 'ACCEPTED' and new.status in ('PREPARING', 'CANCELLED'))
     or (old.status = 'PREPARING' and new.status = 'OUT_FOR_DELIVERY')
     or (old.status = 'OUT_FOR_DELIVERY' and new.status = 'DELIVERED') then
    return new;
  end if;

  raise exception 'Invalid order status transition from % to %', old.status, new.status
    using errcode = 'check_violation';
end;
$$;

create trigger orders_enforce_status_transition
  before update of status on public.orders
  for each row execute function public.enforce_order_status_transition();

-- Restrict direct RPC execution of trigger functions by API roles.
-- Note: Trigger functions returning `trigger` cannot be called standalone via PostgREST,
-- but PostgreSQL still checks EXECUTE privilege when firing a SECURITY INVOKER trigger.
revoke all on function
  public.set_updated_at(),
  public.bump_cart_version_from_items(),
  public.bump_cart_version_on_cart_update(),
  public.enforce_order_status_transition()
from public, anon, authenticated;

-- authenticated triggers set_updated_at() when updating own profiles or conversations.
grant execute on function public.set_updated_at() to authenticated, service_role;

-- Only service_role mutates carts, cart_items, and orders.
grant execute on function
  public.bump_cart_version_from_items(),
  public.bump_cart_version_on_cart_update(),
  public.enforce_order_status_transition()
to service_role;
