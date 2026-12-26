import { normalizeAllergen, type Allergen, type Diet, type DishVegType } from '@twiggy/shared';
import { AppError } from '../utils/errors.js';

export interface DishSafetyInput {
  id: string;
  name: string;
  veg_type: DishVegType;
  jain_friendly: boolean;
  allergens: ReadonlyArray<string> | null | undefined;
  is_available: boolean;
}

export interface SafetyEvaluationResult {
  allowed: boolean;
  code?:
    'DISH_UNAVAILABLE' | 'DIET_CONFLICT' | 'ALLERGEN_INFORMATION_UNKNOWN' | 'ALLERGEN_CONFLICT';
  message?: string;
  conflictingAllergens?: Allergen[];
}

const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

/**
 * Returns the stricter of the authenticated user's saved diet and an optional
 * caller-supplied filter so client requests can narrow results safely but
 * never weaken saved dietary restrictions.
 */
export function resolveEffectiveDiet(
  savedDiet: Diet | null | undefined,
  requestedDiet: Diet | null | undefined,
): Diet | undefined {
  if (savedDiet && requestedDiet) {
    return DIET_STRICTNESS[savedDiet] >= DIET_STRICTNESS[requestedDiet] ? savedDiet : requestedDiet;
  }
  return savedDiet ?? requestedDiet ?? undefined;
}

export function isDishCompatibleWithDiet(
  dish: Pick<DishSafetyInput, 'veg_type' | 'jain_friendly'>,
  diet: Diet,
): boolean {
  switch (diet) {
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'veg':
      return dish.veg_type === 'veg';
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return true;
  }
}

export function normalizeAllergenSet(rawAllergens: ReadonlyArray<string>): Allergen[] | null {
  const result = new Set<Allergen>();
  for (const raw of rawAllergens) {
    const normalized = normalizeAllergen(raw);
    if (!normalized) {
      return null;
    }
    result.add(normalized);
  }
  return [...result];
}

/**
 * Deterministically evaluates whether a dish is safe for a given diet and allergen list.
 * Missing or unrecognized allergen metadata is NEVER treated as verified allergen-free
 * when the user has restricted allergens.
 */
export function evaluateDishSafety(
  dish: DishSafetyInput,
  restrictions: { diet?: Diet | null; allergens?: ReadonlyArray<string> },
): SafetyEvaluationResult {
  if (!dish.is_available) {
    return {
      allowed: false,
      code: 'DISH_UNAVAILABLE',
      message: `${dish.name} (${dish.id}) is currently unavailable`,
    };
  }

  if (restrictions.diet && !isDishCompatibleWithDiet(dish, restrictions.diet)) {
    return {
      allowed: false,
      code: 'DIET_CONFLICT',
      message: `${dish.name} (${dish.id}) does not satisfy the ${restrictions.diet} dietary rule`,
    };
  }

  const restrictedList = restrictions.allergens ?? [];
  if (restrictedList.length > 0) {
    if (!Array.isArray(dish.allergens)) {
      return {
        allowed: false,
        code: 'ALLERGEN_INFORMATION_UNKNOWN',
        message: `Allergen information for ${dish.name} (${dish.id}) is missing and cannot be verified safe`,
      };
    }

    const normalizedDishAllergens = normalizeAllergenSet(dish.allergens);
    const normalizedUserAllergens = normalizeAllergenSet(restrictedList);

    if (normalizedDishAllergens === null || normalizedUserAllergens === null) {
      return {
        allowed: false,
        code: 'ALLERGEN_INFORMATION_UNKNOWN',
        message: `Allergen information for ${dish.name} (${dish.id}) contains unrecognized values`,
      };
    }

    const conflicts = normalizedUserAllergens.filter((allergen) =>
      normalizedDishAllergens.includes(allergen),
    );
    if (conflicts.length > 0) {
      return {
        allowed: false,
        code: 'ALLERGEN_CONFLICT',
        message: `${dish.name} (${dish.id}) contains restricted allergen(s): ${conflicts.join(', ')}`,
        conflictingAllergens: conflicts,
      };
    }
  }

  return { allowed: true };
}

export function assertDishSafe(
  dish: DishSafetyInput,
  restrictions: { diet?: Diet | null; allergens?: ReadonlyArray<string> },
): void {
  const result = evaluateDishSafety(dish, restrictions);
  if (!result.allowed && result.code && result.message) {
    throw new AppError({
      statusCode: result.code === 'DISH_UNAVAILABLE' ? 409 : 422,
      code: result.code,
      message: result.message,
      ...(result.conflictingAllergens
        ? { details: { allergens: result.conflictingAllergens } }
        : {}),
    });
  }
}
