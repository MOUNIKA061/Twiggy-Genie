import {
  KNOWN_ALLERGENS,
  SUPPORTED_CITIES,
  USER_DIETS,
  type Allergen,
  type City,
  type Diet,
} from '@twiggy/shared';
import { Sparkles } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label, Select } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { patchOwnProfile } from '../lib/api.js';

export function OnboardingPage() {
  const { accessToken, profile, refreshProfile } = useAuth();
  const navigate = useNavigate();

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

  const toggleAllergen = (item: Allergen) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!accessToken) {
      setError('You must be signed in to save your profile.');
      return;
    }

    if (!city || !diet) {
      setError('Please select both your delivery city and dietary preference.');
      return;
    }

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
        city,
        diet,
        allergens,
        default_budget_inr: parsedBudget,
        address: address.trim() || null,
      });
      await refreshProfile();
      navigate('/genie', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save your preferences.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader>
        <Badge variant="brand">Onboarding · Required for ordering safety</Badge>
        <div className="mt-2 flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-brand-600" aria-hidden="true" />
          <h1 className="text-xl font-semibold text-stone-900">Set your food safety profile</h1>
        </div>
        <p className="mt-1 text-sm text-stone-600">
          Your city, dietary rules, and allergen blocklist will be enforced deterministically on the
          backend whenever ordering begins.
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        {error ? <Alert variant="error">{error}</Alert> : null}

        <form className="space-y-5" onSubmit={(e) => void handleSubmit(e)}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="onb-name">Display name (optional)</Label>
              <Input
                id="onb-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Mounika"
                maxLength={100}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="onb-city">Delivery city *</Label>
              <Select
                id="onb-city"
                required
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
              <Label htmlFor="onb-diet">Dietary preference *</Label>
              <Select
                id="onb-diet"
                required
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
              <Label htmlFor="onb-budget">Default budget (INR, optional)</Label>
              <Input
                id="onb-budget"
                type="number"
                min={1}
                step={1}
                value={budgetInr}
                onChange={(e) => setBudgetInr(e.target.value)}
                placeholder="e.g. 500"
              />
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-stone-800">Allergens to avoid</legend>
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
            <Label htmlFor="onb-address">Delivery address (optional)</Label>
            <Input
              id="onb-address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Street, area, landmark"
              maxLength={500}
            />
          </div>

          <Button type="submit" className="w-full sm:w-auto" disabled={saving}>
            {saving ? 'Saving profile…' : 'Save & continue'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
