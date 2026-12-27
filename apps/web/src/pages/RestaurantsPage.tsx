import { useQuery } from '@tanstack/react-query';
import { CUISINES, SUPPORTED_CITIES, USER_DIETS } from '@twiggy/shared';
import { ArrowDownUp, Search, SlidersHorizontal, X } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RestaurantCard } from '../components/catalog/RestaurantCard.js';
import { Alert, Input, Select } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { fetchRestaurants } from '../lib/commerceApi.js';
import { CATALOG_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

export function RestaurantsPage() {
  const { user, accessToken, profile } = useAuth();
  const [searchParams] = useSearchParams();
  const [city, setCity] = useState(profile?.city ?? '');
  const [cuisine, setCuisine] = useState(searchParams.get('cuisine') ?? '');
  const [diet, setDiet] = useState('');
  const [query, setQuery] = useState('');
  const [openNow, setOpenNow] = useState(true);
  const [priceBand, setPriceBand] = useState('');
  const [sort, setSort] = useState<'rating_desc' | 'eta_asc' | 'name_asc'>('rating_desc');
  const filters = {
    city: city || undefined,
    cuisine: cuisine || undefined,
    diet: diet || undefined,
    q: query || undefined,
    open_now: openNow ? 'true' : undefined,
    include_closed: openNow ? undefined : 'true',
    price_band: priceBand || undefined,
    sort,
    limit: '48',
  };
  const restaurantsQuery = useQuery({
    queryKey: queryKeys.restaurants(filters, user?.id ?? null),
    queryFn: () => fetchRestaurants(filters, accessToken),
    staleTime: CATALOG_STALE_TIME_MS,
  });
  const clearFilters = () => {
    setCity(profile?.city ?? '');
    setCuisine('');
    setDiet('');
    setQuery('');
    setOpenNow(true);
    setPriceBand('');
    setSort('rating_desc');
  };
  const hasFilters = Boolean(
    cuisine || diet || query || priceBand || !openNow || city !== (profile?.city ?? ''),
  );

  return (
    <div className="space-y-7">
      <div className="max-w-2xl">
        <p className="text-sm font-semibold text-brand-700">FIND YOUR NEXT FAVOURITE</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight text-stone-900">Restaurants</h1>
        <p className="mt-2 text-sm leading-relaxed text-stone-600">
          Browse real menus and see live opening status before you order.
        </p>
      </div>
      <section
        className="rounded-2xl border border-stone-200 bg-white p-4 surface-shadow sm:p-5"
        aria-label="Restaurant filters"
      >
        <div className="flex flex-col gap-3 lg:flex-row">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-stone-300 px-3 focus-within:border-brand-600 focus-within:ring-1 focus-within:ring-brand-600">
            <Search className="h-4 w-4 shrink-0 text-stone-400" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search restaurants"
              placeholder="Search restaurants or cuisines"
              className="border-0 px-0 shadow-none focus:ring-0"
            />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Select
              value={city}
              onChange={(event) => setCity(event.target.value)}
              aria-label="City"
            >
              <option value="">All cities</option>
              {SUPPORTED_CITIES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </Select>
            <Select
              value={sort}
              onChange={(event) => setSort(event.target.value as typeof sort)}
              aria-label="Sort restaurants"
            >
              <option value="rating_desc">Top rated</option>
              <option value="eta_asc">Fastest delivery</option>
              <option value="name_asc">Name A–Z</option>
            </Select>
          </div>
        </div>
        <div className="hide-scrollbar mt-4 flex gap-2 overflow-x-auto pb-1">
          <span className="inline-flex items-center gap-1 px-1 text-xs font-semibold text-stone-500">
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Filters
          </span>
          <button
            type="button"
            onClick={() => setOpenNow((value) => !value)}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${openNow ? 'border-brand-300 bg-brand-50 text-brand-800' : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'}`}
          >
            Open now
          </button>
          {CUISINES.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setCuisine(cuisine === item ? '' : item)}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${cuisine === item ? 'border-brand-300 bg-brand-50 text-brand-800' : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'}`}
            >
              {item}
            </button>
          ))}
          <Select
            value={diet}
            onChange={(event) => setDiet(event.target.value)}
            aria-label="Dietary filter"
            className="h-8 w-32 shrink-0 rounded-full py-1 text-xs"
          >
            <option value="">Any diet</option>
            {USER_DIETS.map((item) => (
              <option key={item} value={item}>
                {item === 'nonveg' ? 'Non-veg' : item}
              </option>
            ))}
          </Select>
          <Select
            value={priceBand}
            onChange={(event) => setPriceBand(event.target.value)}
            aria-label="Price filter"
            className="h-8 w-28 shrink-0 rounded-full py-1 text-xs"
          >
            <option value="">Any price</option>
            {[1, 2, 3, 4].map((item) => (
              <option key={item} value={item}>
                {'₹'.repeat(item)}
              </option>
            ))}
          </Select>
          {hasFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-50"
            >
              <X className="h-3.5 w-3.5" />
              Clear
            </button>
          ) : null}
        </div>
      </section>
      <div className="flex items-center justify-between">
        <p className="text-sm text-stone-600">
          {restaurantsQuery.isSuccess
            ? `${restaurantsQuery.data.pagination.total} restaurant${restaurantsQuery.data.pagination.total === 1 ? '' : 's'} found`
            : 'Finding restaurants…'}
        </p>
        <span className="hidden items-center gap-1 text-xs text-stone-500 sm:inline-flex">
          <ArrowDownUp className="h-3.5 w-3.5" />
          {sort === 'rating_desc'
            ? 'Top rated first'
            : sort === 'eta_asc'
              ? 'Fastest first'
              : 'Alphabetical'}
        </span>
      </div>
      {restaurantsQuery.isPending ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          {Array.from({ length: 9 }).map((_, index) => (
            <div
              key={index}
              className="h-72 animate-pulse rounded-2xl bg-stone-200 motion-reduce:animate-none"
            />
          ))}
        </div>
      ) : restaurantsQuery.isError ? (
        <Alert variant="error">
          {restaurantsQuery.error instanceof Error
            ? restaurantsQuery.error.message
            : 'Unable to load restaurants.'}{' '}
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => void restaurantsQuery.refetch()}
          >
            Try again
          </button>
        </Alert>
      ) : restaurantsQuery.data.restaurants.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
          <h2 className="font-semibold text-stone-900">Nothing matched those filters</h2>
          <p className="mt-1 text-sm text-stone-600">
            Try another cuisine, city or availability setting.
          </p>
          <button
            type="button"
            onClick={clearFilters}
            className="mt-4 text-sm font-semibold text-brand-700 hover:underline"
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {restaurantsQuery.data.restaurants.map((restaurant) => (
            <RestaurantCard key={restaurant.id} restaurant={restaurant} />
          ))}
        </div>
      )}
    </div>
  );
}
