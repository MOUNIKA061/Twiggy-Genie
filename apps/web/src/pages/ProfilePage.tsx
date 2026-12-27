import {
  CUISINES,
  KNOWN_ALLERGENS,
  SUPPORTED_CITIES,
  USER_DIETS,
  type Allergen,
  type City,
  type Cuisine,
  type Diet,
  type ProfileResponse,
  type SoftPreferences,
} from '@twiggy/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LogOut, ShieldAlert, Sparkles, Trash2, UserCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label, Select } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { isSupabaseUserEmailVerified } from '../lib/authRedirect.js';
import { listMcpTokensApi, patchOwnProfile, revokeMcpTokenApi } from '../lib/api.js';
import { queryKeys } from '../lib/queryKeys.js';

const MEAL_CATEGORY_OPTIONS: ReadonlyArray<{
  value: 'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage';
  label: string;
}> = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'main', label: 'Main meals' },
  { value: 'snack', label: 'Snacks' },
  { value: 'dessert', label: 'Desserts' },
  { value: 'beverage', label: 'Beverages' },
];

function toggleItem<T>(list: readonly T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

function normalizePreferences(prefs: SoftPreferences) {
  return {
    avoid_desserts: prefs.avoid_desserts ?? false,
    low_sugar: prefs.low_sugar ?? false,
    less_oily_or_fried: prefs.less_oily_or_fried ?? false,
    light_meals: prefs.light_meals ?? false,
    preferred_spice_level: prefs.preferred_spice_level ?? null,
    preferred_cuisines: prefs.preferred_cuisines ?? [],
    avoid_cuisines: prefs.avoid_cuisines ?? [],
    preferred_meal_categories: prefs.preferred_meal_categories ?? [],
    preferred_delivery_minutes: prefs.preferred_delivery_minutes ?? null,
    delivery_instructions: prefs.delivery_instructions ?? null,
    language: prefs.language ?? 'en-IN',
    voice_output: prefs.voice_output ?? true,
  };
}

function ProfileForm({
  profile,
  email,
  emailVerified,
  accessToken,
  userId,
  onSaved,
  onSignOut,
}: {
  profile: ProfileResponse | null;
  email: string;
  emailVerified: boolean;
  accessToken: string | null;
  userId: string;
  onSaved: () => Promise<ProfileResponse | null>;
  onSignOut: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const initialPrefs: SoftPreferences = profile?.preferences ?? {};

  // Personal
  const [displayName, setDisplayName] = useState(profile?.display_name ?? '');
  const [city, setCity] = useState<City | ''>(profile?.city ?? '');
  const [address, setAddress] = useState(profile?.address ?? '');
  const [deliveryInstructions, setDeliveryInstructions] = useState(
    initialPrefs.delivery_instructions ?? '',
  );

  // Hard dietary safety rules
  const [diet, setDiet] = useState<Diet | ''>(profile?.diet ?? '');
  const [allergens, setAllergens] = useState<Allergen[]>(profile?.allergens ?? []);

  // Soft food preferences
  const [avoidDesserts, setAvoidDesserts] = useState(Boolean(initialPrefs.avoid_desserts));
  const [lowSugar, setLowSugar] = useState(Boolean(initialPrefs.low_sugar));
  const [lessOily, setLessOily] = useState(Boolean(initialPrefs.less_oily_or_fried));
  const [lightMeals, setLightMeals] = useState(Boolean(initialPrefs.light_meals));
  const [preferredSpice, setPreferredSpice] = useState<'mild' | 'medium' | 'spicy' | ''>(
    initialPrefs.preferred_spice_level ?? '',
  );
  const [preferredCuisines, setPreferredCuisines] = useState<Cuisine[]>(
    initialPrefs.preferred_cuisines ?? [],
  );
  const [avoidCuisines, setAvoidCuisines] = useState<Cuisine[]>(initialPrefs.avoid_cuisines ?? []);
  const [mealCategories, setMealCategories] = useState<
    Array<'breakfast' | 'main' | 'snack' | 'dessert' | 'beverage'>
  >(initialPrefs.preferred_meal_categories ?? []);

  // Ordering preferences
  const [budgetInr, setBudgetInr] = useState(
    profile?.default_budget_inr ? String(profile.default_budget_inr) : '',
  );
  const [preferredDeliveryMins, setPreferredDeliveryMins] = useState(
    initialPrefs.preferred_delivery_minutes ? String(initialPrefs.preferred_delivery_minutes) : '',
  );

  // Genie preferences
  const [language, setLanguage] = useState<'en-IN' | 'hi-IN'>(initialPrefs.language ?? 'en-IN');
  const [voiceOutput, setVoiceOutput] = useState(initialPrefs.voice_output ?? true);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const tokensQuery = useQuery({
    queryKey: ['mcpTokens', userId],
    queryFn: () => listMcpTokensApi(accessToken ?? ''),
    enabled: Boolean(accessToken),
  });

  const hardChanged =
    (diet || null) !== (profile?.diet ?? null) ||
    [...allergens].sort().join(',') !== [...(profile?.allergens ?? [])].sort().join(',');

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaved(false);
    if (!accessToken) return;

    let parsedBudget: number | null = null;
    if (budgetInr.trim()) {
      const n = Number(budgetInr.trim());
      if (!Number.isInteger(n) || n < 1) {
        setError('Default budget must be a positive whole number in INR.');
        return;
      }
      parsedBudget = n;
    }

    let parsedEta: number | null = null;
    if (preferredDeliveryMins.trim()) {
      const n = Number(preferredDeliveryMins.trim());
      if (!Number.isInteger(n) || n < 5 || n > 180) {
        setError('Preferred delivery time must be between 5 and 180 minutes.');
        return;
      }
      parsedEta = n;
    }

    if (hardChanged) {
      const ok = window.confirm(
        'You are changing hard dietary or allergen safety rules. Any pending order previews will be invalidated and future orders will enforce the new settings. Continue?',
      );
      if (!ok) return;
    }

    setSaving(true);
    try {
      const preferences = normalizePreferences({
        avoid_desserts: avoidDesserts,
        low_sugar: lowSugar,
        less_oily_or_fried: lessOily,
        light_meals: lightMeals,
        preferred_spice_level: preferredSpice || null,
        preferred_cuisines: preferredCuisines,
        avoid_cuisines: avoidCuisines,
        preferred_meal_categories: mealCategories,
        preferred_delivery_minutes: parsedEta,
        delivery_instructions: deliveryInstructions.trim() || null,
        language,
        voice_output: voiceOutput,
      });
      const preferencesChanged =
        JSON.stringify(preferences) !== JSON.stringify(normalizePreferences(initialPrefs));
      await patchOwnProfile(accessToken, {
        display_name: displayName.trim() || null,
        city: city || null,
        diet: diet || null,
        allergens,
        default_budget_inr: parsedBudget,
        address: address.trim() || null,
        ...(preferencesChanged ? { preferences } : {}),
      });
      await onSaved();
      if (userId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.cart(userId) });
      }
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update your profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async (id: string) => {
    if (!accessToken) return;
    setRevokingId(id);
    try {
      await revokeMcpTokenApi(accessToken, id);
      void tokensQuery.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke token.');
    } finally {
      setRevokingId(null);
    }
  };

  const activeTokens = (tokensQuery.data?.tokens ?? []).filter((t) => t.status === 'active');

  return (
    <div className="space-y-6">
      {error ? <Alert variant="error">{error}</Alert> : null}
      {saved ? (
        <Alert variant="success">
          Your profile and preferences were saved. Any outdated checkout previews were cleared.
        </Alert>
      ) : null}

      <form className="space-y-6" onSubmit={(e) => void handleSave(e)}>
        {/* Personal */}
        <Card>
          <CardHeader>
            <h2 className="text-base font-semibold text-stone-900">Personal details</h2>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prof-name">Display name</Label>
                <Input
                  id="prof-name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={100}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prof-email">Email</Label>
                <div className="flex items-center gap-2">
                  <Input id="prof-email" value={email} disabled readOnly className="bg-stone-50" />
                  <Badge variant={emailVerified ? 'success' : 'warning'} className="shrink-0">
                    {emailVerified ? 'Verified' : 'Unverified'}
                  </Badge>
                </div>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prof-city">City</Label>
                <Select
                  id="prof-city"
                  value={city}
                  onChange={(e) => setCity(e.target.value as City | '')}
                >
                  <option value="">Select a city</option>
                  {SUPPORTED_CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prof-address">Delivery address</Label>
                <Input
                  id="prof-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  maxLength={500}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="prof-instructions">Delivery instructions (optional)</Label>
              <Input
                id="prof-instructions"
                placeholder="e.g. Leave at security desk, ring bell once"
                value={deliveryInstructions}
                onChange={(e) => setDeliveryInstructions(e.target.value)}
                maxLength={300}
              />
            </div>
          </CardContent>
        </Card>

        {/* Hard safety rules */}
        <Card className="border-rose-200">
          <CardHeader className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-rose-600" aria-hidden="true" />
              <h2 className="text-base font-semibold text-stone-900">Dietary requirements</h2>
            </div>
            <Badge variant="danger">Hard safety rules</Badge>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-stone-600">
              Enforced strictly by backend code across Genie, REST, and direct MCP calls. Genie
              cannot override or remove these in chat.
            </p>
            <div className="space-y-1.5 sm:max-w-xs">
              <Label htmlFor="prof-diet">Diet</Label>
              <Select
                id="prof-diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value as Diet | '')}
              >
                <option value="">Select a diet</option>
                {USER_DIETS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-stone-800">Declared allergens</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {KNOWN_ALLERGENS.map((item) => {
                  const checked = allergens.includes(item);
                  return (
                    <label
                      key={item}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
                        checked
                          ? 'border-rose-600 bg-rose-50 text-rose-800'
                          : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setSaved(false);
                          setAllergens((prev) => toggleItem(prev, item));
                        }}
                        className="accent-rose-600"
                      />
                      <span>{item.replace('_', ' ')}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </CardContent>
        </Card>

        {/* Soft food preferences */}
        <Card>
          <CardHeader className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-brand-600" aria-hidden="true" />
              <h2 className="text-base font-semibold text-stone-900">Food preferences</h2>
            </div>
            <Badge variant="brand">Soft personalization</Badge>
          </CardHeader>
          <CardContent className="space-y-5">
            <p className="text-xs text-stone-600">
              Used for ranking and friendly conflict warnings. Your current craving can override
              these for a single order without changing your profile.
            </p>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {[
                { label: 'Avoid desserts', checked: avoidDesserts, set: setAvoidDesserts },
                { label: 'Prefer low sugar', checked: lowSugar, set: setLowSugar },
                {
                  label: 'Prefer less fried or oily food',
                  checked: lessOily,
                  set: setLessOily,
                },
                { label: 'Prefer light meals', checked: lightMeals, set: setLightMeals },
              ].map((opt) => (
                <label
                  key={opt.label}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-stone-200 px-3 py-2 text-sm text-stone-800 hover:bg-stone-50"
                >
                  <input
                    type="checkbox"
                    checked={opt.checked}
                    onChange={(e) => {
                      setSaved(false);
                      opt.set(e.target.checked);
                    }}
                    className="accent-brand-600"
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>

            <div className="space-y-1.5 sm:max-w-xs">
              <Label htmlFor="prof-spice">Preferred spice level</Label>
              <Select
                id="prof-spice"
                value={preferredSpice}
                onChange={(e) =>
                  setPreferredSpice(e.target.value as 'mild' | 'medium' | 'spicy' | '')
                }
              >
                <option value="">No preference</option>
                <option value="mild">Mild</option>
                <option value="medium">Medium</option>
                <option value="spicy">Spicy</option>
              </Select>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-stone-800">Preferred cuisines</legend>
              <div className="flex flex-wrap gap-2">
                {CUISINES.map((c) => {
                  const active = preferredCuisines.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        setSaved(false);
                        setPreferredCuisines((prev) => toggleItem(prev, c));
                      }}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                        active
                          ? 'border-brand-600 bg-brand-50 text-brand-800'
                          : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                      }`}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-stone-800">Cuisines to avoid</legend>
              <div className="flex flex-wrap gap-2">
                {CUISINES.map((c) => {
                  const active = avoidCuisines.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        setSaved(false);
                        setAvoidCuisines((prev) => toggleItem(prev, c));
                      }}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                        active
                          ? 'border-amber-600 bg-amber-50 text-amber-800'
                          : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                      }`}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-stone-800">
                Preferred meal categories
              </legend>
              <div className="flex flex-wrap gap-2">
                {MEAL_CATEGORY_OPTIONS.map((opt) => {
                  const active = mealCategories.includes(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setSaved(false);
                        setMealCategories((prev) => toggleItem(prev, opt.value));
                      }}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                        active
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                          : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          </CardContent>
        </Card>

        {/* Ordering & Genie preferences */}
        <Card>
          <CardHeader>
            <h2 className="text-base font-semibold text-stone-900">Ordering &amp; Genie</h2>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prof-budget">Default budget (INR)</Label>
                <Input
                  id="prof-budget"
                  type="number"
                  min={1}
                  step={1}
                  value={budgetInr}
                  onChange={(e) => setBudgetInr(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prof-eta">Preferred delivery time (min)</Label>
                <Input
                  id="prof-eta"
                  type="number"
                  min={5}
                  max={180}
                  step={5}
                  placeholder="e.g. 30"
                  value={preferredDeliveryMins}
                  onChange={(e) => setPreferredDeliveryMins(e.target.value)}
                />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prof-lang">Conversation &amp; voice language</Label>
                <Select
                  id="prof-lang"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as 'en-IN' | 'hi-IN')}
                >
                  <option value="en-IN">English (India)</option>
                  <option value="hi-IN">Hindi / Hinglish</option>
                </Select>
              </div>
              <div className="flex items-end pb-1">
                <label className="flex cursor-pointer items-center gap-2.5 text-sm text-stone-800">
                  <input
                    type="checkbox"
                    checked={voiceOutput}
                    onChange={(e) => setVoiceOutput(e.target.checked)}
                    className="accent-brand-600"
                  />
                  <span>Enable Genie voice output</span>
                </label>
              </div>
            </div>
          </CardContent>
        </Card>

        <Button type="submit" disabled={saving} className="w-full sm:w-auto">
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </form>

      {/* Account: active MCP tokens + logout */}
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-stone-600" aria-hidden="true" />
            <h2 className="text-base font-semibold text-stone-900">Account &amp; MCP tokens</h2>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void onSignOut()}>
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Log out
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {activeTokens.length === 0 ? (
            <p className="text-sm text-stone-500">No active MCP tokens.</p>
          ) : (
            <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
              {activeTokens.map((tok) => (
                <li key={tok.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-stone-900">{tok.label}</p>
                    <p className="text-xs text-stone-500">Prefix: {tok.token_prefix}…</p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={revokingId === tok.id}
                    onClick={() => void handleRevoke(tok.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                    {revokingId === tok.id ? 'Revoking…' : 'Revoke'}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function ProfilePage() {
  const { user, accessToken, profile, profileError, refreshProfile, signOut } = useAuth();
  const emailVerified = isSupabaseUserEmailVerified(user);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <UserCircle className="h-7 w-7 text-brand-600" aria-hidden="true" />
          <div>
            <h1 className="text-2xl font-semibold text-stone-900">Profile &amp; preferences</h1>
            <p className="text-sm text-stone-600">
              Manage hard dietary safety rules, soft food preferences, and your account.
            </p>
          </div>
        </div>
        <Badge variant={profile?.is_complete ? 'success' : 'warning'}>
          {profile?.is_complete ? 'Preferences saved' : 'Finish setup'}
        </Badge>
      </div>
      {profileError ? <Alert variant="error">{profileError}</Alert> : null}
      <ProfileForm
        key={profile?.updated_at ?? 'empty'}
        profile={profile}
        email={user?.email ?? ''}
        emailVerified={emailVerified}
        accessToken={accessToken}
        userId={user?.id ?? ''}
        onSaved={refreshProfile}
        onSignOut={signOut}
      />
    </div>
  );
}
