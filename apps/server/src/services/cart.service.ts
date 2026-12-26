import { performance } from 'node:perf_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  MAX_ITEM_QUANTITY,
  paiseToRupees,
  type AddCartItemRequest,
  type CartDto,
  type CartItemDto,
  type CartRestaurantGroupDto,
  type ProfileDbRow,
  type UpdateCartItemRequest,
} from '@twiggy/shared';
import { assertDishSafe } from '../guardrails/dietAllergen.js';
import { evaluateRestaurantAvailability } from '../guardrails/openingHours.js';
import {
  findDishById,
  findDishesByIds,
  findRestaurantById,
  type DishDbRow,
  type RestaurantDbRow,
} from '../repositories/catalog.repository.js';
import {
  clearAndAbandonCart,
  createActiveCart,
  deleteCartItem,
  findActiveCartByUser,
  insertCartItem,
  listCartItems,
  revokeActiveConfirmationsForCart,
  updateCartItemQuantity,
  type CartDbRow,
  type CartItemDbRow,
} from '../repositories/commerce.repository.js';
import { findProfileByUserId } from '../repositories/profile.repository.js';
import { AppError } from '../utils/errors.js';
import { recordGuardrailDuration, setTimingOperation } from '../utils/requestTiming.js';
import { toRestaurantDto } from './catalog.service.js';

export interface CartServiceOptions {
  /** Enables adding dishes from multiple restaurants into one active cart (requires Migration 6). */
  multiRestaurantEnabled?: boolean;
}

