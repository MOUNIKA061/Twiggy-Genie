import {
  KNOWN_ALLERGENS,
  SUPPORTED_CITIES,
  USER_DIETS,
  type Allergen,
  type City,
  type Diet,
} from '@twiggy/shared';
import { Heart, MapPin, ShieldCheck, Sparkles, WalletCards } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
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
  const [budget, setBudget] = useState(
    profile?.default_budget_inr ? String(profile.default_budget_inr) : '',
  );
  const [address, setAddress] = useState(profile?.address ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (item: Allergen) =>
    setAllergens((values) =>
      values.includes(item) ? values.filter((value) => value !== item) : [...values, item],
    );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!accessToken) return setError('Please sign in to save your preferences.');
    if (!city || !diet) return setError('Select a city and dietary preference to continue.');
    const parsed = budget.trim() ? Number(budget) : null;
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1))
      return setError('Default budget must be a positive whole amount in INR.');
    setSaving(true);
    try {
      await patchOwnProfile(accessToken, {
        display_name: displayName.trim() || null,
        city,
        diet,
        allergens,
        default_budget_inr: parsed,
        address: address.trim() || null,
      });
      await refreshProfile();
      navigate('/genie', { replace: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'We couldn’t save these preferences.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card className="mx-auto max-w-3xl overflow-hidden">
      <CardHeader>
        <div className="h-1.5 overflow-hidden rounded-full bg-stone-100">
          <div className="h-full w-2/3 rounded-full bg-brand-600" />
        </div>
        <p className="mt-5 text-sm font-semibold text-brand-700">LET’S GET TO KNOW YOUR TASTE</p>
        <div className="mt-2 flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-brand-600" />
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">
            Make Twiggy Genie yours
          </h1>
        </div>
        <p className="mt-1 text-sm text-stone-600">
          Preferences help us show relevant dishes and flag listed allergens as you order.
        </p>
      </CardHeader>
      <CardContent>
        {error ? <Alert variant="error">{error}</Alert> : null}
        <form className="mt-5 space-y-4" onSubmit={(event) => void submit(event)}>
          <section className="space-y-4 rounded-2xl bg-stone-50 p-4 sm:p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
              <MapPin className="h-4 w-4 text-brand-700" />
              Basics
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="onb-name">Your name (optional)</Label>
                <Input
                  id="onb-name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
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
                  onChange={(event) => setCity(event.target.value as City | '')}
                >
                  <option value="">Select a city</option>
                  {SUPPORTED_CITIES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          </section>
          <section className="space-y-4 rounded-2xl border border-brand-100 bg-brand-50/50 p-4 sm:p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
              <Heart className="h-4 w-4 text-brand-700" />
              Food preferences
            </h2>
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-stone-700">
                Dietary preference *
              </legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {USER_DIETS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setDiet(item)}
                    className={`rounded-xl border px-3 py-3 text-sm font-semibold transition ${diet === item ? 'border-brand-600 bg-white text-brand-800 shadow-sm' : 'border-stone-200 bg-white/80 text-stone-600 hover:border-brand-200'}`}
                  >
                    {item === 'nonveg' ? 'Non-veg' : item.slice(0, 1).toUpperCase() + item.slice(1)}
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="max-w-xs space-y-1.5">
              <Label htmlFor="onb-budget">
                <span className="inline-flex items-center gap-1">
                  <WalletCards className="h-3.5 w-3.5" />
                  Default budget (optional)
                </span>
              </Label>
              <Input
                id="onb-budget"
                type="number"
                min={1}
                step={1}
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
                placeholder="e.g. 500"
              />
            </div>
          </section>
          <section className="space-y-3 rounded-2xl bg-stone-50 p-4 sm:p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
              <ShieldCheck className="h-4 w-4 text-brand-700" />
              Allergy information
            </h2>
            <p className="text-xs text-stone-600">
              We flag only allergens listed on a menu. Confirm directly with the restaurant for
              severe allergies.
            </p>
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-stone-800">
                Allergens to avoid
              </legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {KNOWN_ALLERGENS.map((item) => (
                  <label
                    key={item}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition ${allergens.includes(item) ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-stone-200 bg-white text-stone-700'}`}
                  >
                    <input
                      type="checkbox"
                      checked={allergens.includes(item)}
                      onChange={() => toggle(item)}
                      className="accent-brand-600"
                    />
                    <span>{item.replace('_', ' ')}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </section>
          <section className="space-y-1.5 rounded-2xl bg-stone-50 p-4 sm:p-5">
            <Label htmlFor="onb-address">Delivery address (optional)</Label>
            <Input
              id="onb-address"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="Street, area, landmark"
              maxLength={500}
            />
          </section>
          <Button type="submit" className="w-full sm:w-auto" disabled={saving}>
            {saving ? 'Saving preferences…' : 'Save and continue'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
