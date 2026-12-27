import { describe, expect, it } from 'vitest';
import {
  PLACEHOLDER_FOOD_IMAGE,
  dishImage,
  normalizeDishFamily,
  resolveDishAssetKey,
  restaurantCoverImage,
} from '../src/lib/catalogVisuals.js';

describe('Canonical dish & restaurant image resolution', () => {
  it('never matches "ice" inside "Rice" (Jeera Rice, Lemon Rice, Fried Rice)', () => {
    expect(resolveDishAssetKey({ name: 'Jeera Rice', veg_type: 'veg' })).toBe('plain_rice');
    expect(resolveDishAssetKey({ name: 'Jeera Rice (Large)', veg_type: 'veg' })).toBe('plain_rice');
    expect(resolveDishAssetKey({ name: 'Lemon Rice (Combo)', veg_type: 'veg' })).toBe('lemon_rice');
    expect(resolveDishAssetKey({ name: 'Schezwan Fried Rice', veg_type: 'veg' })).toBe(
      'fried_rice',
    );

    expect(dishImage({ name: 'Jeera Rice', veg_type: 'veg' }, 'North Indian')).not.toBe(
      dishImage({ name: 'Chocolate Brownie', veg_type: 'veg' }, 'Desserts'),
    );
    expect(dishImage({ name: 'Jeera Rice', veg_type: 'veg' }, 'North Indian')).not.toBe(
      dishImage({ name: 'Rasmalai', veg_type: 'veg' }, 'Desserts'),
    );
  });

  it('strips size and combo suffixes consistently', () => {
    expect(normalizeDishFamily('Masala Dosa (Large)')).toBe('masala dosa');
    expect(normalizeDishFamily('Paneer Butter Masala (Combo)')).toBe('paneer butter masala');
    expect(dishImage({ name: 'Masala Dosa (Large)', veg_type: 'veg' }, 'South Indian')).toBe(
      dishImage({ name: 'Masala Dosa', veg_type: 'veg' }, 'South Indian'),
    );
  });

  it('maps distinct dishes inside the same restaurant to distinct semantic assets', () => {
    const dosa = dishImage({ name: 'Masala Dosa', veg_type: 'veg' }, 'South Indian');
    const idli = dishImage({ name: 'Idli Sambar', veg_type: 'veg' }, 'South Indian');
    const gulab = dishImage({ name: 'Gulab Jamun', veg_type: 'veg' }, 'Desserts');
    const rasmalai = dishImage({ name: 'Rasmalai', veg_type: 'veg' }, 'Desserts');
    const kadai = dishImage({ name: 'Kadai Paneer', veg_type: 'veg' }, 'North Indian');
    const chicken = dishImage({ name: 'Butter Chicken', veg_type: 'nonveg' }, 'North Indian');

    expect(dosa).not.toBe(idli);
    expect(gulab).not.toBe(rasmalai);
    expect(kadai).not.toBe(chicken);
  });

  it('never returns non-veg imagery for a clearly vegetarian dish and falls back safely', () => {
    const vegChickenName = resolveDishAssetKey({ name: 'Mock Chicken Curry', veg_type: 'veg' });
    expect(vegChickenName).toBeNull();

    const vegSeafoodFallback = dishImage({ name: 'Chef Special', veg_type: 'veg' }, 'Seafood');
    expect(vegSeafoodFallback).not.toBe(
      dishImage({ name: 'Prawn Curry', veg_type: 'nonveg' }, 'Seafood'),
    );

    expect(dishImage({ name: 'Unknown Experimental Dish', veg_type: 'veg' })).toBe(
      PLACEHOLDER_FOOD_IMAGE,
    );
  });

  it('assigns distinct illustrative covers across restaurants of the same cuisine', () => {
    const covers = new Set([
      restaurantCoverImage({ id: 'R001', name: 'Dosa Hub 1', cuisine: 'South Indian' }),
      restaurantCoverImage({ id: 'R002', name: 'Dosa Express 2', cuisine: 'South Indian' }),
      restaurantCoverImage({ id: 'R010', name: 'Tiffin Hub 10', cuisine: 'South Indian' }),
      restaurantCoverImage({ id: 'R020', name: 'South Darbar 20', cuisine: 'South Indian' }),
    ]);
    expect(covers.size).toBeGreaterThanOrEqual(2);
  });
});