function emptyCartDto(): CartDto {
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
 * Pure helper assembling an authoritative single- or multi-restaurant CartDto
 * from already-fetched rows. Always populates restaurant_groups cleanly.
 */
function buildCartDtoFromRows(options: {
  cart: CartDbRow;
  restaurantsById: ReadonlyMap<string, RestaurantDbRow>;
  profile: ProfileDbRow | null;
  itemRows: ReadonlyArray<CartItemDbRow>;
  dishesById: ReadonlyMap<string, DishDbRow>;
  now: Date;
}): CartDto {
  const { cart, restaurantsById, profile, itemRows, dishesById, now } = options;

  if (itemRows.length === 0) {
    const primary = cart.restaurant_id ? restaurantsById.get(cart.restaurant_id) : undefined;
    return {
      ...emptyCartDto(),
      cart_id: cart.id,
      version: cart.version,
      restaurant: primary
        ? toRestaurantDto(primary, {
            userLat: profile?.latitude ?? null,
            userLng: profile?.longitude ?? null,
            now,
          })
        : null,
    };
  }

  const items: CartItemDto[] = [];
  const rowsByRest = new Map<
    string,
    { items: CartItemDto[]; subtotalPaise: number; count: number; maxPrep: number }
  >();
  let subtotalPaise = 0;
  let itemCount = 0;

  for (const row of itemRows) {
    const dish = dishesById.get(row.dish_id);
    if (!dish) continue;
    const restRow = restaurantsById.get(row.restaurant_id);
    const lineTotalPaise = dish.price_paise * row.quantity;
    subtotalPaise += lineTotalPaise;
    itemCount += row.quantity;

    const dto: CartItemDto = {
      id: row.id,
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      allergens: [...(dish.allergens ?? [])],
      spice_level: dish.spice_level,
      prep_minutes: dish.prep_minutes,
      unit_price_paise: dish.price_paise,
      unit_price_inr: paiseToRupees(dish.price_paise),
      quantity: row.quantity,
      line_total_paise: lineTotalPaise,
      line_total_inr: paiseToRupees(lineTotalPaise),
      is_available: dish.is_available,
      restaurant_id: row.restaurant_id,
      ...(restRow ? { restaurant_name: restRow.name } : {}),
    };
    items.push(dto);

    const group = rowsByRest.get(row.restaurant_id) ?? {
      items: [],
      subtotalPaise: 0,
      count: 0,
      maxPrep: 0,
    };
    group.items.push(dto);
    group.subtotalPaise += lineTotalPaise;
    group.count += row.quantity;
    if (dish.prep_minutes > group.maxPrep) group.maxPrep = dish.prep_minutes;
    rowsByRest.set(row.restaurant_id, group);
  }

  const restaurantGroups: CartRestaurantGroupDto[] = [];
  let maxEta: number | null = null;
  for (const [restId, grp] of [...rowsByRest.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const restRow = restaurantsById.get(restId);
    if (!restRow) continue;
    const restDto = toRestaurantDto(restRow, {
      userLat: profile?.latitude ?? null,
      userLng: profile?.longitude ?? null,
      prepMinutes: grp.maxPrep || 15,
      now,
    });
    if (restDto.estimated_eta_minutes !== null) {
      maxEta =
        maxEta === null
          ? restDto.estimated_eta_minutes
          : Math.max(maxEta, restDto.estimated_eta_minutes);
    }
    restaurantGroups.push({
      restaurant: restDto,
      items: grp.items,
      item_count: grp.count,
      subtotal_paise: grp.subtotalPaise,
      subtotal_inr: paiseToRupees(grp.subtotalPaise),
      delivery_fee_paise: 0,
      delivery_fee_inr: 0,
      estimated_delivery_minutes: restDto.estimated_eta_minutes,
    });
  }

  const deliveryFeePaise = 0;
  const discountPaise = 0;
  const totalPaise = subtotalPaise + deliveryFeePaise - discountPaise;

  return {
    cart_id: cart.id,
    restaurant: restaurantGroups[0]?.restaurant ?? null,
    restaurant_groups: restaurantGroups,
    is_multi_restaurant: restaurantGroups.length > 1,
    version: cart.version,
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
    estimated_delivery_minutes: maxEta,
  };
}

async function hydrateMissingDishes(
  adminClient: SupabaseClient,
  itemRows: ReadonlyArray<CartItemDbRow>,
  knownDishes: ReadonlyMap<string, DishDbRow>,
): Promise<Map<string, DishDbRow>> {
  const dishMap = new Map(knownDishes);
  const missingIds = [...new Set(itemRows.map((r) => r.dish_id).filter((id) => !dishMap.has(id)))];
  if (missingIds.length > 0) {
    const fetched = await findDishesByIds(adminClient, missingIds);
    for (const d of fetched) dishMap.set(d.id, d);
  }
  return dishMap;
}

async function hydrateRestaurants(
  adminClient: SupabaseClient,
  itemRows: ReadonlyArray<CartItemDbRow>,
  fallbackRestId: string | null,
  known: ReadonlyMap<string, RestaurantDbRow>,
): Promise<Map<string, RestaurantDbRow>> {
  const restMap = new Map(known);
  const ids = new Set<string>(itemRows.map((r) => r.restaurant_id));
  if (fallbackRestId) ids.add(fallbackRestId);
  const missing = [...ids].filter((id) => !restMap.has(id));
  if (missing.length > 0) {
    const fetched = await Promise.all(missing.map((id) => findRestaurantById(adminClient, id)));
    for (const r of fetched) {
      if (r) restMap.set(r.id, r);
    }
  }
  return restMap;
}

export async function getCart(
  adminClient: SupabaseClient,
  userId: string,
  now: Date = new Date(),
): Promise<CartDto> {
  setTimingOperation('get_cart');
  const [cart, profile] = await Promise.all([
    findActiveCartByUser(adminClient, userId),
    findProfileByUserId(adminClient, userId),
  ]);
  if (!cart) {
    return emptyCartDto();
  }

  const itemRows = await listCartItems(adminClient, cart.id);
  const [dishMap, restMap] = await Promise.all([
    hydrateMissingDishes(adminClient, itemRows, new Map()),
    hydrateRestaurants(adminClient, itemRows, cart.restaurant_id, new Map()),
  ]);

  if (restMap.size === 0) {
    return {
      ...emptyCartDto(),
      cart_id: cart.id,
      version: cart.version,
    };
  }

  return buildCartDtoFromRows({
    cart,
    restaurantsById: restMap,
    profile,
    itemRows,
    dishesById: dishMap,
    now,
  });
}

export async function addCartItem(
  adminClient: SupabaseClient,
  userId: string,
  input: AddCartItemRequest,
  now: Date = new Date(),
  serviceOptions: CartServiceOptions = {},
): Promise<CartDto> {
  setTimingOperation('add_cart_item');
  const multiRestEnabled = Boolean(serviceOptions.multiRestaurantEnabled);

  // Wave 1: independent lookups in parallel (avoids waiting for dish before loading cart/profile).
  const [dish, profile, initialCart] = await Promise.all([
    findDishById(adminClient, input.dish_id),
    findProfileByUserId(adminClient, userId),
    findActiveCartByUser(adminClient, userId),
  ]);

  if (!dish) {
    throw new AppError({
      statusCode: 404,
      code: 'DISH_NOT_FOUND',
      message: `Dish ${input.dish_id} not found`,
    });
  }

  // Wave 2: restaurant lookup + current cart items in parallel.
  const loadExistingItems =
    Boolean(initialCart) && (multiRestEnabled || initialCart?.restaurant_id === dish.restaurant_id);
  const [restaurant, existingItems] = await Promise.all([
    findRestaurantById(adminClient, dish.restaurant_id),
    loadExistingItems && initialCart
      ? listCartItems(adminClient, initialCart.id)
      : Promise.resolve([]),
  ]);

  if (!restaurant) {
    throw new AppError({
      statusCode: 404,
      code: 'RESTAURANT_NOT_FOUND',
      message: `Restaurant ${dish.restaurant_id} not found`,
    });
  }

  const g0 = performance.now();
  const availability = evaluateRestaurantAvailability(restaurant, now);
  if (!availability.currentlyOpen) {
    recordGuardrailDuration(performance.now() - g0);
    throw new AppError({
      statusCode: 409,
      code: 'RESTAURANT_CLOSED',
      message: `${restaurant.name} cannot accept orders right now: ${availability.reason}`,
    });
  }

  assertDishSafe(dish, {
    diet: profile?.diet ?? null,
    allergens: profile?.allergens ?? [],
  });
  recordGuardrailDuration(performance.now() - g0);

  let activeCart = initialCart;
  let currentItems = existingItems;

  if (activeCart && !multiRestEnabled && activeCart.restaurant_id !== dish.restaurant_id) {
    if (!input.replace_cart) {
      throw new AppError({
        statusCode: 409,
        code: 'CART_RESTAURANT_CONFLICT',
        message:
          activeCart.restaurant_id === null
            ? 'Your active cart contains items from multiple restaurants. Remove extra restaurant items, complete checkout, or confirm replacing the cart.'
            : 'Your active cart contains items from another restaurant. Confirm replacing the cart to switch restaurants.',
        details: {
          current_restaurant_id: activeCart.restaurant_id,
          requested_restaurant_id: dish.restaurant_id,
        },
      });
    }

    await revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId);
    await clearAndAbandonCart(adminClient, activeCart.id, userId);
    activeCart = await createActiveCart(adminClient, userId, dish.restaurant_id);
    currentItems = [];
  } else if (activeCart && multiRestEnabled && input.replace_cart) {
    await revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId);
    await clearAndAbandonCart(adminClient, activeCart.id, userId);
    activeCart = await createActiveCart(adminClient, userId, null);
    currentItems = [];
  }

  if (!activeCart) {
    activeCart = await createActiveCart(
      adminClient,
      userId,
      multiRestEnabled ? null : dish.restaurant_id,
    );
    if (!multiRestEnabled && activeCart.restaurant_id !== dish.restaurant_id) {
      throw new AppError({
        statusCode: 409,
        code: 'CART_RESTAURANT_CONFLICT',
        message: 'A concurrent cart was opened for a different restaurant. Please retry.',
      });
    }
    currentItems = [];
  }

  const existingItem = currentItems.find((i) => i.dish_id === dish.id);
  let mutatedRow: CartItemDbRow;

  if (existingItem) {
    const nextQty = existingItem.quantity + input.quantity;
    if (nextQty > MAX_ITEM_QUANTITY) {
      throw new AppError({
        statusCode: 400,
        code: 'QUANTITY_LIMIT_EXCEEDED',
        message: `Maximum quantity per dish is ${MAX_ITEM_QUANTITY}`,
      });
    }
    mutatedRow = await updateCartItemQuantity(adminClient, existingItem.id, nextQty);
  } else {
    mutatedRow = await insertCartItem(adminClient, {
      cart_id: activeCart.id,
      restaurant_id: dish.restaurant_id,
      dish_id: dish.id,
      quantity: input.quantity,
    });
  }

  const nextItems = existingItem
    ? currentItems.map((i) => (i.id === mutatedRow.id ? mutatedRow : i))
    : [...currentItems, mutatedRow].sort((a, b) => a.dish_id.localeCompare(b.dish_id));

  // Wave 3: revoke stale confirmations AND hydrate only missing dishes/restaurants in parallel.
  const knownDishes = new Map<string, DishDbRow>([[dish.id, dish]]);
  const knownRests = new Map<string, RestaurantDbRow>([[restaurant.id, restaurant]]);
  const [, dishMap, restMap, refreshedCart] = await Promise.all([
    revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId),
    hydrateMissingDishes(adminClient, nextItems, knownDishes),
    hydrateRestaurants(adminClient, nextItems, activeCart.restaurant_id, knownRests),
    findActiveCartByUser(adminClient, userId),
  ]);

  return buildCartDtoFromRows({
    cart: refreshedCart ?? { ...activeCart, version: activeCart.version + 1 },
    restaurantsById: restMap,
    profile,
    itemRows: nextItems,
    dishesById: dishMap,
    now,
  });
}

