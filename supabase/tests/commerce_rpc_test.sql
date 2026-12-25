-- pgTAP test suite: Phase 4 atomic checkout & cancellation RPC security and invariants.
-- Runs ONLY in isolated local/CI Supabase Docker stack (never against cloud production).
-- Preserves all 31 existing assertions in schema_constraints_test.sql and rls_and_isolation_test.sql.

begin;
select plan(8);

-- Fixture users & catalogue
insert into auth.users (id, email)
values
  ('33333333-3333-3333-3333-333333333333', 'rpc-user-a@twiggy.test'),
  ('44444444-4444-4444-4444-444444444444', 'rpc-user-b@twiggy.test');

insert into public.profiles (user_id, display_name, city, diet, allergens, address)
values
  ('33333333-3333-3333-3333-333333333333', 'RPC Alice', 'Bengaluru', 'veg', array['peanut'], 'MG Road'),
  ('44444444-4444-4444-4444-444444444444', 'RPC Bob', 'Bengaluru', 'nonveg', '{}', 'BTM Layout');

insert into public.restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
values ('R960', 'RPC Test Kitchen', 'Bengaluru', 'South Indian', 'Clean.', 12.97, 77.59, 4.5, '10:00-23:00', true, 2);

insert into public.dishes (id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating)
values ('D9601', 'R960', 'Plain Dosa', 20000, 'veg', true, '{}', 1, 10, 4.5);

-- 1. anon cannot invoke place_order_atomic
set local role anon;
select throws_ok(
  $$select public.place_order_atomic('33333333-3333-3333-3333-333333333333'::uuid, gen_random_uuid(), repeat('a', 64), true, 20)$$,
  '42501',
  null,
  'Anonymous role cannot execute place_order_atomic'
);

-- 2. authenticated cannot invoke place_order_atomic directly
reset role;
set local role authenticated;
select throws_ok(
  $$select public.place_order_atomic('33333333-3333-3333-3333-333333333333'::uuid, gen_random_uuid(), repeat('a', 64), true, 20)$$,
  '42501',
  null,
  'Authenticated role cannot bypass backend by executing place_order_atomic directly'
);

-- 3. authenticated cannot invoke cancel_order_atomic directly
select throws_ok(
  $$select public.cancel_order_atomic('33333333-3333-3333-3333-333333333333'::uuid, gen_random_uuid(), 'hack')$$,
  '42501',
  null,
  'Authenticated role cannot execute cancel_order_atomic directly'
);

reset role;

-- Prepare active cart + confirmation for service_role test
insert into public.carts (id, user_id, restaurant_id, status)
values ('d0000000-0000-0000-0000-000000000001', '33333333-3333-3333-3333-333333333333', 'R960', 'active');

insert into public.cart_items (cart_id, restaurant_id, dish_id, quantity)
values ('d0000000-0000-0000-0000-000000000001', 'R960', 'D9601', 2);

-- cart.version is now 2 after item insert trigger
insert into public.confirmations (
  id, user_id, cart_id, cart_version, approved_total_paise, checkout_snapshot, snapshot_hash, expires_at
) values (
  'e0000000-0000-0000-0000-000000000001',
  '33333333-3333-3333-3333-333333333333',
  'd0000000-0000-0000-0000-000000000001',
  2,
  40000,
  '{"delivery_address_snapshot":{"city":"Bengaluru","address":"MG Road"}}'::jsonb,
  repeat('c', 64),
  now() + interval '5 minutes'
);

-- 4. Cross-user confirmation rejected by RPC
select throws_ok(
  $$select public.place_order_atomic('44444444-4444-4444-4444-444444444444'::uuid, 'e0000000-0000-0000-0000-000000000001'::uuid, repeat('c', 64), true, 20)$$,
  'P0001',
  null,
  'place_order_atomic rejects confirmation owned by another user'
);

-- 5. Closed restaurant rolls back checkout leaving cart active
select throws_ok(
  $$select public.place_order_atomic('33333333-3333-3333-3333-333333333333'::uuid, 'e0000000-0000-0000-0000-000000000001'::uuid, repeat('c', 64), false, 20)$$,
  'P0001',
  null,
  'place_order_atomic rolls back when restaurant is closed'
);

-- 6. Valid place_order_atomic succeeds, consumes confirmation, converts cart
select lives_ok(
  $$select public.place_order_atomic('33333333-3333-3333-3333-333333333333'::uuid, 'e0000000-0000-0000-0000-000000000001'::uuid, repeat('c', 64), true, 20)$$,
  'place_order_atomic succeeds atomically for valid confirmation'
);

-- 7. Confirmation is marked used and cart converted
select is(
  (select status from public.carts where id = 'd0000000-0000-0000-0000-000000000001'),
  'converted',
  'Cart transitions to converted inside the same atomic transaction'
);

-- 8. Reusing consumed confirmation fails
select throws_ok(
  $$select public.place_order_atomic('33333333-3333-3333-3333-333333333333'::uuid, 'e0000000-0000-0000-0000-000000000001'::uuid, repeat('c', 64), true, 20)$$,
  'P0001',
  null,
  'Reusing a consumed confirmation is rejected'
);

select * from finish();
rollback;
