import type { SupabaseClient } from '@supabase/supabase-js';
import {
  integerRupeesToPaise,
  isProfileComplete,
  paiseToRupees,
  type ProfileDbRow,
  type ProfileResponse,
  type UpdateProfileRequest,
} from '@twiggy/shared';
import {
  ensureProfileRow,
  updateProfileRow,
  type ProfileUpdateColumns,
} from '../repositories/profile.repository.js';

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
): Promise<ProfileResponse> {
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

  if (Object.keys(updates).length === 0) {
    return getOwnProfile(userClient, userId);
  }

  const updated = await updateProfileRow(userClient, userId, updates);
  return toProfileResponse(updated);
}
