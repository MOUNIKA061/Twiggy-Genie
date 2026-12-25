-- Migration 3: Row-Level Security (RLS) policies and explicit least-privilege grants.
--
-- Security posture:
-- 1. Enable RLS on every table in public.
-- 2. Revoke default privileges from PUBLIC, anon, and authenticated rather than relying on auto-exposure.
-- 3. Grant ONLY minimal required privileges per role.
-- 4. Route sensitive mutations (carts, cart_items, confirmations, orders, order_items, mcp_tokens,
--    and catalogue writes) strictly through guarded backend services using service_role.
-- 5. Never expose mcp_tokens or token_hash to anon/authenticated clients.

-- Enable RLS on all application tables.
alter table public.profiles enable row level security;
alter table public.restaurants enable row level security;
alter table public.dishes enable row level security;
alter table public.carts enable row level security;
alter table public.cart_items enable row level security;
alter table public.confirmations enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.mcp_tokens enable row level security;

-- Reset broad default grants explicitly.
revoke all on table
  public.profiles,
  public.restaurants,
  public.dishes,
  public.carts,
  public.cart_items,
  public.confirmations,
  public.orders,
  public.order_items,
  public.conversations,
  public.messages,
  public.mcp_tokens
from public, anon, authenticated;

-- Backend service_role receives explicit access (still subject to mandatory backend ownership checks).
grant select, insert, update, delete on table
  public.profiles,
  public.restaurants,
  public.dishes,
  public.carts,
  public.cart_items,
  public.confirmations,
  public.orders,
  public.order_items,
  public.conversations,
  public.messages,
  public.mcp_tokens
to service_role;

-- Public read-only catalogue grants.
grant select on table public.restaurants, public.dishes to anon, authenticated;

-- Profiles: users may read, create, and update ONLY their own safe profile columns (never is_eval_user or user_id).
grant select, insert on table public.profiles to authenticated;
grant update (
  display_name,
  city,
  diet,
  allergens,
  default_budget_paise,
  address,
  latitude,
  longitude
) on table public.profiles to authenticated;

-- Private commerce records: read-only for authenticated owners; mutations must go through the guarded backend API.
grant select on table
  public.carts,
  public.cart_items,
  public.confirmations,
  public.orders,
  public.order_items
to authenticated;

-- Conversations and messages: authenticated owners may manage their own history.
grant select, insert, update, delete on table public.conversations to authenticated;
grant select, insert, delete on table public.messages to authenticated;

-- mcp_tokens: intentionally ZERO grants to anon and authenticated.

-- ---- Catalogue policies (read-only for clients) ----
create policy restaurants_public_read on public.restaurants
  for select
  to anon, authenticated
  using (true);

create policy dishes_public_read on public.dishes
  for select
  to anon, authenticated
  using (true);

-- ---- profiles policies ----
create policy profiles_select_own on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy profiles_insert_own on public.profiles
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and is_eval_user = false
  );

create policy profiles_update_own on public.profiles
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- ---- carts & cart_items policies (SELECT only for clients) ----
create policy carts_select_own on public.carts
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy cart_items_select_own on public.cart_items
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.carts c
      where c.id = cart_items.cart_id
        and c.user_id = (select auth.uid())
    )
  );

-- ---- confirmations policies (SELECT only for clients) ----
create policy confirmations_select_own on public.confirmations
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- ---- orders & order_items policies (SELECT only for clients) ----
create policy orders_select_own on public.orders
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy order_items_select_own on public.order_items
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.orders o
      where o.id = order_items.order_id
        and o.user_id = (select auth.uid())
    )
  );

-- ---- conversations policies ----
create policy conversations_select_own on public.conversations
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy conversations_insert_own on public.conversations
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy conversations_update_own on public.conversations
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy conversations_delete_own on public.conversations
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- ---- messages policies ----
create policy messages_select_own on public.messages
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.conversations c
      where c.id = messages.conversation_id
        and c.user_id = (select auth.uid())
    )
  );

create policy messages_insert_own on public.messages
  for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.conversations c
      where c.id = messages.conversation_id
        and c.user_id = (select auth.uid())
    )
  );

create policy messages_delete_own on public.messages
  for delete
  to authenticated
  using (
    exists (
      select 1
      from public.conversations c
      where c.id = messages.conversation_id
        and c.user_id = (select auth.uid())
    )
  );
