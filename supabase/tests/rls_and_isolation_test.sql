-- pgTAP test suite: Row-Level Security (RLS), user isolation, grants, and token protection.
-- Run ONLY against an isolated local/CI Supabase database (never against production):
--   npx supabase test db
-- Note: Not yet executed locally because Docker is unavailable on the development machine.

begin;
select plan(22);

-- Setup fixtures as postgres/superuser before switching roles.
insert into auth.users (id, email)
values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'rls-user-a@twiggy.test'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'rls-user-b@twiggy.test');

insert into public.profiles (user_id, display_name, city, diet, allergens)
values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Alice', 'Bengaluru', 'veg', array['peanut']),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Bob', 'Pune', 'nonveg', '{}');

insert into public.restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
values ('R950', 'RLS Test Kitchen', 'Bengaluru', 'South Indian', 'Clean.', 12.97, 77.59, 4.3, '10:00-23:00', true, 2);

insert into public.dishes (id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating)
values ('D9501', 'R950', 'Idli Sambar', 12000, 'veg', true, '{}', 1, 10, 4.5);

insert into public.carts (id, user_id, restaurant_id, status)
values ('ca000000-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'R950', 'active');

insert into public.confirmations (id, user_id, cart_id, cart_version, approved_total_paise, checkout_snapshot, snapshot_hash, expires_at)
values (
  'cf000000-0000-0000-0000-000000000001',
  'bbbbbbbb-0000-0000-0000-000000000002',
  'ca000000-0000-0000-0000-000000000001',
  1, 12000, '{}'::jsonb, repeat('b', 64), now() + interval '5 minutes'
);

insert into public.checkout_groups (
  id, user_id, confirmation_id, status, subtotal_paise, delivery_fee_paise, discount_paise, total_paise, order_count
) values (
  'c9000000-0000-0000-0000-000000000001',
  'bbbbbbbb-0000-0000-0000-000000000002',
  'cf000000-0000-0000-0000-000000000001',
  'PLACED', 12000, 0, 0, 12000, 1
);

insert into public.orders (id, user_id, restaurant_id, confirmation_id, status, subtotal_paise, delivery_fee_paise, discount_paise, total_paise, delivery_address_snapshot, estimated_delivery_minutes)
values (
  '0d000000-0000-0000-0000-000000000001',
  'bbbbbbbb-0000-0000-0000-000000000002',
  'R950',
  'cf000000-0000-0000-0000-000000000001',
  'PLACED', 12000, 0, 0, 12000, '{"address":"Pune"}'::jsonb, 20
);

insert into public.conversations (id, user_id, title)
values ('c0000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Bob Private Chat');

insert into public.messages (conversation_id, role, content)
values ('c0000000-0000-0000-0000-000000000002', 'user', 'Bob secret message');

insert into public.mcp_tokens (user_id, label, token_hash, token_prefix)
values ('aaaaaaaa-0000-0000-0000-000000000001', 'Alice token', repeat('f', 64), 'twg_test_1234');

-- 1. Every table in public schema has RLS enabled (no hardcoded table count)
select is(
  (select count(*)::int from pg_catalog.pg_tables where schemaname = 'public' and rowsecurity = false),
  0,
  'Every table in public schema has Row-Level Security enabled'
);

-- 2. Separately verify all 12 expected application tables exist in public schema
select tables_are(
  'public',
  array[
    'cart_items',
    'carts',
    'checkout_groups',
    'confirmations',
    'conversations',
    'dishes',
    'mcp_tokens',
    'messages',
    'order_items',
    'orders',
    'profiles',
    'restaurants'
  ],
  'All 12 expected application tables exist in public schema'
);

-- 3. checkout_groups enforces only the select-own RLS policy
select policies_are(
  'public',
  'checkout_groups',
  array['checkout_groups_select_own'],
  'checkout_groups has only the select-own RLS policy'
);

-- Switch to authenticated User A
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-0000-0000-000000000001","role":"authenticated"}';

-- 2. User A can read public catalogue
select is(
  (select count(*)::int from public.restaurants where id = 'R950'),
  1,
  'Authenticated user can read public restaurants catalogue'
);

-- 3. User A cannot modify catalogue prices
select throws_ok(
  $$update public.dishes set price_paise = 100 where id = 'D9501'$$,
  '42501',
  null,
  'Authenticated user cannot modify catalogue dish prices'
);

-- 4. User A can read own profile, cannot read User B profile
select is(
  (select count(*)::int from public.profiles),
  1,
  'Authenticated user sees only their own profile row'
);

-- 5. User A can update safe profile columns (and trigger set_updated_at executes)
select lives_ok(
  $$update public.profiles set display_name = 'Alice Updated' where user_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
  'Authenticated user can update allowed columns on their own profile'
);

-- 6. User A cannot flip is_eval_user
select throws_ok(
  $$update public.profiles set is_eval_user = true where user_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
  '42501',
  null,
  'Authenticated user cannot modify restricted is_eval_user column'
);

-- 7. User A cannot see User B cart
select is(
  (select count(*)::int from public.carts),
  0,
  'User A cannot read User B cart'
);

-- 8. User A cannot see User B orders
select is(
  (select count(*)::int from public.orders),
  0,
  'User A cannot read User B orders'
);

-- 9. User A cannot create confirmed orders directly
select throws_ok(
  $$insert into public.orders (user_id, restaurant_id, confirmation_id, status, subtotal_paise, delivery_fee_paise, discount_paise, total_paise, delivery_address_snapshot, estimated_delivery_minutes)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'R950', 'cf000000-0000-0000-0000-000000000001', 'PLACED', 12000, 0, 0, 12000, '{}'::jsonb, 20)$$,
  '42501',
  null,
  'Authenticated user cannot insert directly into orders'
);

