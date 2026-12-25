-- pgTAP test suite: schema constraints, invariants, triggers, and order price snapshots.
-- Run ONLY against an isolated local/CI Supabase database (never against production):
--   npx supabase test db
-- Note: Not yet executed locally because Docker is unavailable on the development machine.

begin;
select plan(17);

-- Fixture users in auth.users
insert into auth.users (id, email)
values
  ('11111111-1111-1111-1111-111111111111', 'pgtap-user-a@twiggy.test'),
  ('22222222-2222-2222-2222-222222222222', 'pgtap-user-b@twiggy.test');

insert into public.profiles (user_id, display_name, city, diet, allergens)
values
  ('11111111-1111-1111-1111-111111111111', 'User A', 'Bengaluru', 'veg', array['peanut']),
  ('22222222-2222-2222-2222-222222222222', 'User B', 'Mumbai', 'nonveg', '{}');

-- Fixture restaurants and dishes (using isolated high IDs unlikely to clash with seed data)
insert into public.restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
values
  ('R901', 'Test Kitchen One', 'Bengaluru', 'South Indian', 'Clean description.', 12.97, 77.59, 4.5, '10:00-23:00', true, 2),
  ('R902', 'Test Kitchen Two', 'Mumbai', 'North Indian', 'Clean description.', 19.07, 72.87, 4.1, '18:00-02:00', true, 2);

insert into public.dishes (id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating)
values
  ('D9001', 'R901', 'Duplicate Name Dosa', 15000, 'veg', true, '{}', 0, 10, 4.4),
  ('D9002', 'R901', 'Duplicate Name Dosa', 18000, 'veg', false, array['gluten'], 3, 12, 4.6),
  ('D9003', 'R902', 'Other Restaurant Dish', 25000, 'nonveg', false, '{}', 4, 20, 4.2);

-- 1. Duplicate dish names within the same restaurant are allowed (distinct IDs)
select is(
  (select count(*)::int from public.dishes where restaurant_id = 'R901' and name = 'Duplicate Name Dosa'),
  2,
  'Allows duplicate dish names within the same restaurant when IDs differ'
);

-- 2. Primary key uniqueness on restaurants
select throws_ok(
  $$insert into public.restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
    values ('R901', 'Dup', 'Bengaluru', 'South Indian', 'x', 12.97, 77.59, 4.0, '10:00-23:00', true, 1)$$,
  '23505',
  null,
  'Rejects duplicate restaurant primary key'
);

-- 3. Foreign key integrity on dishes
select throws_ok(
  $$insert into public.dishes (id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating)
    values ('D9099', 'R999', 'Orphan', 10000, 'veg', false, '{}', 1, 10, 4.0)$$,
  '23503',
  null,
  'Rejects dish referencing missing restaurant'
);

-- 4. Invalid monetary value (non-positive price_paise)
select throws_ok(
  $$insert into public.dishes (id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating)
    values ('D9098', 'R901', 'Free Dish', 0, 'veg', false, '{}', 1, 10, 4.0)$$,
  '23514',
  null,
  'Rejects zero or negative dish price_paise'
);

-- 5. Invalid profile dietary category
select throws_ok(
  $$update public.profiles set diet = 'keto' where user_id = '11111111-1111-1111-1111-111111111111'$$,
  '23514',
  null,
  'Rejects unsupported profile diet value'
);

-- 6. Invalid Jain dish with nonveg veg_type
select throws_ok(
  $$insert into public.dishes (id, restaurant_id, name, price_paise, veg_type, jain_friendly, allergens, spice_level, prep_minutes, rating)
    values ('D9097', 'R901', 'Invalid Jain', 10000, 'nonveg', true, '{}', 1, 10, 4.0)$$,
  '23514',
  null,
  'Rejects jain_friendly = true when veg_type is not veg'
);

-- 7. spice_level = 0 is valid (verified dataset reality)
select is(
  (select spice_level::int from public.dishes where id = 'D9001'),
  0,
  'Accepts spice_level = 0 from verified dataset'
);

-- 8. One active cart per user
insert into public.carts (id, user_id, restaurant_id, status)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'R901', 'active');

select throws_ok(
  $$insert into public.carts (user_id, restaurant_id, status)
    values ('11111111-1111-1111-1111-111111111111', 'R902', 'active')$$,
  '23505',
  null,
  'Enforces at most one active cart per user'
);

