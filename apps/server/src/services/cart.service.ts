import { performance } from 'node:perf_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  MAX_ITEM_QUANTITY,
  paiseToRupees,
  type AddCartItemRequest,
  type CartDto,
  type CartItemDto,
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

function emptyCartDto(): CartDto {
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
 * Pure helper assembling an authoritative CartDto from already-fetched rows so
 * cart mutations never have to re-query profile, restaurant, cart, or the
 * mutated dish a second time.
 */
function buildCartDtoFromRows(options: {
  cart: CartDbRow;
  restaurant: RestaurantDbRow;
  profile: ProfileDbRow | null;
  itemRows: ReadonlyArray<CartItemDbRow>;
  dishesById: ReadonlyMap<string, DishDbRow>;
  now: Date;
}): CartDto {
  const { cart, restaurant, profile, itemRows, dishesById, now } = options;

  if (itemRows.length === 0) {
    return {
      ...emptyCartDto(),
      cart_id: cart.id,
      version: cart.version,
      restaurant: toRestaurantDto(restaurant, {
        userLat: profile?.latitude ?? null,
        userLng: profile?.longitude ?? null,
        now,
      }),
    };
  }

  const items: CartItemDto[] = [];
  let subtotalPaise = 0;
  let itemCount = 0;
  let maxPrepMinutes = 0;

  for (const row of itemRows) {
    const dish = dishesById.get(row.dish_id);
    if (!dish) continue;
    const lineTotalPaise = dish.price_paise * row.quantity;
    subtotalPaise += lineTotalPaise;
    itemCount += row.quantity;
    if (dish.prep_minutes > maxPrepMinutes) {
      maxPrepMinutes = dish.prep_minutes;
    }

    items.push({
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
    });
  }

  const restaurantDto = toRestaurantDto(restaurant, {
    userLat: profile?.latitude ?? null,
    userLng: profile?.longitude ?? null,
    prepMinutes: maxPrepMinutes || 15,
    now,
  });

  const deliveryFeePaise = 0;
  const discountPaise = 0;
  const totalPaise = subtotalPaise + deliveryFeePaise - discountPaise;

  return {
    cart_id: cart.id,
    restaurant: restaurantDto,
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
    estimated_delivery_minutes: restaurantDto.estimated_eta_minutes,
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

  const [itemRows, restaurantRow] = await Promise.all([
    listCartItems(adminClient, cart.id),
    findRestaurantById(adminClient, cart.restaurant_id),
  ]);

  if (!restaurantRow) {
    return {
      ...emptyCartDto(),
      cart_id: cart.id,
      version: cart.version,
    };
  }

  const dishMap = await hydrateMissingDishes(adminClient, itemRows, new Map());
  return buildCartDtoFromRows({
    cart,
    restaurant: restaurantRow,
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
): Promise<CartDto> {
  setTimingOperation('add_cart_item');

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

  // Wave 2: restaurant lookup + (if cart matches) current cart items in parallel.
  const sameRestaurantCart = initialCart && initialCart.restaurant_id === dish.restaurant_id;
  const [restaurant, existingItems] = await Promise.all([
    findRestaurantById(adminClient, dish.restaurant_id),
    sameRestaurantCart ? listCartItems(adminClient, initialCart.id) : Promise.resolve([]),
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

  if (activeCart && activeCart.restaurant_id !== dish.restaurant_id) {
    if (!input.replace_cart) {
      throw new AppError({
        statusCode: 409,
        code: 'CART_RESTAURANT_CONFLICT',
        message:
          'Your active cart contains items from another restaurant. Confirm replacing the cart to switch restaurants.',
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
  }

  if (!activeCart) {
    activeCart = await createActiveCart(adminClient, userId, dish.restaurant_id);
    if (activeCart.restaurant_id !== dish.restaurant_id) {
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

  // Wave 3: revoke stale confirmations AND hydrate only other dishes in parallel (skipping re-fetch of cart/profile/restaurant/mutated dish!).
  const knownDishes = new Map<string, DishDbRow>([[dish.id, dish]]);
  const [, dishMap, refreshedCart] = await Promise.all([
    revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId),
    hydrateMissingDishes(adminClient, nextItems, knownDishes),
    findActiveCartByUser(adminClient, userId),
  ]);

  return buildCartDtoFromRows({
    cart: refreshedCart ?? { ...activeCart, version: activeCart.version + 1 },
    restaurant,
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

  // Wave 2: restaurant + cart items in parallel.
  const [restaurant, itemRows] = await Promise.all([
    findRestaurantById(adminClient, activeCart.restaurant_id),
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

  const [, dishMap, refreshedCart] = await Promise.all([
    revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId),
    hydrateMissingDishes(adminClient, nextItems, new Map([[dish.id, dish]])),
    findActiveCartByUser(adminClient, userId),
  ]);

  return buildCartDtoFromRows({
    cart: refreshedCart ?? { ...activeCart, version: activeCart.version + 1 },
    restaurant,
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

  const [deleted, restaurant, itemRows] = await Promise.all([
    deleteCartItem(adminClient, activeCart.id, dishId),
    findRestaurantById(adminClient, activeCart.restaurant_id),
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

  const [, dishMap, refreshedCart] = await Promise.all([
    revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId),
    hydrateMissingDishes(adminClient, remainingItems, new Map()),
    findActiveCartByUser(adminClient, userId),
  ]);

  if (!restaurant) {
    return { ...emptyCartDto(), cart_id: activeCart.id, version: activeCart.version + 1 };
  }

  return buildCartDtoFromRows({
    cart: refreshedCart ?? { ...activeCart, version: activeCart.version + 1 },
    restaurant,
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
