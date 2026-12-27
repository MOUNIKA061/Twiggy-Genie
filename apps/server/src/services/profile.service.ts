import type { SupabaseClient } from '@supabase/supabase-js';
import {
  SoftPreferencesSchema,
  integerRupeesToPaise,
  isProfileComplete,
  paiseToRupees,
  type ProfileDbRow,
  type ProfileResponse,
  type SoftPreferences,
  type UpdateProfileRequest,
} from '@twiggy/shared';
import {
  findActiveCartByUser,
  revokeActiveConfirmationsForCart,
} from '../repositories/commerce.repository.js';
import {
  ensureProfileRow,
  updateProfileRow,
  type ProfileUpdateColumns,
} from '../repositories/profile.repository.js';
import { discoveryMenuCache, invalidateUserProfileCache } from '../utils/cache.js';

function sanitizePreferences(raw: unknown): SoftPreferences {
  const parsed = SoftPreferencesSchema.safeParse(raw && typeof raw === 'object' ? raw : {});
  return parsed.success ? parsed.data : {};
}

export function toProfileResponse(row: ProfileDbRow): ProfileResponse {
  return {
    user_id: row.user_id,
    display_name: row.display_name,
    city: row.city,
    diet: row.diet,
    allergens: [...(row.allergens ?? [])],
    default_budget_paise: row.default_budget_paise,
    default_budget_inr:
      row.default_budget_paise !== null
        ? Math.round(paiseToRupees(row.default_budget_paise))
        : null,
    address: row.address,
    latitude: row.latitude,
    longitude: row.longitude,
    preferences: sanitizePreferences(row.preferences),
    is_eval_user: row.is_eval_user,
    is_complete: isProfileComplete(row),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getOwnProfile(
  userClient: SupabaseClient,
  userId: string,
): Promise<ProfileResponse> {
  const row = await ensureProfileRow(userClient, userId);
  return toProfileResponse(row);
}

export async function updateOwnProfile(
  userClient: SupabaseClient,
  userId: string,
  input: UpdateProfileRequest,
  adminClient?: SupabaseClient,
): Promise<ProfileResponse> {
  const current = await ensureProfileRow(userClient, userId);
  const updates: ProfileUpdateColumns = {};

  if (input.display_name !== undefined) updates.display_name = input.display_name;
  if (input.city !== undefined) updates.city = input.city;
  if (input.diet !== undefined) updates.diet = input.diet;
  if (input.allergens !== undefined) updates.allergens = [...input.allergens];
  if (input.default_budget_inr !== undefined) {
    updates.default_budget_paise =
      input.default_budget_inr === null ? null : integerRupeesToPaise(input.default_budget_inr);
  }
  if (input.address !== undefined) updates.address = input.address;
  if (input.latitude !== undefined) updates.latitude = input.latitude;
  if (input.longitude !== undefined) updates.longitude = input.longitude;
  if (input.preferences !== undefined) {
    const merged: SoftPreferences = {
      ...sanitizePreferences(current.preferences),
      ...input.preferences,
    };
    updates.preferences = merged;
  }

  if (Object.keys(updates).length === 0) {
    return toProfileResponse(current);
  }

  const updated = await updateProfileRow(userClient, userId, updates);

  // Immediately clear user profile + discovery caches so updated constraints apply everywhere.
  invalidateUserProfileCache(userId);
  discoveryMenuCache.clear();

  // Revoke any active pending confirmations if safety/checkout-relevant fields changed.
  const checkoutConstraintChanged =
    input.diet !== undefined ||
    input.allergens !== undefined ||
    input.city !== undefined ||
    input.address !== undefined ||
    input.default_budget_inr !== undefined;
  if (checkoutConstraintChanged) {
    const clientForRevoke = adminClient ?? userClient;
    try {
      const activeCart = await findActiveCartByUser(clientForRevoke, userId);
      if (activeCart) {
        await revokeActiveConfirmationsForCart(clientForRevoke, activeCart.id, userId);
      }
    } catch {
      // Non-fatal if user-scoped RLS blocks direct confirmations access; controller passes adminClient when wired.
    }
  }

  return toProfileResponse(updated);
}
