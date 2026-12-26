import type { CartDto, DishDto, RestaurantDto } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import {
  applyOptimisticAdd,
  applyOptimisticRemove,
  applyOptimisticUpdateQty,
  checkPreliminaryDishSafety,
  createEmptyCartDto,
  createSerializedQueue,
} from '../src/lib/cartOptimistic.js';
import { queryKeys } from '../src/lib/queryKeys.js';

const openRestaurant: RestaurantDto = {
  id: 'R001',
  name: 'Spice Route',
  city: 'Bengaluru',
  cuisine: 'South Indian',
  description: 'Tasty food',
  lat: 12.97,
  lng: 77.59,
  rating: 4.5,
  open_hours: '09:00-23:00',
  is_open: true,
  currently_open: true,
  availability_reason: 'Open now',
  price_band: 2,
  estimated_eta_minutes: 30,
  distance_km: 2.1,
  eta_source: 'city_fallback',
};

const otherRestaurant: RestaurantDto = {
  ...openRestaurant,
  id: 'R002',
  name: 'Curry House',
};

const vegDish: DishDto = {
  id: 'D0001',
  restaurant_id: 'R001',
  name: 'Masala Dosa',
  price_paise: 14900,
  price_inr: 149,
  veg_type: 'veg',
  jain_friendly: false,
  allergens: [],
  spice_level: 2,
  prep_minutes: 15,
  rating: 4.6,
  is_available: true,
  estimated_eta_minutes: 30,
};

const peanutDish: DishDto = {
  ...vegDish,
  id: 'D0002',
  name: 'Peanut Chutney Idli',
  price_paise: 12000,
  price_inr: 120,
  allergens: ['peanuts'],
};

const nonVegDish: DishDto = {
  ...vegDish,
  id: 'D0003',
  name: 'Chicken Curry',
  price_paise: 29900,
  price_inr: 299,
  veg_type: 'nonveg',
};

describe('Phase 4.1 optimistic cart & safety helpers', () => {
  it('blocks known-invalid dishes before optimistic insertion', () => {
    expect(
      checkPreliminaryDishSafety(
        vegDish,
        { ...openRestaurant, currently_open: false },
        { diet: 'veg', allergens: [] },
      ),
    ).toMatchObject({ allowed: false, code: 'RESTAURANT_CLOSED' });

    expect(
      checkPreliminaryDishSafety({ ...vegDish, is_available: false }, openRestaurant, {
        diet: 'veg',
        allergens: [],
      }),
    ).toMatchObject({ allowed: false, code: 'DISH_UNAVAILABLE' });

    expect(
      checkPreliminaryDishSafety(nonVegDish, openRestaurant, { diet: 'veg', allergens: [] }),
    ).toMatchObject({ allowed: false, code: 'DIET_CONFLICT' });

    expect(
      checkPreliminaryDishSafety(vegDish, openRestaurant, { diet: 'jain', allergens: [] }),
    ).toMatchObject({ allowed: false, code: 'DIET_CONFLICT' });

    expect(
      checkPreliminaryDishSafety(peanutDish, openRestaurant, {
        diet: 'nonveg',
        allergens: ['peanuts'],
      }),
    ).toMatchObject({ allowed: false, code: 'ALLERGEN_CONFLICT' });

    expect(
      checkPreliminaryDishSafety(vegDish, openRestaurant, { diet: 'veg', allergens: ['peanuts'] }),
    ).toEqual({ allowed: true });
  });

  it('adds, increments, updates quantity, and removes items with exact integer paise totals', () => {
    const step1 = applyOptimisticAdd(undefined, vegDish, openRestaurant, 1);
    expect(step1.conflict).toBe(false);
    expect(step1.cart.item_count).toBe(1);
    expect(step1.cart.subtotal_paise).toBe(14900);
    expect(step1.cart.total_inr).toBe(149);

    const step2 = applyOptimisticAdd(step1.cart, vegDish, openRestaurant, 2);
    expect(step2.conflict).toBe(false);
    expect(step2.cart.item_count).toBe(3);
    expect(step2.cart.subtotal_paise).toBe(44700);
    expect(step2.cart.total_inr).toBe(447);

    const step3 = applyOptimisticUpdateQty(step2.cart, vegDish.id, 2);
    expect(step3.item_count).toBe(2);
    expect(step3.subtotal_paise).toBe(29800);

    const step4 = applyOptimisticRemove(step3, vegDish.id);
    expect(step4.items).toHaveLength(0);
    expect(step4.restaurant).toBeNull();
    expect(step4.total_paise).toBe(0);
  });

  it('preserves single-restaurant cart conflict without mutating existing cart', () => {
    const initial: CartDto = applyOptimisticAdd(
      createEmptyCartDto(),
      vegDish,
      openRestaurant,
      1,
    ).cart;

    const conflictAttempt = applyOptimisticAdd(
      initial,
      { ...vegDish, id: 'D0999', restaurant_id: 'R002' },
      otherRestaurant,
      1,
      false,
    );
    expect(conflictAttempt.conflict).toBe(true);
    expect(conflictAttempt.cart.restaurant?.id).toBe('R001');
    expect(conflictAttempt.cart.items).toHaveLength(1);
  });

  it('serializes rapid mutations in strict FIFO order despite varying network latencies', async () => {
    const queue = createSerializedQueue();
    const order: string[] = [];

    const first = queue.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 35));
      order.push('first');
      return 1;
    });
    const second = queue.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push('second');
      return 2;
    });
    const third = queue.enqueue(async () => {
      order.push('third');
      return 3;
    });

    await Promise.all([first, second, third]);
    expect(order).toEqual(['first', 'second', 'third']);
  });

  it('scopes private query keys by userId to prevent cross-account cache leakage', () => {
    expect(queryKeys.cart('user-a')).toEqual(['user', 'user-a', 'cart']);
    expect(queryKeys.cart('user-b')).toEqual(['user', 'user-b', 'cart']);
    expect(queryKeys.cart('user-a')).not.toEqual(queryKeys.cart('user-b'));
    expect(queryKeys.orders('user-a')[0]).toBe('user');
    expect(queryKeys.mcpTokens('user-a')[0]).toBe('user');
    expect(queryKeys.restaurants({}, null)[0]).toBe('catalog');
  });
});
