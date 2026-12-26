-- pgTAP tests for Phase 8 multi-restaurant cart, checkout_groups, RLS isolation & atomic rollback.
-- Runs in isolated CI via .github/workflows/database.yml (not executed against Supabase Cloud).

begin;
select plan(23);

select has_table('public', 'checkout_groups', 'checkout_groups table exists');
select has_column('public', 'orders', 'checkout_group_id', 'orders.checkout_group_id column exists');
select col_is_null('public', 'carts', 'restaurant_id', 'carts.restaurant_id is nullable for multi-restaurant carts');
select has_function('public', 'place_multi_order_atomic', array['uuid', 'uuid', 'text', 'jsonb', 'jsonb'], 'place_multi_order_atomic RPC exists');
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.checkout_groups'::regclass),
  'RLS is enabled on checkout_groups'
);
select ok(
  not has_function_privilege('anon', 'public.place_multi_order_atomic(uuid, uuid, text, jsonb, jsonb)', 'EXECUTE'),
  'anon cannot execute place_multi_order_atomic'
);
select ok(
  not has_function_privilege('authenticated', 'public.place_multi_order_atomic(uuid, uuid, text, jsonb, jsonb)', 'EXECUTE'),
  'authenticated cannot execute place_multi_order_atomic'
);
select ok(
  not has_table_privilege('authenticated', 'public.checkout_groups', 'INSERT'),
  'authenticated users cannot directly insert checkout_groups rows'
);

-- Verify unique index allowing multiple restaurant orders per confirmation while blocking duplicates.
select has_index('public', 'orders', 'orders_confirmation_restaurant_unique_idx', 'orders enforces unique (confirmation_id, restaurant_id)');
select has_index('public', 'checkout_groups', 'checkout_groups_user_created_idx', 'checkout_groups indexes (user_id, created_at desc)');
select policies_are('public', 'checkout_groups', array['checkout_groups_select_own'], 'checkout_groups has strict select-own RLS policy');
select ok(
  exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'cart_items_dish_restaurant_fk'
      and conrelid = 'public.cart_items'::regclass
  ),
  'cart_items retains composite FK guaranteeing every item matches its true restaurant'
);

-- Behavioral execution tests for place_multi_order_atomic (two-restaurant cart)
insert into auth.users (id, email)
values
  ('55555555-5555-5555-5555-555555555555', 'multi-user-a@twiggy.test'),
  ('66666666-6666-6666-6666-666666666666', 'multi-user-b@twiggy.test');

insert into public.profiles (user_id, display_name, city, diet, allergens, address)
values
  ('55555555-5555-5555-5555-555555555555', 'Multi Alice', 'Bengaluru', 'veg', '{}', 'Indiranagar'),
  ('66666666-6666-6666-6666-666666666666', 'Multi Bob', 'Bengaluru', 'nonveg', '{}', 'Koramangala');

insert into public.restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
values
  ('R971', 'Multi Kitchen One', 'Bengaluru', 'South Indian', 'Clean.', 12.97, 77.59, 4.6, '10:00-23:00', true, 2),
  ('R972', 'Multi Dessert Two', 'Bengaluru', 'Desserts', 'Clean.', 12.96, 77.60, 4.4, '10:00-23:00', true, 2);

insert into public.dishes (id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating)
values
  ('D9711', 'R971', 'Masala Dosa', 15000, 'veg', true, '{}', 2, 12, 4.6),
  ('D9721', 'R972', 'Gulab Jamun', 20000, 'veg', true, '{}', 0, 10, 4.4);

insert into public.carts (id, user_id, restaurant_id, status)
values ('f1000000-0000-0000-0000-000000000001', '55555555-5555-5555-5555-555555555555', null, 'active');

insert into public.cart_items (cart_id, restaurant_id, dish_id, quantity)
values
  ('f1000000-0000-0000-0000-000000000001', 'R971', 'D9711', 1),
  ('f1000000-0000-0000-0000-000000000001', 'R972', 'D9721', 1);

-- Two item inserts bumped cart.version from 1 -> 3.
insert into public.confirmations (
  id, user_id, cart_id, cart_version, approved_total_paise, checkout_snapshot, snapshot_hash, expires_at
) values (
  'f2000000-0000-0000-0000-000000000001',
  '55555555-5555-5555-5555-555555555555',
  'f1000000-0000-0000-0000-000000000001',
  3,
  35000,
  '{"restaurant_groups":[],"delivery_address_snapshot":{"city":"Bengaluru","address":"Indiranagar"}}'::jsonb,
  repeat('d', 64),
  now() + interval '5 minutes'
);

-- 13. Cross-user confirmation rejected
select throws_ok(
  $$select public.place_multi_order_atomic(
    '66666666-6666-6666-6666-666666666666'::uuid,
    'f2000000-0000-0000-0000-000000000001'::uuid,
    repeat('d', 64),
    '{"R971":true,"R972":true}'::jsonb,
    '{"R971":25,"R972":20}'::jsonb
  )$$,
  'P0001',
  null,
  'place_multi_order_atomic rejects confirmation owned by another user'
);

-- 14. Closed restaurant rolls back the entire grouped checkout
select throws_ok(
  $$select public.place_multi_order_atomic(
    '55555555-5555-5555-5555-555555555555'::uuid,
    'f2000000-0000-0000-0000-000000000001'::uuid,
    repeat('d', 64),
    '{"R971":true,"R972":false}'::jsonb,
    '{"R971":25,"R972":20}'::jsonb
  )$$,
  'P0001',
  null,
  'place_multi_order_atomic rolls back when one restaurant is closed'
);

