import { useQuery } from '@tanstack/react-query';
import { CUISINES, SUPPORTED_CITIES, USER_DIETS } from '@twiggy/shared';
import { Clock, Star, Store } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Card, CardContent } from '../components/ui/Card.js';
import { Alert, Input, Select } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { fetchRestaurants } from '../lib/commerceApi.js';
import { CATALOG_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

export function RestaurantsPage() {
  const { user, accessToken, profile } = useAuth();
  const [city, setCity] = useState(profile?.city ?? '');
  const [cuisine, setCuisine] = useState('');
  const [diet, setDiet] = useState('');
  const [q, setQ] = useState('');
  const [openNow, setOpenNow] = useState('');

  const filters = {
    city: city || undefined,
    cuisine: cuisine || undefined,
    diet: diet || undefined,
    q: q || undefined,
    open_now: openNow || undefined,
    limit: '40',
  };

  const restaurantsQuery = useQuery({
    queryKey: queryKeys.restaurants(filters, user?.id ?? null),
    queryFn: () => fetchRestaurants(filters, accessToken),
    staleTime: CATALOG_STALE_TIME_MS,
  });

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <Badge variant="brand">Phase 4 · Commerce API</Badge>
        <h1 className="text-2xl font-bold tracking-tight text-stone-900">Restaurants</h1>
        <p className="text-sm text-stone-600">
          Browse restaurants across six cities. Availability uses IST (<code>Asia/Kolkata</code>)
          and respects overnight hours.
        </p>
      </div>

      <Card>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Input
            placeholder="Search name…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search restaurants"
          />
          <Select
            value={city}
            onChange={(e) => setCity(e.target.value)}
            aria-label="Filter by city"
          >
            <option value="">All cities</option>
            {SUPPORTED_CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Select
            value={cuisine}
            onChange={(e) => setCuisine(e.target.value)}
            aria-label="Filter by cuisine"
          >
            <option value="">All cuisines</option>
            {CUISINES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Select
            value={diet}
            onChange={(e) => setDiet(e.target.value)}
            aria-label="Filter by diet"
          >
            <option value="">Any diet</option>
            {USER_DIETS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </Select>
          <Select
            value={openNow}
            onChange={(e) => setOpenNow(e.target.value)}
            aria-label="Filter by availability"
          >
            <option value="">Open &amp; closed</option>
            <option value="true">Open now (IST)</option>
          </Select>
        </CardContent>
      </Card>

      {restaurantsQuery.isPending ? (
        <div
          className="grid gap-4 md:grid-cols-2 lg:grid-cols-3"
          aria-busy="true"
          aria-label="Loading restaurants"
        >
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl bg-stone-100 motion-reduce:animate-none"
            />
          ))}
        </div>
      ) : restaurantsQuery.isError ? (
        <Alert variant="error">
          {restaurantsQuery.error instanceof Error
            ? restaurantsQuery.error.message
            : 'Failed to load restaurants.'}
        </Alert>
      ) : restaurantsQuery.data.restaurants.length === 0 ? (
        <Alert variant="info">No restaurants matched your filters.</Alert>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {restaurantsQuery.data.restaurants.map((r) => (
            <Link key={r.id} to={`/restaurants/${r.id}`} className="group block">
              <Card className="h-full transition-colors group-hover:border-brand-500">
                <CardContent className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Store className="h-4 w-4 text-brand-600" aria-hidden="true" />
                      <h2 className="font-semibold text-stone-900">{r.name}</h2>
                    </div>
                    <Badge variant={r.currently_open ? 'success' : 'danger'}>
                      {r.currently_open ? 'Open' : 'Closed'}
                    </Badge>
                  </div>
                  <p className="text-xs text-stone-500">
                    {r.city} · {r.cuisine} · {'₹'.repeat(r.price_band)}
                  </p>
                  <div className="flex items-center gap-3 text-xs text-stone-700">
                    <span className="inline-flex items-center gap-1">
                      <Star className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                      {r.rating.toFixed(1)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />
                      {r.estimated_eta_minutes ? `~${r.estimated_eta_minutes}m` : 'N/A'}
                    </span>
                    <span>{r.open_hours}</span>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
