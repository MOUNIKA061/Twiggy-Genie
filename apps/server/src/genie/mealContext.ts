import { getMinutesSinceMidnightInIST } from '../guardrails/openingHours.js';

export type MealPeriod = 'breakfast' | 'lunch' | 'evening_snacks' | 'dinner' | 'late_night';
export type DishMealCategory = 'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage' | 'unknown';

export interface MealContext {
  period: MealPeriod;
  label: string;
  istMinutes: number;
  istTimeFormatted: string;
}

/**
 * Resolves the current Indian meal period in Asia/Kolkata using an injectable clock
 * for deterministic tests. Meal context is strictly a SOFT recommendation signal —
 * explicit user intent always takes precedence.
 */
export function resolveMealContext(now: Date = new Date()): MealContext {
  const mins = getMinutesSinceMidnightInIST(now);
  const hh = String(Math.floor(mins / 60)).padStart(2, '0');
  const mm = String(mins % 60).padStart(2, '0');
  const istTimeFormatted = `${hh}:${mm} IST`;

  if (mins >= 6 * 60 && mins < 11 * 60) {
    return { period: 'breakfast', label: 'Breakfast', istMinutes: mins, istTimeFormatted };
  }
  if (mins >= 11 * 60 && mins < 15 * 60) {
    return { period: 'lunch', label: 'Lunch', istMinutes: mins, istTimeFormatted };
  }
  if (mins >= 15 * 60 && mins < 18 * 60) {
    return {
      period: 'evening_snacks',
      label: 'Evening Snacks',
      istMinutes: mins,
      istTimeFormatted,
    };
  }
  if (mins >= 18 * 60 && mins < 23 * 60) {
    return { period: 'dinner', label: 'Dinner', istMinutes: mins, istTimeFormatted };
  }
  return { period: 'late_night', label: 'Late Night', istMinutes: mins, istTimeFormatted };
}

/**
 * Deterministic dish-name category classifier (no nutrition/ingredient invention).
 * Returns "unknown" when no pattern matches cleanly.
 */
export function classifyDishMealCategory(dishName: string): DishMealCategory {
  const name = dishName.toLowerCase();

  if (
    /(ice cream|gulab jamun|kheer|halwa|brownie|cake|pastry|payasam|rasmalai|laddu|dessert|sweet|jalebi|kulfi)/.test(
      name,
    )
  ) {
    return 'dessert';
  }
  if (/(tea|chai|coffee|lassi|juice|shake|mojito|soda|buttermilk|drink)/.test(name)) {
    return 'beverage';
  }
  if (
    /(dosa|idli|upma|poha|uttapam|pongal|paratha|omelette|scramble|toast|pancake|vada pav|appam|puttu)/.test(
      name,
    )
  ) {
    return 'breakfast';
  }
  if (
    /(samosa|chaat|pakora|bhel|pani puri|sev puri|momos|fries|roll|sandwich|burger|cutlet|tikki|manchurian|puff|bhaji|medu vada|spring roll)/.test(
      name,
    )
  ) {
    return 'snack';
  }
  if (
    /(thali|biryani|pulao|rice|curry|masala|dal|korma|paneer|butter|tikka|kadai|roti|naan|bowl|noodles|fried rice|meal|combo|platter|khichdi|rajma|chole|sambar)/.test(
      name,
    )
  ) {
    return 'main';
  }
  return 'unknown';
}

export function isDishCategorySuitedForMeal(
  category: DishMealCategory,
  period: MealPeriod,
): boolean {
  switch (period) {
    case 'breakfast':
      return category === 'breakfast';
    case 'lunch':
    case 'dinner':
      return category === 'main';
    case 'evening_snacks':
      return category === 'snack' || category === 'breakfast' || category === 'dessert';
    case 'late_night':
      return category === 'main' || category === 'snack' || category === 'dessert';
  }
}
