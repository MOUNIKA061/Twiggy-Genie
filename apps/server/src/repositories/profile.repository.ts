import type { SupabaseClient } from '@supabase/supabase-js';
import type { Allergen, City, Diet, ProfileDbRow } from '@twiggy/shared';
import { measureDbCall } from '../utils/requestTiming.js';

const PROFILE_SELECT_COLUMNS =
  'user_id, display_name, city, diet, allergens, default_budget_paise, address, latitude, longitude, is_eval_user, created_at, updated_at';

export interface ProfileUpdateColumns {
  display_name?: string | null;
  city?: City | null;
  diet?: Diet | null;
  allergens?: Allergen[];
  default_budget_paise?: number | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface CreateEvalProfileInput {
  user_id: string;
  city: City;
  diet: Diet;
  allergens: Allergen[];
  default_budget_paise: number | null;
}

export async function findProfileByUserId(
  client: SupabaseClient,
  userId: string,
): Promise<ProfileDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    client.from('profiles').select(PROFILE_SELECT_COLUMNS).eq('user_id', userId).maybeSingle(),
  );

  if (error) {
    throw error;
  }

  return data as ProfileDbRow | null;
}

/**
 * Idempotently creates a minimal profile row without ever overwriting existing
 * preferences (ignoreDuplicates: true).
 */
export async function ensureProfileRow(
  client: SupabaseClient,
  userId: string,
): Promise<ProfileDbRow> {
  const existing = await findProfileByUserId(client, userId);
  if (existing) {
    return existing;
  }

  const { error: upsertError } = await client
    .from('profiles')
    .upsert(
      { user_id: userId, is_eval_user: false },
      { onConflict: 'user_id', ignoreDuplicates: true },
    );

  if (upsertError) {
    throw upsertError;
  }

  const row = await findProfileByUserId(client, userId);
  if (!row) {
    throw new Error('Failed to load profile after initialization');
  }
  return row;
}

export async function updateProfileRow(
  client: SupabaseClient,
  userId: string,
  updates: ProfileUpdateColumns,
): Promise<ProfileDbRow> {
  await ensureProfileRow(client, userId);

  const { data, error } = await client
    .from('profiles')
    .update(updates)
    .eq('user_id', userId)
    .select(PROFILE_SELECT_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  return data as ProfileDbRow;
}

export async function insertEvalProfileRow(
  adminClient: SupabaseClient,
  input: CreateEvalProfileInput,
): Promise<ProfileDbRow> {
  const { data, error } = await adminClient
    .from('profiles')
    .insert({
      user_id: input.user_id,
      display_name: 'Evaluation User',
      city: input.city,
      diet: input.diet,
      allergens: input.allergens,
      default_budget_paise: input.default_budget_paise,
      is_eval_user: true,
    })
    .select(PROFILE_SELECT_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  return data as ProfileDbRow;
}