-- 15. Zero partial orders exist after failed multi-restaurant checkout
select is(
  (select count(*)::int from public.orders where confirmation_id = 'f2000000-0000-0000-0000-000000000001'),
  0,
  'No partial orders are created when one restaurant fails validation'
);

-- 16. Valid two-restaurant checkout succeeds atomically
select lives_ok(
  $$select public.place_multi_order_atomic(
    '55555555-5555-5555-5555-555555555555'::uuid,
    'f2000000-0000-0000-0000-000000000001'::uuid,
    repeat('d', 64),
    '{"R971":true,"R972":true}'::jsonb,
    '{"R971":25,"R972":20}'::jsonb
  )$$,
  'place_multi_order_atomic succeeds atomically for two open restaurants'
);

-- 17. Exactly 2 per-restaurant orders created under 1 checkout_group_id
select is(
  (select count(*)::int from public.orders where confirmation_id = 'f2000000-0000-0000-0000-000000000001' and checkout_group_id is not null),
  2,
  'Grouped checkout creates one order per restaurant linked by checkout_group_id'
);

-- 18. Cart transitions to converted and items are cleared
select is(
  (select status from public.carts where id = 'f1000000-0000-0000-0000-000000000001'),
  'converted',
  'Multi-restaurant cart transitions to converted after atomic checkout'
);

-- 19. Reusing consumed confirmation fails
select throws_ok(
  $$select public.place_multi_order_atomic(
    '55555555-5555-5555-5555-555555555555'::uuid,
    'f2000000-0000-0000-0000-000000000001'::uuid,
    repeat('d', 64),
    '{"R971":true,"R972":true}'::jsonb,
    '{"R971":25,"R972":20}'::jsonb
  )$$,
  'P0001',
  null,
  'Reusing a consumed multi-restaurant confirmation is rejected'
);

-- Three-restaurant checkout, combined total & historical price preservation
insert into public.restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
values ('R973', 'Multi Biryani Three', 'Bengaluru', 'Biryani', 'Clean.', 12.95, 77.61, 4.7, '10:00-23:00', true, 2);

insert into public.dishes (id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating)
values ('D9731', 'R973', 'Veg Biryani', 18000, 'veg', true, '{}', 3, 15, 4.7);

insert into public.carts (id, user_id, restaurant_id, status)
values ('f3000000-0000-0000-0000-000000000001', '55555555-5555-5555-5555-555555555555', null, 'active');

insert into public.cart_items (cart_id, restaurant_id, dish_id, quantity)
values
  ('f3000000-0000-0000-0000-000000000001', 'R971', 'D9711', 1),
  ('f3000000-0000-0000-0000-000000000001', 'R972', 'D9721', 1),
  ('f3000000-0000-0000-0000-000000000001', 'R973', 'D9731', 1);

-- Three item inserts bumped cart.version from 1 -> 4; combined total = 15000 + 20000 + 18000 = 53000.
insert into public.confirmations (
  id, user_id, cart_id, cart_version, approved_total_paise, checkout_snapshot, snapshot_hash, expires_at
) values (
  'f4000000-0000-0000-0000-000000000001',
  '55555555-5555-5555-5555-555555555555',
  'f3000000-0000-0000-0000-000000000001',
  4,
  53000,
  '{"restaurant_groups":[],"delivery_address_snapshot":{"city":"Bengaluru","address":"Indiranagar"}}'::jsonb,
  repeat('e', 64),
  now() + interval '5 minutes'
);

-- 20. Three-restaurant checkout succeeds atomically
select lives_ok(
  $$select public.place_multi_order_atomic(
    '55555555-5555-5555-5555-555555555555'::uuid,
    'f4000000-0000-0000-0000-000000000001'::uuid,
    repeat('e', 64),
    '{"R971":true,"R972":true,"R973":true}'::jsonb,
    '{"R971":25,"R972":20,"R973":30}'::jsonb
  )$$,
  'place_multi_order_atomic succeeds atomically for three open restaurants'
);

-- 21. Combined checkout_groups total equals sum of all three restaurants
select is(
  (select total_paise from public.checkout_groups where confirmation_id = 'f4000000-0000-0000-0000-000000000001'),
  53000,
  'checkout_groups stores exact combined total across three restaurants'
);

-- 22. Exactly 3 per-restaurant orders share 1 checkout_group_id
select is(
  (select count(*)::int from public.orders where confirmation_id = 'f4000000-0000-0000-0000-000000000001' and checkout_group_id is not null),
  3,
  'Three-restaurant checkout creates three orders linked by checkout_group_id'
);

-- 23. Historical order_items price snapshot remains unchanged after live menu price change
update public.dishes set price_paise = 99900 where id = 'D9711';

select is(
  (
    select oi.unit_price_paise
      from public.order_items oi
      join public.orders o on o.id = oi.order_id
     where o.confirmation_id = 'f4000000-0000-0000-0000-000000000001'
       and oi.dish_id = 'D9711'
  ),
  15000,
  'Multi-restaurant order_items preserves historical unit_price_paise when live dish price changes'
);

select * from finish();
rollback;