-- 12-15. checkout_groups isolation and write privilege restrictions
select is(
  (select count(*)::int from public.checkout_groups),
  0,
  'User A cannot read User B checkout_groups'
);

select throws_ok(
  $$insert into public.checkout_groups (user_id, confirmation_id, status, subtotal_paise, delivery_fee_paise, discount_paise, total_paise, order_count)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'cf000000-0000-0000-0000-000000000001', 'PLACED', 12000, 0, 0, 12000, 1)$$,
  '42501',
  null,
  'Authenticated user cannot insert directly into checkout_groups'
);

select throws_ok(
  $$update public.checkout_groups set status = 'CANCELLED' where id = 'c9000000-0000-0000-0000-000000000001'$$,
  '42501',
  null,
  'Authenticated user cannot update checkout_groups directly'
);

select throws_ok(
  $$delete from public.checkout_groups where id = 'c9000000-0000-0000-0000-000000000001'$$,
  '42501',
  null,
  'Authenticated user cannot delete checkout_groups directly'
);

-- 16. User A cannot mark confirmation as used
select throws_ok(
  $$update public.confirmations set used_at = now() where id = 'cf000000-0000-0000-0000-000000000001'$$,
  '42501',
  null,
  'Authenticated user cannot modify confirmations directly'
);

-- 11. User A cannot read User B conversations or messages
select is(
  (select count(*)::int from public.conversations),
  0,
  'User A cannot read User B conversations'
);

select is(
  (select count(*)::int from public.messages),
  0,
  'User A cannot read User B messages'
);

-- 12. User A cannot read mcp_tokens or token_hash (even their own)
select throws_ok(
  $$select token_hash from public.mcp_tokens$$,
  '42501',
  null,
  'Authenticated user cannot read mcp_tokens or token_hash'
);

-- Switch to authenticated User B (owner) to verify select-own policy permits owner read
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-0000-0000-000000000002","role":"authenticated"}';

-- 20. User B can read their own checkout_groups row
select is(
  (select count(*)::int from public.checkout_groups),
  1,
  'Authenticated owner can read their own checkout_groups row'
);

-- Switch to anon role
reset role;
set local role anon;

-- 21. Anon cannot read private profiles
select throws_ok(
  $$select * from public.profiles$$,
  '42501',
  null,
  'Anonymous role has no privilege to read profiles'
);

-- 22. Anon cannot read checkout_groups
select throws_ok(
  $$select * from public.checkout_groups$$,
  '42501',
  null,
  'Anonymous role has no privilege to read checkout_groups'
);

reset role;
select * from finish();
rollback;
