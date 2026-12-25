import {
  KNOWN_ALLERGENS,
  SUPPORTED_CITIES,
  USER_DIETS,
  type Allergen,
  type City,
  type Diet,
  type ProfileResponse,
} from '@twiggy/shared';
import { LogOut, UserCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label, Select } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { patchOwnProfile } from '../lib/api.js';

function ProfileForm({
  profile,
  accessToken,
  onSaved,
}: {
  profile: ProfileResponse | null;
  accessToken: string | null;
  onSaved: () => Promise<ProfileResponse | null>;
}) {
  const [displayName, setDisplayName] = useState(profile?.display_name ?? '');
  const [city, setCity] = useState<City | ''>(profile?.city ?? '');
  const [diet, setDiet] = useState<Diet | ''>(profile?.diet ?? '');
  const [allergens, setAllergens] = useState<Allergen[]>(profile?.allergens ?? []);
  const [budgetInr, setBudgetInr] = useState(
    profile?.default_budget_inr ? String(profile.default_budget_inr) : '',
  );
  const [address, setAddress] = useState(profile?.address ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const toggleAllergen = (item: Allergen) => {
    setSaved(false);
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  };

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

    setSaving(true);
    try {
      await patchOwnProfile(accessToken, {
        display_name: displayName.trim() || null,
        city: city || null,
        diet: diet || null,
        allergens,
        default_budget_inr: parsedBudget,
        address: address.trim() || null,
      });
      await onSaved();
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update your profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {error ? <Alert variant="error">{error}</Alert> : null}
      {saved ? <Alert variant="success">Your profile preferences were saved.</Alert> : null}

      <form className="space-y-5" onSubmit={(e) => void handleSave(e)}>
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
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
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
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-stone-800">Allergens</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {KNOWN_ALLERGENS.map((item) => {
              const checked = allergens.includes(item);
              return (
                <label
                  key={item}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
                    checked
                      ? 'border-brand-600 bg-brand-50 text-brand-700'
                      : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleAllergen(item)}
                    className="accent-brand-600"
                  />
                  <span>{item.replace('_', ' ')}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="space-y-1.5">
          <Label htmlFor="prof-address">Delivery address</Label>
          <Input
            id="prof-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={500}
          />
        </div>

        <Button type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </form>
    </div>
  );
}

export function ProfilePage() {
  const { user, accessToken, profile, profileError, refreshProfile, signOut } = useAuth();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <UserCircle className="h-6 w-6 text-brand-600" aria-hidden="true" />
            <div>
              <h1 className="text-xl font-semibold text-stone-900">Profile &amp; Safety Rules</h1>
              <p className="text-sm text-stone-600">{user?.email ?? 'Signed-in account'}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={profile?.is_complete ? 'success' : 'warning'}>
              {profile?.is_complete ? 'Complete' : 'Incomplete'}
            </Badge>
            <Button variant="secondary" size="sm" onClick={() => void signOut()}>
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Sign out
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {profileError ? <Alert variant="error">{profileError}</Alert> : null}
          <ProfileForm
            key={profile?.updated_at ?? 'empty'}
            profile={profile}
            accessToken={accessToken}
            onSaved={refreshProfile}
          />
        </CardContent>
      </Card>
    </div>
  );
}
