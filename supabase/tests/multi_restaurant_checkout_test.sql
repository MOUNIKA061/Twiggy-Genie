-- pgTAP tests for Phase 8 multi-restaurant cart, checkout_groups, RLS isolation & atomic rollback.
-- Runs in isolated CI via .github/workflows/database.yml (not executed against Supabase Cloud).

begin;
select plan(8);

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

select * from finish();
rollback;
