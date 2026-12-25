import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { integerRupeesToPaise } from '@twiggy/shared';
import { describe, expect, it } from 'vitest';
import {
  DatasetValidationError,
  loadAndValidateDatasetFromDisk,
  validateAndTransformDataset,
} from '../../../../scripts/lib/dataset.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const DATA_DIR = path.join(REPO_ROOT, 'data');

describe('dataset validation and transformation', () => {
  it('converts integer rupees to exact integer paise and rejects invalid values', () => {
    expect(integerRupeesToPaise(0)).toBe(0);
    expect(integerRupeesToPaise(343)).toBe(34300);
    expect(() => integerRupeesToPaise(12.5)).toThrow(RangeError);
    expect(() => integerRupeesToPaise(-10)).toThrow(RangeError);
  });

  it('validates the full Twiggy dataset on disk and preserves original IDs and anomalies', async () => {
    const dataset = await loadAndValidateDatasetFromDisk(DATA_DIR);

    expect(dataset.summary.restaurantCount).toBe(120);
    expect(dataset.summary.dishCount).toBe(3000);
    expect(dataset.summary.intentCount).toBe(40);
    expect(Object.keys(dataset.summary.cityCounts)).toHaveLength(6);
    expect(dataset.summary.closedRestaurantIds).toHaveLength(9);
    expect(dataset.summary.duplicateDishNameExtraRows).toBe(882);
    expect(dataset.summary.spiceLevelZeroCount).toBe(430);
    expect(dataset.summary.nonStandardDescriptionIds).toEqual([
      'R007',
      'R023',
      'R041',
      'R058',
      'R077',
      'R096',
      'R111',
      'R118',
    ]);

    const firstDish = dataset.dishRows.find((d) => d.id === 'D0001');
    expect(firstDish?.restaurant_id).toBe('R001');
    expect(firstDish?.price_paise).toBe(34300);
  });

  it('rejects duplicate restaurant IDs and orphan dish references', () => {
    const validRestaurant = {
      id: 'R001',
      name: 'Test Kitchen',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      description: 'South Indian favourites in Bengaluru, cooked fresh.',
      lat: 12.97,
      lng: 77.59,
      rating: 4.2,
      open_hours: '10:00-23:00',
      is_open: true,
      price_band: 2,
    };

    expect(() =>
      validateAndTransformDataset({
        rawRestaurants: [validRestaurant, validRestaurant],
        rawDishes: [],
      }),
    ).toThrow(DatasetValidationError);

    expect(() =>
      validateAndTransformDataset({
        rawRestaurants: [validRestaurant],
        rawDishes: [
          {
            id: 'D0001',
            restaurant_id: 'R999',
            name: 'Orphan Dish',
            veg_type: 'veg',
            jain_friendly: false,
            spice_level: 2,
            allergens: [],
            price: 150,
            prep_minutes: 15,
            rating: 4.0,
          },
        ],
      }),
    ).toThrow(/unknown restaurant_id/);
  });

  it('rejects non-integer or negative prices', () => {
    const validRestaurant = {
      id: 'R001',
      name: 'Test Kitchen',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      description: 'South Indian favourites in Bengaluru, cooked fresh.',
      lat: 12.97,
      lng: 77.59,
      rating: 4.2,
      open_hours: '10:00-23:00',
      is_open: true,
      price_band: 2,
    };

    expect(() =>
      validateAndTransformDataset({
        rawRestaurants: [validRestaurant],
        rawDishes: [
          {
            id: 'D0001',
            restaurant_id: 'R001',
            name: 'Float Price Dish',
            veg_type: 'veg',
            jain_friendly: false,
            spice_level: 1,
            allergens: [],
            price: 99.5,
            prep_minutes: 10,
            rating: 4.0,
          },
        ],
      }),
    ).toThrow(DatasetValidationError);
  });

  it('produces identical idempotent seed payloads across repeated runs', async () => {
    const run1 = await loadAndValidateDatasetFromDisk(DATA_DIR);
    const run2 = await loadAndValidateDatasetFromDisk(DATA_DIR);

    expect(run1.restaurantRows).toEqual(run2.restaurantRows);
    expect(run1.dishRows).toEqual(run2.dishRows);
  });
});
