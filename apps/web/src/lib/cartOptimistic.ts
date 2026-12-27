import {
  paiseToRupees,
  type Allergen,
  type CartDto,
  type CartItemDto,
  type CartRestaurantGroupDto,
  type Diet,
  type DishDto,
  type RestaurantDto,
} from '@twiggy/shared';

export interface SafetyProfile {
  diet?: Diet | null;
  allergens?: ReadonlyArray<Allergen>;
}

export interface PreliminarySafetyResult {
  allowed: boolean;
  code?: 'RESTAURANT_CLOSED' | 'DISH_UNAVAILABLE' | 'DIET_CONFLICT' | 'ALLERGEN_CONFLICT';
  message?: string;
}

export function createEmptyCartDto(): CartDto {
  return {
    cart_id: null,
    restaurant: null,
    restaurant_groups: [],
    is_multi_restaurant: false,
    version: 0,
    items: [],
    item_count: 0,
    subtotal_paise: 0,
    subtotal_inr: 0,
    delivery_fee_paise: 0,
    delivery_fee_inr: 0,
    discount_paise: 0,
    discount_inr: 0,
    total_paise: 0,
    total_inr: 0,
    estimated_delivery_minutes: null,
  };
}

/**
 * Mirrors server deterministic guardrails for instant client feedback.
 * The backend ALWAYS re-validates authoritatively before mutating database state.
 */
export function checkPreliminaryDishSafety(
  dish: DishDto,
  restaurant: RestaurantDto | null | undefined,
  profile: SafetyProfile | null | undefined,
): PreliminarySafetyResult {
  if (restaurant && !restaurant.currently_open) {
    return {
      allowed: false,
      code: 'RESTAURANT_CLOSED',
      message: `${restaurant.name} is currently closed: ${restaurant.availability_reason}`,
    };
  }
  if (!dish.is_available) {
    return {
      allowed: false,
      code: 'DISH_UNAVAILABLE',
      message: `${dish.name} is currently unavailable.`,
    };
  }

  const diet = profile?.diet;
  if (diet === 'veg' && dish.veg_type !== 'veg') {
    return {
      allowed: false,
      code: 'DIET_CONFLICT',
      message: `${dish.name} (${dish.veg_type}) conflicts with your vegetarian preference.`,
    };
  }
  if (diet === 'jain' && (dish.veg_type !== 'veg' || !dish.jain_friendly)) {
    return {
      allowed: false,
      code: 'DIET_CONFLICT',
      message: `${dish.name} is not marked Jain-friendly.`,
    };
  }
  if (diet === 'eggetarian' && dish.veg_type === 'nonveg') {
    return {
      allowed: false,
      code: 'DIET_CONFLICT',
      message: `${dish.name} (non-veg) conflicts with your eggetarian preference.`,
    };
  }

  const userAllergens = new Set(profile?.allergens ?? []);
  const conflicts = (dish.allergens ?? []).filter((a) => userAllergens.has(a));
  if (conflicts.length > 0) {
    return {
      allowed: false,
      code: 'ALLERGEN_CONFLICT',
      message: `${dish.name} contains allergen(s): ${conflicts.join(', ')}.`,
    };
  }

  return { allowed: true };
}

function buildRestaurantGroupsFromItems(
  items: CartItemDto[],
  knownRestaurants: ReadonlyMap<string, RestaurantDto>,
  fallbackRestaurant: RestaurantDto | null,
): CartRestaurantGroupDto[] {
  const byRest = new Map<
    string,
    { items: CartItemDto[]; maxPrep: number; subtotalPaise: number; count: number }
  >();

  for (const item of items) {
    const rId = item.restaurant_id ?? fallbackRestaurant?.id ?? 'unknown';
    const existing = byRest.get(rId) ?? { items: [], maxPrep: 0, subtotalPaise: 0, count: 0 };
    existing.items.push(item);
    existing.subtotalPaise += item.unit_price_paise * item.quantity;
    existing.count += item.quantity;
    if (item.prep_minutes > existing.maxPrep) existing.maxPrep = item.prep_minutes;
    byRest.set(rId, existing);
  }

  const groups: CartRestaurantGroupDto[] = [];
  for (const [rId, agg] of byRest.entries()) {
    const known =
      knownRestaurants.get(rId) ?? (fallbackRestaurant?.id === rId ? fallbackRestaurant : null);
    const restDto: RestaurantDto = known ?? {
      id: rId,
      name: agg.items[0]?.restaurant_name ?? 'Restaurant',
      city: fallbackRestaurant?.city ?? 'Bengaluru',
      cuisine: fallbackRestaurant?.cuisine ?? 'South Indian',
      description: '',
      lat: 0,
      lng: 0,
      rating: 0,
      open_hours: '',
      is_open: true,
      currently_open: true,
      availability_reason: 'Open now',
      price_band: 2,
      estimated_eta_minutes: agg.maxPrep > 0 ? agg.maxPrep + 15 : 30,
      distance_km: null,
      eta_source: 'unavailable',
    };

    groups.push({
      restaurant: restDto,
      items: agg.items,
      item_count: agg.count,
      subtotal_paise: agg.subtotalPaise,
      subtotal_inr: paiseToRupees(agg.subtotalPaise),
      delivery_fee_paise: 0,
      delivery_fee_inr: 0,
      estimated_delivery_minutes:
        restDto.estimated_eta_minutes ?? (agg.maxPrep > 0 ? agg.maxPrep + 15 : null),
    });
  }

  return groups;
}

