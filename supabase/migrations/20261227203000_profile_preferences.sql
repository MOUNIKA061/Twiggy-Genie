-- Backward-compatible soft food preferences column on public.profiles.
-- Hard safety constraints (diet, allergens) remain separate enforced columns.
-- DO NOT APPLY to Supabase Cloud until explicitly approved by the developer.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS preferences jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_preferences_is_object'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_preferences_is_object
      CHECK (jsonb_typeof(preferences) = 'object');
  END IF;
END
$$;

-- Preserve least-privilege column-level update grant (matches existing RLS policies).
GRANT UPDATE (
  display_name,
  city,
  diet,
  allergens,
  default_budget_paise,
  address,
  latitude,
  longitude,
  preferences
) ON public.profiles TO authenticated;