export async function updateCartItemQty(
  adminClient: SupabaseClient,
  userId: string,
  dishId: string,
  input: UpdateCartItemRequest,
  now: Date = new Date(),
): Promise<CartDto> {
  setTimingOperation('update_cart_item');

  // Wave 1: independent lookups in parallel.
  const [activeCart, dish, profile] = await Promise.all([
    findActiveCartByUser(adminClient, userId),
    findDishById(adminClient, dishId),
    findProfileByUserId(adminClient, userId),
  ]);

  if (!activeCart) {
    throw new AppError({
      statusCode: 404,
      code: 'CART_ITEM_NOT_FOUND',
      message: 'No active cart found',
    });
  }

  if (!dish) {
    throw new AppError({
      statusCode: 404,
      code: 'DISH_NOT_FOUND',
      message: 'Dish no longer exists',
    });
  }

  // Wave 2: dish's restaurant + cart items in parallel (supports multi-restaurant items).
  const [restaurant, itemRows] = await Promise.all([
    findRestaurantById(adminClient, dish.restaurant_id),
    listCartItems(adminClient, activeCart.id),
  ]);

  const existingItem = itemRows.find((i) => i.dish_id === dishId);
  if (!existingItem) {
    throw new AppError({
      statusCode: 404,
      code: 'CART_ITEM_NOT_FOUND',
      message: `Dish ${dishId} is not in your cart`,
    });
  }

  if (!restaurant) {
    throw new AppError({
      statusCode: 404,
      code: 'RESTAURANT_NOT_FOUND',
      message: 'Restaurant no longer exists',
    });
  }

  const g0 = performance.now();
  const availability = evaluateRestaurantAvailability(restaurant, now);
  if (!availability.currentlyOpen) {
    recordGuardrailDuration(performance.now() - g0);
    throw new AppError({
      statusCode: 409,
      code: 'RESTAURANT_CLOSED',
      message: `${restaurant.name} is currently closed: ${availability.reason}`,
    });
  }

  assertDishSafe(dish, {
    diet: profile?.diet ?? null,
    allergens: profile?.allergens ?? [],
  });
  recordGuardrailDuration(performance.now() - g0);

  const mutatedRow = await updateCartItemQuantity(adminClient, existingItem.id, input.quantity);
  const nextItems = itemRows.map((i) => (i.id === mutatedRow.id ? mutatedRow : i));

  const [, dishMap, restMap, refreshedCart] = await Promise.all([
    revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId),
    hydrateMissingDishes(adminClient, nextItems, new Map([[dish.id, dish]])),
    hydrateRestaurants(
      adminClient,
      nextItems,
      activeCart.restaurant_id,
      new Map([[restaurant.id, restaurant]]),
    ),
    findActiveCartByUser(adminClient, userId),
  ]);

  return buildCartDtoFromRows({
    cart: refreshedCart ?? { ...activeCart, version: activeCart.version + 1 },
    restaurantsById: restMap,
    profile,
    itemRows: nextItems,
    dishesById: dishMap,
    now,
  });
}