export function recalculateCartTotals(
  cart: CartDto,
  items: CartItemDto[],
  restaurant: RestaurantDto | null,
  extraRestaurant?: RestaurantDto,
): CartDto {
  if (items.length === 0) {
    return {
      ...createEmptyCartDto(),
      cart_id: cart.cart_id,
      version: cart.version,
    };
  }

  const knownRestaurants = new Map<string, RestaurantDto>();
  for (const g of cart.restaurant_groups ?? []) {
    knownRestaurants.set(g.restaurant.id, g.restaurant);
  }
  if (cart.restaurant) knownRestaurants.set(cart.restaurant.id, cart.restaurant);
  if (restaurant) knownRestaurants.set(restaurant.id, restaurant);
  if (extraRestaurant) knownRestaurants.set(extraRestaurant.id, extraRestaurant);

  const fallback = restaurant ?? cart.restaurant ?? null;
  const groups = buildRestaurantGroupsFromItems(items, knownRestaurants, fallback);

  let subtotalPaise = 0;
  let itemCount = 0;
  let maxEta: number | null = null;

  for (const g of groups) {
    subtotalPaise += g.subtotal_paise;
    itemCount += g.item_count;
    if (g.estimated_delivery_minutes !== null) {
      maxEta =
        maxEta === null
          ? g.estimated_delivery_minutes
          : Math.max(maxEta, g.estimated_delivery_minutes);
    }
  }

  const deliveryFeePaise = cart.delivery_fee_paise;
  const discountPaise = cart.discount_paise;
  const totalPaise = Math.max(0, subtotalPaise + deliveryFeePaise - discountPaise);

  return {
    ...cart,
    restaurant: groups[0]?.restaurant ?? fallback,
    restaurant_groups: groups,
    is_multi_restaurant: groups.length > 1,
    items,
    item_count: itemCount,
    subtotal_paise: subtotalPaise,
    subtotal_inr: paiseToRupees(subtotalPaise),
    delivery_fee_paise: deliveryFeePaise,
    delivery_fee_inr: paiseToRupees(deliveryFeePaise),
    discount_paise: discountPaise,
    discount_inr: paiseToRupees(discountPaise),
    total_paise: totalPaise,
    total_inr: paiseToRupees(totalPaise),
    estimated_delivery_minutes: maxEta ?? cart.estimated_delivery_minutes,
  };
}

/**
 * Optimistically adds a dish across single- or multi-restaurant carts.
 * Does NOT block cross-restaurant additions on the client — the backend enforces
 * MULTI_RESTAURANT_CART authoritatively and returns 409 CART_RESTAURANT_CONFLICT
 * (with safe rollback) only when multi-restaurant ordering is disabled.
 */
export function applyOptimisticAdd(
  current: CartDto | undefined,
  dish: DishDto,
  restaurant: RestaurantDto,
  quantity: number,
  replaceCart = false,
): { conflict: false; cart: CartDto } {
  const base = current ?? createEmptyCartDto();

  // Backfill restaurant_id/restaurant_name on any legacy items from base.restaurant before adding.
  const workingItems: CartItemDto[] = replaceCart
    ? []
    : base.items.map((item) => ({
        ...item,
        restaurant_id: item.restaurant_id ?? base.restaurant?.id,
        restaurant_name: item.restaurant_name ?? base.restaurant?.name,
      }));

  const existingIdx = workingItems.findIndex((i) => i.dish_id === dish.id);

  if (existingIdx >= 0) {
    const existing = workingItems[existingIdx]!;
    const nextQty = existing.quantity + quantity;
    const linePaise = existing.unit_price_paise * nextQty;
    workingItems[existingIdx] = {
      ...existing,
      quantity: nextQty,
      line_total_paise: linePaise,
      line_total_inr: paiseToRupees(linePaise),
      restaurant_id: existing.restaurant_id ?? restaurant.id,
      restaurant_name: existing.restaurant_name ?? restaurant.name,
    };
  } else {
    const linePaise = dish.price_paise * quantity;
    workingItems.push({
      id: `optimistic-${dish.id}`,
      dish_id: dish.id,
      name: dish.name,
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      allergens: [...dish.allergens],
      spice_level: dish.spice_level,
      prep_minutes: dish.prep_minutes,
      unit_price_paise: dish.price_paise,
      unit_price_inr: dish.price_inr,
      quantity,
      line_total_paise: linePaise,
      line_total_inr: paiseToRupees(linePaise),
      is_available: dish.is_available,
    });
  }

  return {
    conflict: false,
    cart: recalculateCartTotals(
      replaceCart ? createEmptyCartDto() : base,
      workingItems,
      replaceCart ? restaurant : (base.restaurant ?? restaurant),
      restaurant,
    ),
  };
}

export function applyOptimisticUpdateQty(
  current: CartDto | undefined,
  dishId: string,
  quantity: number,
): CartDto {
  const base = current ?? createEmptyCartDto();
  const nextItems = base.items.map((item) => {
    if (item.dish_id !== dishId) return item;
    const linePaise = item.unit_price_paise * quantity;
    return {
      ...item,
      quantity,
      line_total_paise: linePaise,
      line_total_inr: paiseToRupees(linePaise),
    };
  });
  return recalculateCartTotals(base, nextItems, base.restaurant);
}

export function applyOptimisticRemove(current: CartDto | undefined, dishId: string): CartDto {
  const base = current ?? createEmptyCartDto();
  const nextItems = base.items.filter((item) => item.dish_id !== dishId);
  return recalculateCartTotals(base, nextItems, nextItems.length > 0 ? base.restaurant : null);
}

/**
 * Serialized FIFO mutation queue.
 * Prevents concurrent cart clicks from executing out of order and overwriting newer server state.
 */
export function createSerializedQueue() {
  let tail: Promise<void> = Promise.resolve();

  return {
    enqueue<T>(task: () => Promise<T>): Promise<T> {
      const next = tail.then(task, task);
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
  };
}
