import type { SupabaseClient } from '@supabase/supabase-js';
import type { Allergen, City, Diet, ProfileDbRow, SoftPreferences } from '@twiggy/shared';
import { measureDbCall } from '../utils/requestTiming.js';
import { AppError } from '../utils/errors.js';

const LEGACY_PROFILE_SELECT_COLUMNS =
  'user_id, display_name, city, diet, allergens, default_budget_paise, address, latitude, longitude, is_eval_user, created_at, updated_at';

const PROFILE_SELECT_COLUMNS = `${LEGACY_PROFILE_SELECT_COLUMNS}, preferences`;

function isMissingPreferencesColumnError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  const msg = String((err as { message?: string }).message ?? '');
  return (code === '42703' || code === 'PGRST204') && msg.includes('preferences');
}

export interface ProfileUpdateColumns {
  display_name?: string | null;
  city?: City | null;
  diet?: Diet | null;
  allergens?: Allergen[];
  default_budget_paise?: number | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  preferences?: SoftPreferences;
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
    // Graceful backward compatibility before the optional preferences migration is applied.
    if (isMissingPreferencesColumnError(error)) {
      const legacy = await measureDbCall(() =>
        client
          .from('profiles')
          .select(LEGACY_PROFILE_SELECT_COLUMNS)
          .eq('user_id', userId)
          .maybeSingle(),
      );
      if (legacy.error) throw legacy.error;
      return legacy.data ? { ...(legacy.data as ProfileDbRow), preferences: {} } : null;
    }
    throw error;
  }

  return data
    ? { ...(data as ProfileDbRow), preferences: (data as ProfileDbRow).preferences ?? {} }
    : null;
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
    if (isMissingPreferencesColumnError(error)) {
      if (updates.preferences !== undefined) {
        throw new AppError({
          statusCode: 503,
          code: 'PROFILE_PREFERENCES_UNAVAILABLE',
          message: 'Food preferences cannot be saved yet. Try again after the service is updated.',
        });
      }
      const legacy = await measureDbCall(() =>
        client
          .from('profiles')
          .update(updates)
          .eq('user_id', userId)
          .select(LEGACY_PROFILE_SELECT_COLUMNS)
          .single(),
      );
      if (legacy.error) throw legacy.error;
      return { ...(legacy.data as ProfileDbRow), preferences: {} };
    }
    throw error;
  }

  return { ...(data as ProfileDbRow), preferences: (data as ProfileDbRow).preferences ?? {} };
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
    .select(LEGACY_PROFILE_SELECT_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  return { ...(data as ProfileDbRow), preferences: {} };
}
