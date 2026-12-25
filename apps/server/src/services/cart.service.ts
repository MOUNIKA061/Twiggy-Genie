import type { SupabaseClient } from '@supabase/supabase-js';
import {
  MAX_ITEM_QUANTITY,
  paiseToRupees,
  type AddCartItemRequest,
  type CartDto,
  type CartItemDto,
  type UpdateCartItemRequest,
} from '@twiggy/shared';
import { assertDishSafe } from '../guardrails/dietAllergen.js';
import { evaluateRestaurantAvailability } from '../guardrails/openingHours.js';
import {
  findDishById,
  findDishesByIds,
  findRestaurantById,
} from '../repositories/catalog.repository.js';
import {
  clearAndAbandonCart,
  createActiveCart,
  deleteCartItem,
  findActiveCartByUser,
  findCartItemByDish,
  insertCartItem,
  listCartItems,
  revokeActiveConfirmationsForCart,
  updateCartItemQuantity,
} from '../repositories/commerce.repository.js';
import { findProfileByUserId } from '../repositories/profile.repository.js';
import { AppError } from '../utils/errors.js';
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

export async function getCart(
  adminClient: SupabaseClient,
  userId: string,
  now: Date = new Date(),
): Promise<CartDto> {
  const cart = await findActiveCartByUser(adminClient, userId);
  if (!cart) {
    return emptyCartDto();
  }

  const [itemRows, restaurantRow, profile] = await Promise.all([
    listCartItems(adminClient, cart.id),
    findRestaurantById(adminClient, cart.restaurant_id),
    findProfileByUserId(adminClient, userId),
  ]);

  if (!restaurantRow || itemRows.length === 0) {
    return {
      ...emptyCartDto(),
      cart_id: cart.id,
      version: cart.version,
      restaurant: restaurantRow
        ? toRestaurantDto(restaurantRow, {
            userLat: profile?.latitude ?? null,
            userLng: profile?.longitude ?? null,
            now,
          })
        : null,
    };
  }

  const dishRows = await findDishesByIds(
    adminClient,
    itemRows.map((i) => i.dish_id),
  );
  const dishById = new Map(dishRows.map((d) => [d.id, d]));

  const items: CartItemDto[] = [];
  let subtotalPaise = 0;
  let itemCount = 0;
  let maxPrepMinutes = 0;

  for (const row of itemRows) {
    const dish = dishById.get(row.dish_id);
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

  const restaurantDto = toRestaurantDto(restaurantRow, {
    userLat: profile?.latitude ?? null,
    userLng: profile?.longitude ?? null,
    prepMinutes: maxPrepMinutes || 15,
    now,
  });

  // No invented delivery fees or promotional discounts (matches schema defaults).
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

export async function addCartItem(
  adminClient: SupabaseClient,
  userId: string,
  input: AddCartItemRequest,
  now: Date = new Date(),
): Promise<CartDto> {
  const [dish, profile] = await Promise.all([
    findDishById(adminClient, input.dish_id),
    findProfileByUserId(adminClient, userId),
  ]);

  if (!dish) {
    throw new AppError({
      statusCode: 404,
      code: 'DISH_NOT_FOUND',
      message: `Dish ${input.dish_id} not found`,
    });
  }

  const restaurant = await findRestaurantById(adminClient, dish.restaurant_id);
  if (!restaurant) {
    throw new AppError({
      statusCode: 404,
      code: 'RESTAURANT_NOT_FOUND',
      message: `Restaurant ${dish.restaurant_id} not found`,
    });
  }

  const availability = evaluateRestaurantAvailability(restaurant, now);
  if (!availability.currentlyOpen) {
    throw new AppError({
      statusCode: 409,
      code: 'RESTAURANT_CLOSED',
      message: `${restaurant.name} cannot accept orders right now: ${availability.reason}`,
    });
  }

  // Deterministic diet and allergen guardrails from the latest trusted user profile.
  assertDishSafe(dish, {
    diet: profile?.diet ?? null,
    allergens: profile?.allergens ?? [],
  });

  let activeCart = await findActiveCartByUser(adminClient, userId);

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
  }

  const existingItem = await findCartItemByDish(adminClient, activeCart.id, dish.id);
  if (existingItem) {
    const nextQty = existingItem.quantity + input.quantity;
    if (nextQty > MAX_ITEM_QUANTITY) {
      throw new AppError({
        statusCode: 400,
        code: 'QUANTITY_LIMIT_EXCEEDED',
        message: `Maximum quantity per dish is ${MAX_ITEM_QUANTITY}`,
      });
    }
    await updateCartItemQuantity(adminClient, existingItem.id, nextQty);
  } else {
    await insertCartItem(adminClient, {
      cart_id: activeCart.id,
      restaurant_id: dish.restaurant_id,
      dish_id: dish.id,
      quantity: input.quantity,
    });
  }

  await revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId);
  return getCart(adminClient, userId, now);
}

export async function updateCartItemQty(
  adminClient: SupabaseClient,
  userId: string,
  dishId: string,
  input: UpdateCartItemRequest,
  now: Date = new Date(),
): Promise<CartDto> {
  const activeCart = await findActiveCartByUser(adminClient, userId);
  if (!activeCart) {
    throw new AppError({
      statusCode: 404,
      code: 'CART_ITEM_NOT_FOUND',
      message: 'No active cart found',
    });
  }

  const existingItem = await findCartItemByDish(adminClient, activeCart.id, dishId);
  if (!existingItem) {
    throw new AppError({
      statusCode: 404,
      code: 'CART_ITEM_NOT_FOUND',
      message: `Dish ${dishId} is not in your cart`,
    });
  }

  const [dish, restaurant, profile] = await Promise.all([
    findDishById(adminClient, dishId),
    findRestaurantById(adminClient, activeCart.restaurant_id),
    findProfileByUserId(adminClient, userId),
  ]);

  if (!dish || !restaurant) {
    throw new AppError({
      statusCode: 404,
      code: 'DISH_NOT_FOUND',
      message: 'Dish or restaurant no longer exists',
    });
  }

  const availability = evaluateRestaurantAvailability(restaurant, now);
  if (!availability.currentlyOpen) {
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

  await updateCartItemQuantity(adminClient, existingItem.id, input.quantity);
  await revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId);
  return getCart(adminClient, userId, now);
}

export async function removeCartItem(
  adminClient: SupabaseClient,
  userId: string,
  dishId: string,
  now: Date = new Date(),
): Promise<CartDto> {
  const activeCart = await findActiveCartByUser(adminClient, userId);
  if (!activeCart) {
    throw new AppError({
      statusCode: 404,
      code: 'CART_ITEM_NOT_FOUND',
      message: 'No active cart found',
    });
  }

  const deleted = await deleteCartItem(adminClient, activeCart.id, dishId);
  if (!deleted) {
    throw new AppError({
      statusCode: 404,
      code: 'CART_ITEM_NOT_FOUND',
      message: `Dish ${dishId} is not in your cart`,
    });
  }

  await revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId);
  return getCart(adminClient, userId, now);
}

export async function clearCart(adminClient: SupabaseClient, userId: string): Promise<CartDto> {
  const activeCart = await findActiveCartByUser(adminClient, userId);
  if (activeCart) {
    await revokeActiveConfirmationsForCart(adminClient, activeCart.id, userId);
    await clearAndAbandonCart(adminClient, activeCart.id, userId);
  }
  return emptyCartDto();
}