export async function removeCartItem(
  adminClient: SupabaseClient,
  userId: string,
  dishId: string,
  now: Date = new Date(),
): Promise<CartDto> {
  setTimingOperation('remove_cart_item');

  const [activeCart, profile] = await Promise.all([
    findActiveCartByUser(adminClient, userId),
    findProfileByUserId(adminClient, userId),
  ]);
  if (!activeCart) {
    throw new AppError({
      statusCode: 404,
      code: 'CART_ITEM_NOT_FOUND',
      message: 'No active cart found',
    });
  }

  const [deleted, itemRows] = await Promise.all([
    deleteCartItem(adminClient, activeCart.id, dishId),
    listCartItems(adminClient, activeCart.id),
  ]);

  if (!deleted) {
    throw new AppError({
      statusCode: 404,
      code: 'CART_ITEM_NOT_FOUND',
      message: `Dish ${dishId} is not in your cart`,
    });
  }

  const remainingItems = itemRows.filter((i) => i.dish_id !== dishId);

  const [, dishMap, restMap, refreshedCart] = await Promise.all([
    revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId),
    hydrateMissingDishes(adminClient, remainingItems, new Map()),
    hydrateRestaurants(adminClient, remainingItems, activeCart.restaurant_id, new Map()),
    findActiveCartByUser(adminClient, userId),
  ]);

  return buildCartDtoFromRows({
    cart: refreshedCart ?? { ...activeCart, version: activeCart.version + 1 },
    restaurantsById: restMap,
    profile,
    itemRows: remainingItems,
    dishesById: dishMap,
    now,
  });
}

export async function clearCart(adminClient: SupabaseClient, userId: string): Promise<CartDto> {
  setTimingOperation('clear_cart');
  const activeCart = await findActiveCartByUser(adminClient, userId);
  if (activeCart) {
    await Promise.all([
      revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId),
      clearAndAbandonCart(adminClient, activeCart.id, userId),
    ]);
  }
  return emptyCartDto();
}
