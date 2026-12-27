import type { Cuisine } from '@twiggy/shared';
import { getMinutesSinceMidnightInIST } from '../guardrails/openingHours.js';

export type MealPeriod = 'breakfast' | 'lunch' | 'evening_snacks' | 'dinner' | 'late_night';
export type DishMealCategory = 'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage' | 'unknown';

export interface MealContext {
  period: MealPeriod;
  label: string;
  istMinutes: number;
  istTimeFormatted: string;
}

const EXPLICIT_CUISINES = [
  ['Chinese', /\bchinese\b/i],
  ['North Indian', /\bnorth indian\b/i],
  ['South Indian', /\bsouth indian\b/i],
  ['Street Food', /\bstreet food\b/i],
] as const satisfies ReadonlyArray<readonly [Cuisine, RegExp]>;

/** A single named cuisine is a constraint. Dish names alone do not imply a restaurant cuisine. */
export function inferExplicitCuisine(text: string): Cuisine | null {
  const matches = EXPLICIT_CUISINES.filter(([, pattern]) => pattern.test(text));
  if (matches.length !== 1) return null;
  const [cuisine, pattern] = matches[0]!;
  const match = pattern.exec(text);
  const before = text.slice(0, match?.index ?? 0);
  return /\b(?:no|not|avoid|without|except|anything but|don't want)\s+(?:any\s+)?$/i.test(before)
    ? null
    : cuisine;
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
 * Deterministic dish-name category classifier covering all 47 unique base dishes
 * in the Twiggy catalogue (no nutrition/ingredient invention).
 * Returns "unknown" when no pattern matches cleanly.
 */
export function classifyDishMealCategory(dishName: string): DishMealCategory {
  const name = dishName.toLowerCase();

  if (
    /(ice cream|gulab jamun|kheer|halwa|brownie|cake|pastry|payasam|rasmalai|laddu|dessert|sweet|jalebi|kulfi|fruit custard|custard|peanut chikki|chikki|mithai)/.test(
      name,
    )
  ) {
    return 'dessert';
  }
  if (/(tea|chai|coffee|lassi|juice|shake|mojito|soda|buttermilk|drink|beverage)/.test(name)) {
    return 'beverage';
  }
  if (
    /(dosa|idli|upma|poha|uttapam|pongal|paratha|omelette|scramble|toast|pancake|vada pav|medu vada|appam|puttu)/.test(
      name,
    )
  ) {
    return 'breakfast';
  }
  if (
    /(samosa|chaat|pakora|bhel|pani puri|sev puri|dabeli|momos|fries|roll|sandwich|burger|cutlet|tikki|manchurian|puff|bhaji|spring roll|chilli paneer)/.test(
      name,
    )
  ) {
    return 'snack';
  }
  if (
    /(thali|biryani|pulao|rice|curry|masala|dal|korma|paneer|butter|tikka|kadai|roti|naan|bowl|noodles|fried rice|meal|combo|platter|khichdi|rajma|chole|sambar|salad|rogan josh|fish fry|chettinad chicken|kung pao chicken)/.test(
      name,
    )
  ) {
    return 'main';
  }
  return 'unknown';
}

/**
 * Detects when a user's query or text explicitly asks for a single food category
 * (e.g. "desserts", "drinks", "breakfast", "snacks"). Returns null when mixed/unspecified.
 */
export function inferRequestedDishCategory(
  text?: string,
): Exclude<DishMealCategory, 'unknown'> | null {
  if (!text) return null;
  const lower = text.trim().toLowerCase();
  if (!lower) return null;
  const hits: Array<Exclude<DishMealCategory, 'unknown'>> = [];
  if (
    /\b(dessert|desserts|sweet|sweets|mithai|ice cream|gulab jamun|rasmalai|brownie|custard|chikki|cake|kulfi|halwa|kheer|jalebi)\b/.test(
      lower,
    )
  ) {
    hits.push('dessert');
  }
  if (
    /\b(drink|drinks|beverage|beverages|cold drink|chai|tea|coffee|lassi|juice|shake|mojito|soda|buttermilk)\b/.test(
      lower,
    )
  ) {
    hits.push('beverage');
  }
  if (/\b(breakfast|dosa|idli|upma|poha|paratha|uttapam|medu vada|vada pav)\b/.test(lower)) {
    hits.push('breakfast');
  }
  if (/\b(snack|snacks|chaat|samosa|momos|fries|pani puri|bhel|dabeli|pav bhaji)\b/.test(lower)) {
    hits.push('snack');
  }
  if (/\b(main course|mains|thali|biryani|curry|dinner meal|lunch meal)\b/.test(lower)) {
    hits.push('main');
  }
  return hits.length === 1 ? hits[0]! : null;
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
