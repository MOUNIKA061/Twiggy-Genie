import {
  paiseToRupees,
  type Allergen,
  type CartDto,
  type CartItemDto,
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

export function recalculateCartTotals(
  cart: CartDto,
  items: CartItemDto[],
  restaurant: RestaurantDto | null,
): CartDto {
  if (items.length === 0) {
    return {
      ...createEmptyCartDto(),
      cart_id: cart.cart_id,
      version: cart.version,
    };
  }

  let subtotalPaise = 0;
  let itemCount = 0;
  let maxPrep = 0;

  for (const item of items) {
    subtotalPaise += item.unit_price_paise * item.quantity;
    itemCount += item.quantity;
    if (item.prep_minutes > maxPrep) maxPrep = item.prep_minutes;
  }

  const deliveryFeePaise = cart.delivery_fee_paise;
  const discountPaise = cart.discount_paise;
  const totalPaise = Math.max(0, subtotalPaise + deliveryFeePaise - discountPaise);

  return {
    ...cart,
    restaurant,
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
    estimated_delivery_minutes:
      cart.estimated_delivery_minutes ?? (maxPrep > 0 ? maxPrep + 15 : null),
  };
}

export function applyOptimisticAdd(
  current: CartDto | undefined,
  dish: DishDto,
  restaurant: RestaurantDto,
  quantity: number,
  replaceCart = false,
): { conflict: true; cart: CartDto } | { conflict: false; cart: CartDto } {
  const base = current ?? createEmptyCartDto();

  if (
    !replaceCart &&
    base.items.length > 0 &&
    base.restaurant &&
    base.restaurant.id !== restaurant.id
  ) {
    return { conflict: true, cart: base };
  }

  const workingItems = replaceCart ? [] : [...base.items];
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
    };
  } else {
    const linePaise = dish.price_paise * quantity;
    workingItems.push({
      id: `optimistic-${dish.id}`,
      dish_id: dish.id,
      name: dish.name,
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
    cart: recalculateCartTotals(base, workingItems, restaurant),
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