-- 9. Invalid quantity in cart_items
select throws_ok(
  $$insert into public.cart_items (cart_id, restaurant_id, dish_id, quantity)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'R901', 'D9001', 0)$$,
  '23514',
  null,
  'Rejects zero quantity in cart_items'
);

-- 10. Restaurant consistency within carts (composite FK rejects dish from R902 in R901 cart)
select throws_ok(
  $$insert into public.cart_items (cart_id, restaurant_id, dish_id, quantity)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'R901', 'D9003', 1)$$,
  '23503',
  null,
  'Rejects adding dish from a different restaurant than the active cart'
);

-- 11. Valid cart item bumps cart.version automatically
insert into public.cart_items (cart_id, restaurant_id, dish_id, quantity)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'R901', 'D9001', 2);

select is(
  (select version from public.carts where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  2,
  'Adding a cart item increments carts.version to invalidate stale confirmations'
);

-- 12. Duplicate dish row in the same cart is rejected
select throws_ok(
  $$insert into public.cart_items (cart_id, restaurant_id, dish_id, quantity)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'R901', 'D9001', 1)$$,
  '23505',
  null,
  'Rejects duplicate dish rows in the same cart'
);

-- 13. Confirmation + unique confirmation_id prevents duplicate orders
insert into public.confirmations (
  id, user_id, cart_id, cart_version, approved_total_paise, checkout_snapshot, snapshot_hash, expires_at
) values (
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  '11111111-1111-1111-1111-111111111111',
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  2,
  30000,
  '{"items":[{"dish_id":"D9001","qty":2,"unit_price_paise":15000}]}'::jsonb,
  repeat('a', 64),
  now() + interval '5 minutes'
);

insert into public.orders (
  id, user_id, restaurant_id, confirmation_id, status, subtotal_paise, delivery_fee_paise, discount_paise, total_paise, delivery_address_snapshot, estimated_delivery_minutes
) values (
  'cccccccc-cccc-cccc-cccc-cccccccccccc',
  '11111111-1111-1111-1111-111111111111',
  'R901',
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  'PLACED',
  30000, 0, 0, 30000,
  '{"address":"MG Road, Bengaluru"}'::jsonb,
  25
);

select throws_ok(
  $$insert into public.orders (
      user_id, restaurant_id, confirmation_id, status, subtotal_paise, delivery_fee_paise, discount_paise, total_paise, delivery_address_snapshot, estimated_delivery_minutes
    ) values (
      '11111111-1111-1111-1111-111111111111', 'R901', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      'PLACED', 30000, 0, 0, 30000, '{"address":"MG Road"}'::jsonb, 25
    )$$,
  '23505',
  null,
  'Rejects duplicate order referencing the same confirmation_id'
);

-- 14. Historical order_items price snapshot remains unchanged when live dish price changes
insert into public.order_items (order_id, dish_id, dish_name_snapshot, unit_price_paise, quantity)
values ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'D9001', 'Duplicate Name Dosa', 15000, 2);

update public.dishes set price_paise = 29900 where id = 'D9001';

select is(
  (select unit_price_paise from public.order_items where order_id = 'cccccccc-cccc-cccc-cccc-cccccccccccc' and dish_id = 'D9001'),
  15000,
  'Preserves historical order_items unit_price_paise when menu price changes'
);

-- 15. Order status transition enforcement (invalid jump PLACED -> DELIVERED blocked)
select throws_ok(
  $$update public.orders set status = 'DELIVERED' where id = 'cccccccc-cccc-cccc-cccc-cccccccccccc'$$,
  '23514',
  null,
  'Blocks invalid order status jump from PLACED to DELIVERED'
);

-- 16. Valid transition PLACED -> ACCEPTED succeeds
select lives_ok(
  $$update public.orders set status = 'ACCEPTED' where id = 'cccccccc-cccc-cccc-cccc-cccccccccccc'$$,
  'Allows valid order status transition from PLACED to ACCEPTED'
);

-- 17. Total arithmetic mismatch rejected
select throws_ok(
  $$update public.orders set total_paise = 100 where id = 'cccccccc-cccc-cccc-cccc-cccccccccccc'$$,
  '23514',
  null,
  'Rejects orders where total_paise does not match subtotal + delivery_fee - discount'
);

select * from finish();
rollback;
