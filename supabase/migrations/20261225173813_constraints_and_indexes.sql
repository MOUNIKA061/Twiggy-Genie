-- Migration 2: Constraints, cross-table invariants, and query indexes.

-- ---- profiles constraints ----
alter table public.profiles
  add constraint profiles_city_check
    check (city is null or city in ('Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune')),
  add constraint profiles_diet_check
    check (diet is null or diet in ('veg', 'jain', 'eggetarian', 'nonveg')),
  add constraint profiles_allergens_check
    check (allergens <@ array['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']::text[]),
  add constraint profiles_default_budget_paise_check
    check (default_budget_paise is null or default_budget_paise > 0),
  add constraint profiles_latitude_check
    check (latitude is null or (latitude >= -90 and latitude <= 90)),
  add constraint profiles_longitude_check
    check (longitude is null or (longitude >= -180 and longitude <= 180));

-- ---- restaurants constraints ----
alter table public.restaurants
  add constraint restaurants_id_format_check
    check (id ~ '^R[0-9]{3}$'),
  add constraint restaurants_name_nonempty_check
    check (btrim(name) <> ''),
  add constraint restaurants_city_check
    check (city in ('Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune')),
  add constraint restaurants_cuisine_check
    check (cuisine in ('Biryani', 'Chinese', 'Desserts', 'Healthy', 'North Indian', 'Seafood', 'South Indian', 'Street Food')),
  add constraint restaurants_lat_check
    check (lat >= -90 and lat <= 90),
  add constraint restaurants_lng_check
    check (lng >= -180 and lng <= 180),
  add constraint restaurants_rating_check
    check (rating >= 0 and rating <= 5),
  add constraint restaurants_open_hours_check
    check (open_hours ~ '^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$'),
  add constraint restaurants_price_band_check
    check (price_band between 1 and 4);

-- ---- dishes constraints ----
alter table public.dishes
  add constraint dishes_id_format_check
    check (id ~ '^D[0-9]{4}$'),
  add constraint dishes_name_nonempty_check
    check (btrim(name) <> ''),
  add constraint dishes_price_paise_check
    check (price_paise > 0),
  add constraint dishes_veg_type_check
    check (veg_type in ('veg', 'egg', 'nonveg')),
  add constraint dishes_jain_must_be_veg_check
    check (not jain_friendly or veg_type = 'veg'),
  add constraint dishes_allergens_check
    check (allergens <@ array['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']::text[]),
  -- Verified dataset includes spice_level = 0 (430 dishes), despite README stating 1 to 5.
  add constraint dishes_spice_level_check
    check (spice_level between 0 and 5),
  add constraint dishes_prep_minutes_check
    check (prep_minutes > 0),
  add constraint dishes_rating_check
    check (rating >= 0 and rating <= 5),
  -- Supports declarative restaurant-consistency composite FK from cart_items.
  add constraint dishes_id_restaurant_unique
    unique (id, restaurant_id);

-- ---- carts & cart_items constraints ----
alter table public.carts
  add constraint carts_status_check
    check (status in ('active', 'converted', 'abandoned')),
  add constraint carts_version_check
    check (version >= 1),
  add constraint carts_id_restaurant_unique
    unique (id, restaurant_id);

-- Enforce at most one active cart per user.
create unique index carts_one_active_per_user_idx
  on public.carts (user_id)
  where status = 'active';

alter table public.cart_items
  add constraint cart_items_quantity_check
    check (quantity > 0),
  add constraint cart_items_cart_dish_unique
    unique (cart_id, dish_id),
  add constraint cart_items_cart_restaurant_fk
    foreign key (cart_id, restaurant_id)
    references public.carts (id, restaurant_id)
    on delete cascade,
  add constraint cart_items_dish_restaurant_fk
    foreign key (dish_id, restaurant_id)
    references public.dishes (id, restaurant_id)
    on delete restrict;

-- ---- confirmations constraints ----
alter table public.confirmations
  add constraint confirmations_cart_version_check
    check (cart_version >= 1),
  add constraint confirmations_approved_total_paise_check
    check (approved_total_paise > 0),
  add constraint confirmations_snapshot_hash_nonempty_check
    check (btrim(snapshot_hash) <> ''),
  add constraint confirmations_expiry_check
    check (expires_at > created_at),
  add constraint confirmations_high_value_approval_check
    check (not high_value_approved or requires_high_value_approval);

-- ---- orders & order_items constraints ----
alter table public.orders
  add constraint orders_status_check
    check (status in ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  add constraint orders_subtotal_paise_check
    check (subtotal_paise > 0),
  add constraint orders_delivery_fee_paise_check
    check (delivery_fee_paise >= 0),
  add constraint orders_discount_paise_check
    check (discount_paise >= 0),
  add constraint orders_total_paise_check
    check (total_paise >= 0 and total_paise = subtotal_paise + delivery_fee_paise - discount_paise),
  add constraint orders_eta_minutes_check
    check (estimated_delivery_minutes > 0),
  add constraint orders_cancellation_consistency_check
    check (
      (status = 'CANCELLED' and cancelled_at is not null)
      or (status <> 'CANCELLED' and cancelled_at is null)
    );

alter table public.order_items
  add constraint order_items_name_snapshot_nonempty_check
    check (btrim(dish_name_snapshot) <> ''),
  add constraint order_items_unit_price_paise_check
    check (unit_price_paise > 0),
  add constraint order_items_quantity_check
    check (quantity > 0);

-- ---- conversations, messages, mcp_tokens constraints ----
alter table public.conversations
  add constraint conversations_title_nonempty_check
    check (btrim(title) <> '');

alter table public.messages
  add constraint messages_role_check
    check (role in ('user', 'assistant', 'tool'));

alter table public.mcp_tokens
  add constraint mcp_tokens_label_nonempty_check
    check (btrim(label) <> ''),
  add constraint mcp_tokens_hash_length_check
    check (char_length(token_hash) = 64),
  add constraint mcp_tokens_prefix_nonempty_check
    check (btrim(token_prefix) <> ''),
  add constraint mcp_tokens_expiry_check
    check (expires_at is null or expires_at > created_at);

-- ---- Query indexes ----
create index restaurants_city_open_idx on public.restaurants (city, is_open);
create index restaurants_city_cuisine_idx on public.restaurants (city, cuisine);
create index restaurants_rating_desc_idx on public.restaurants (rating desc);

create index dishes_restaurant_id_idx on public.dishes (restaurant_id);
create index dishes_diet_filter_idx on public.dishes (veg_type, jain_friendly);
create index dishes_price_paise_idx on public.dishes (price_paise);
create index dishes_allergens_gin_idx on public.dishes using gin (allergens);

create index carts_user_id_idx on public.carts (user_id);
create index cart_items_cart_id_idx on public.cart_items (cart_id);

create index confirmations_user_active_idx
  on public.confirmations (user_id, expires_at)
  where used_at is null and revoked_at is null;
create index confirmations_cart_version_idx on public.confirmations (cart_id, cart_version);

create index orders_user_created_idx on public.orders (user_id, created_at desc);
create index orders_status_idx on public.orders (status);
create index order_items_order_id_idx on public.order_items (order_id);

create index conversations_user_updated_idx on public.conversations (user_id, updated_at desc);
create index messages_conversation_created_idx on public.messages (conversation_id, created_at asc);

create index mcp_tokens_user_active_idx
  on public.mcp_tokens (user_id)
  where revoked_at is null;
