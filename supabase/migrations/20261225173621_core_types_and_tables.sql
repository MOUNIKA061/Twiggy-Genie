-- Migration 1: Core tables for Twiggy Genie.
-- Monetary amounts are stored as integer paise (100 paise = 1 INR).
-- Dataset entities (restaurants, dishes) preserve their original text IDs (R001, D0001).
-- Application-generated entities use UUID primary keys via gen_random_uuid().

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  city text,
  diet text,
  allergens text[] not null default '{}',
  default_budget_paise integer,
  address text,
  latitude double precision,
  longitude double precision,
  is_eval_user boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.restaurants (
  id text primary key,
  name text not null,
  city text not null,
  cuisine text not null,
  -- Untrusted dataset text: may contain prompt-injection strings (preserved verbatim).
  description text not null,
  lat double precision not null,
  lng double precision not null,
  rating numeric(2, 1) not null,
  open_hours text not null,
  is_open boolean not null default false,
  price_band smallint not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Dataset dishes have no description field and contain 882 duplicate (restaurant_id, name) rows;
-- do NOT add a UNIQUE constraint on (restaurant_id, name).
create table public.dishes (
  id text primary key,
  restaurant_id text not null references public.restaurants (id) on delete restrict,
  name text not null,
  price_paise integer not null,
  veg_type text not null,
  jain_friendly boolean not null default false,
  allergens text[] not null default '{}',
  spice_level smallint not null,
  prep_minutes integer not null,
  rating numeric(2, 1) not null,
  is_available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.carts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  restaurant_id text not null references public.restaurants (id) on delete restrict,
  status text not null default 'active',
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.cart_items (
  id uuid primary key default gen_random_uuid(),
  cart_id uuid not null,
  -- Denormalized restaurant_id enables declarative composite FKs guaranteeing all cart items
  -- belong to the exact same restaurant as their parent cart.
  restaurant_id text not null,
  dish_id text not null,
  quantity integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.confirmations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  cart_id uuid not null references public.carts (id) on delete cascade,
  cart_version integer not null,
  approved_total_paise integer not null,
  checkout_snapshot jsonb not null,
  snapshot_hash text not null,
  requires_high_value_approval boolean not null default false,
  high_value_approved boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (user_id) on delete restrict,
  restaurant_id text not null references public.restaurants (id) on delete restrict,
  -- Unique confirmation reference prevents duplicate order placement during concurrent retries.
  confirmation_id uuid not null unique references public.confirmations (id) on delete restrict,
  status text not null default 'PLACED',
  subtotal_paise integer not null,
  -- Dataset defines no delivery fee or discount rules; both default to 0 until explicitly specified.
  delivery_fee_paise integer not null default 0,
  discount_paise integer not null default 0,
  total_paise integer not null,
  delivery_address_snapshot jsonb not null,
  estimated_delivery_minutes integer not null,
  cancellation_reason text,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  dish_id text not null references public.dishes (id) on delete restrict,
  -- Snapshots preserve historical order display even if live menu names/prices change later.
  dish_name_snapshot text not null,
  unit_price_paise integer not null,
  quantity integer not null,
  created_at timestamptz not null default now()
);

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  title text not null default 'New conversation',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  role text not null,
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Stores only cryptographic hashes of MCP bearer tokens; raw tokens are never persisted.
create table public.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  label text not null,
  token_hash text not null unique,
  token_prefix text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz
);
