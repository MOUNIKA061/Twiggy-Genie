import { describe, expect, it } from 'vitest';
import { evaluateDishSafety, isDishCompatibleWithDiet } from '../../src/guardrails/dietAllergen.js';
import { evaluateRestaurantAvailability } from '../../src/guardrails/openingHours.js';
import { calculateHaversineKm, estimateDeliveryEta } from '../../src/services/eta.service.js';
import {
  canCancelOrder,
  computeTargetSimulatedStatus,
  getPendingOrderTransitions,
} from '../../src/simulator/orderLifecycle.js';

describe('diet & allergen guardrails', () => {
  it('maps veg, jain, eggetarian, and nonveg rules accurately', () => {
    const jainDish = { veg_type: 'veg' as const, jain_friendly: true };
    const vegDish = { veg_type: 'veg' as const, jain_friendly: false };
    const eggDish = { veg_type: 'egg' as const, jain_friendly: false };
    const nonvegDish = { veg_type: 'nonveg' as const, jain_friendly: false };

    expect(isDishCompatibleWithDiet(jainDish, 'jain')).toBe(true);
    expect(isDishCompatibleWithDiet(vegDish, 'jain')).toBe(false);
    expect(isDishCompatibleWithDiet(eggDish, 'veg')).toBe(false);
    expect(isDishCompatibleWithDiet(nonvegDish, 'veg')).toBe(false);
    expect(isDishCompatibleWithDiet(eggDish, 'eggetarian')).toBe(true);
    expect(isDishCompatibleWithDiet(nonvegDish, 'eggetarian')).toBe(false);
    expect(isDishCompatibleWithDiet(nonvegDish, 'nonveg')).toBe(true);
  });

  it('rejects allergen conflicts and refuses unknown/missing allergen data', () => {
    const peanutDish = {
      id: 'D0001',
      name: 'Peanut Chikki',
      veg_type: 'veg' as const,
      jain_friendly: true,
      allergens: ['peanut'],
      is_available: true,
    };

    const conflict = evaluateDishSafety(peanutDish, { diet: 'nonveg', allergens: ['peanuts'] });
    expect(conflict.allowed).toBe(false);
    expect(conflict.code).toBe('ALLERGEN_CONFLICT');
    expect(conflict.conflictingAllergens).toEqual(['peanut']);

    const unknown = evaluateDishSafety(
      { ...peanutDish, allergens: null },
      { diet: 'veg', allergens: ['peanut'] },
    );
    expect(unknown.allowed).toBe(false);
    expect(unknown.code).toBe('ALLERGEN_INFORMATION_UNKNOWN');

    const badMeta = evaluateDishSafety(
      { ...peanutDish, allergens: ['mystery_nut'] },
      { diet: 'veg', allergens: ['peanut'] },
    );
    expect(badMeta.allowed).toBe(false);
    expect(badMeta.code).toBe('ALLERGEN_INFORMATION_UNKNOWN');

    const unavailable = evaluateDishSafety(
      { ...peanutDish, is_available: false },
      { diet: 'nonveg', allergens: [] },
    );
    expect(unavailable.allowed).toBe(false);
    expect(unavailable.code).toBe('DISH_UNAVAILABLE');
  });
});

describe('opening hours in Asia/Kolkata (including overnight)', () => {
  it('respects explicit is_open = false regardless of hours', () => {
    // 14:00 IST (08:30 UTC)
    const daytime = new Date('2026-12-26T08:30:00Z');
    const result = evaluateRestaurantAvailability(
      { is_open: false, open_hours: '10:00-23:00' },
      daytime,
    );
    expect(result.currentlyOpen).toBe(false);
  });

  it('handles overnight window 18:00-02:00 accurately in IST', () => {
    // 01:00 IST = 19:30 UTC previous day -> OPEN
    expect(
      evaluateRestaurantAvailability(
        { is_open: true, open_hours: '18:00-02:00' },
        new Date('2026-12-25T19:30:00Z'),
      ).currentlyOpen,
    ).toBe(true);

    // 22:00 IST = 16:30 UTC -> OPEN
    expect(
      evaluateRestaurantAvailability(
        { is_open: true, open_hours: '18:00-02:00' },
        new Date('2026-12-26T16:30:00Z'),
      ).currentlyOpen,
    ).toBe(true);

    // 12:00 IST = 06:30 UTC -> CLOSED
    expect(
      evaluateRestaurantAvailability(
        { is_open: true, open_hours: '18:00-02:00' },
        new Date('2026-12-26T06:30:00Z'),
      ).currentlyOpen,
    ).toBe(false);
  });
});

describe('ETA calculation', () => {
  it('computes Haversine distance, uses city fallback, and never produces NaN', () => {
    const dist = calculateHaversineKm(
      { lat: 12.9716, lng: 77.5946 },
      { lat: 13.04221, lng: 77.61355 },
    );
    expect(dist).toBeGreaterThan(7);
    expect(dist).toBeLessThan(9);

    const fallback = estimateDeliveryEta({
      restaurantLat: 13.04221,
      restaurantLng: 77.61355,
      restaurantCity: 'Bengaluru',
      prepMinutes: 15,
    });
    expect(fallback.source).toBe('city_fallback');
    expect(fallback.etaMinutes).toBeGreaterThanOrEqual(20);

    const bad = estimateDeliveryEta({
      restaurantLat: Number.NaN,
      restaurantLng: 77.6,
      restaurantCity: 'Bengaluru',
      prepMinutes: 15,
    });
    expect(bad.etaMinutes).toBeNull();
    expect(bad.source).toBe('unavailable');
  });
});

describe('order lifecycle simulator', () => {
  it('advances deterministically from created_at and protects terminal states', () => {
    const createdAt = '2026-12-26T10:00:00.000Z';

    expect(computeTargetSimulatedStatus(createdAt, new Date('2026-12-26T10:00:10.000Z'))).toBe(
      'PLACED',
    );
    expect(computeTargetSimulatedStatus(createdAt, new Date('2026-12-26T10:00:45.000Z'))).toBe(
      'ACCEPTED',
    );
    expect(computeTargetSimulatedStatus(createdAt, new Date('2026-12-26T10:02:00.000Z'))).toBe(
      'PREPARING',
    );
    expect(computeTargetSimulatedStatus(createdAt, new Date('2026-12-26T10:03:30.000Z'))).toBe(
      'OUT_FOR_DELIVERY',
    );
    expect(computeTargetSimulatedStatus(createdAt, new Date('2026-12-26T10:10:00.000Z'))).toBe(
      'DELIVERED',
    );

    expect(
      getPendingOrderTransitions('PLACED', createdAt, new Date('2026-12-26T10:02:00.000Z')),
    ).toEqual(['ACCEPTED', 'PREPARING']);
    expect(
      getPendingOrderTransitions('CANCELLED', createdAt, new Date('2026-12-26T10:10:00.000Z')),
    ).toEqual([]);
    expect(canCancelOrder('PLACED')).toBe(true);
    expect(canCancelOrder('ACCEPTED')).toBe(true);
    expect(canCancelOrder('PREPARING')).toBe(false);
    expect(canCancelOrder('DELIVERED')).toBe(false);
  });
});
