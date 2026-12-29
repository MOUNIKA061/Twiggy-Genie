import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  Leaf,
  MapPin,
  MessageCircleHeart,
  Mic2,
  Search,
  ShoppingBasket,
  Sparkles,
  WalletCards,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { RestaurantCard } from '../components/catalog/RestaurantCard.js';
import { Alert, Input } from '../components/ui/Field.js';
import { CUISINES } from '@twiggy/shared';
import { useAuth } from '../context/AuthContext.js';
import { cuisineImage } from '../lib/catalogVisuals.js';
import { FoodImage } from '../components/ui/FoodImage.js';
import { fetchRestaurants } from '../lib/commerceApi.js';
import { CATALOG_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

function timeSuggestion() {
  const hour = new Date().getHours();
  if (hour < 11) return 'Start easy with a comforting breakfast.';
  if (hour < 16) return 'Lunch ideas, ready when you are.';
  return 'Dinner is calling. Let’s find something great.';
}

export function HomePage() {
  const navigate = useNavigate();
  const { user, accessToken, profile } = useAuth();
  const [prompt, setPrompt] = useState('');
  const city = profile?.city;
  const restaurantQuery = useQuery({
    queryKey: queryKeys.restaurants(
      { city: city ?? undefined, open_now: 'true', limit: '6', sort: 'rating_desc' },
      user?.id ?? null,
    ),
    queryFn: () =>
      fetchRestaurants(
        { city: city ?? undefined, open_now: 'true', limit: '6', sort: 'rating_desc' },
        accessToken,
      ),
    staleTime: CATALOG_STALE_TIME_MS,
  });
  const restaurants = useMemo(
    () => restaurantQuery.data?.restaurants ?? [],
    [restaurantQuery.data],
  );
  const greeting = profile?.display_name?.trim()
    ? `Hi ${profile.display_name.trim().split(/\s+/)[0]},`
    : 'Good food starts here.';

  const submitPrompt = () => {
    const value = prompt.trim();
    navigate(value ? `/genie/live?prompt=${encodeURIComponent(value)}` : '/genie/live');
  };

  return (
    <div className="space-y-12 pb-4 sm:space-y-16">
      <section className="relative overflow-hidden rounded-3xl bg-stone-950 px-5 py-10 text-white sm:px-10 sm:py-14 lg:px-14">
        <img
          src="https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1800&q=85"
          alt="A colourful spread of prepared food"
          className="absolute inset-0 h-full w-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-linear-to-r from-stone-950 via-stone-950/85 to-stone-950/35" />
        <div className="relative max-w-2xl">
          <p className="text-sm font-semibold text-brand-200">{greeting}</p>
          <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">
            Good food, chosen with care.
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-stone-200">
            {timeSuggestion()} Browse real nearby menus or ask Genie to narrow them by taste, budget
            and preferences.
          </p>
          <div className="mt-7 flex flex-col gap-2 rounded-2xl bg-white p-2 shadow-xl sm:flex-row">
            <div className="flex min-w-0 flex-1 items-center gap-2 px-2">
              <Search className="h-5 w-5 shrink-0 text-stone-400" aria-hidden="true" />
              <Input
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') submitPrompt();
                }}
                placeholder="Try “something spicy under ₹300”"
                aria-label="Ask Genie what to eat"
                className="border-0 px-0 py-2 text-stone-900 shadow-none focus:ring-0"
              />
            </div>
            <button
              type="button"
              onClick={submitPrompt}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 text-sm font-semibold text-white transition hover:bg-brand-700"
            >
              <Sparkles className="h-4 w-4" />
              Ask Genie
            </button>
          </div>
          <div className="mt-4 flex flex-wrap gap-3 text-sm">
            <Link
              to="/restaurants"
              className="inline-flex items-center gap-1.5 font-semibold text-white hover:text-brand-200"
            >
              Explore restaurants <ArrowRight className="h-4 w-4" />
            </Link>
            {city ? (
              <span className="inline-flex items-center gap-1.5 text-stone-300">
                <MapPin className="h-4 w-4" />
                Showing {city}
              </span>
            ) : null}
          </div>
        </div>
      </section>

      <section aria-labelledby="how-genie-helps">
        <div className="mb-5 max-w-xl">
          <p className="text-sm font-semibold text-brand-700">ORDER YOUR WAY</p>
          <h2
            id="how-genie-helps"
            className="mt-1 text-2xl font-semibold tracking-tight text-stone-900"
          >
            A better way to decide what’s for dinner
          </h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            [MessageCircleHeart, 'Talk it out', 'Tell Genie what sounds good in your own words.'],
            [WalletCards, 'Stay on budget', 'Get recommendations around the amount you choose.'],
            [
              Leaf,
              'Respect preferences',
              'Diet and saved allergen settings are applied while you browse.',
            ],
            [Mic2, 'Go hands-free', 'Use Genie Live to speak your request and review it clearly.'],
          ].map(([Icon, title, copy]) => {
            const FeatureIcon = Icon as typeof MessageCircleHeart;
            return (
              <div
                key={title as string}
                className="rounded-2xl border border-stone-200 bg-white p-5 surface-shadow"
              >
                <FeatureIcon className="h-5 w-5 text-brand-700" aria-hidden="true" />
                <h3 className="mt-4 font-semibold text-stone-900">{title as string}</h3>
                <p className="mt-1 text-sm leading-relaxed text-stone-600">{copy as string}</p>
              </div>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="cuisine-heading">
        <div className="mb-5 flex items-end justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-brand-700">EXPLORE BY CUISINE</p>
            <h2
              id="cuisine-heading"
              className="mt-1 text-2xl font-semibold tracking-tight text-stone-900"
            >
              Pick a flavour
            </h2>
          </div>
          <Link
            to="/restaurants"
            className="hidden text-sm font-semibold text-brand-700 hover:text-brand-800 sm:block"
          >
            See all restaurants
          </Link>
        </div>
        <div className="hide-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-4 sm:px-0 lg:grid-cols-8">
          {CUISINES.map((cuisine) => (
            <Link
              key={cuisine}
              to={`/restaurants?cuisine=${encodeURIComponent(cuisine)}`}
              className="group relative h-32 w-32 shrink-0 overflow-hidden rounded-2xl sm:h-36 sm:w-auto"
            >
              <FoodImage
                src={cuisineImage(cuisine)}
                alt={`Illustrative ${cuisine} food`}
                className="h-full w-full object-cover transition duration-500 group-hover:scale-110"
              />
              <span className="absolute inset-0 bg-linear-to-t from-stone-950/80 via-stone-950/5 to-transparent" />
              <span className="absolute inset-x-3 bottom-3 text-sm font-semibold text-white">
                {cuisine}
              </span>
            </Link>
          ))}
        </div>
      </section>

      <section aria-labelledby="nearby-heading">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-brand-700">
              {city ? `OPEN IN ${city.toUpperCase()}` : 'AVAILABLE RESTAURANTS'}
            </p>
            <h2
              id="nearby-heading"
              className="mt-1 text-2xl font-semibold tracking-tight text-stone-900"
            >
              Ready when you are
            </h2>
          </div>
          <Link
            to="/restaurants"
            className="text-sm font-semibold text-brand-700 hover:text-brand-800"
          >
            Explore all <ArrowRight className="ml-1 inline h-4 w-4" />
          </Link>
        </div>
        {restaurantQuery.isPending ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
            {Array.from({ length: 3 }).map((_, index) => (
              <div
                key={index}
                className="h-72 animate-pulse rounded-2xl bg-stone-200 motion-reduce:animate-none"
              />
            ))}
          </div>
        ) : restaurantQuery.isError ? (
          <Alert variant="error">
            We couldn’t load restaurants right now.{' '}
            <button
              type="button"
              className="font-semibold underline"
              onClick={() => void restaurantQuery.refetch()}
            >
              Try again
            </button>
          </Alert>
        ) : restaurants.length ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {restaurants.map((restaurant) => (
              <RestaurantCard key={restaurant.id} restaurant={restaurant} />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-stone-200 bg-white px-6 py-10 text-center">
            <ShoppingBasket className="mx-auto h-7 w-7 text-brand-600" />
            <h3 className="mt-3 font-semibold text-stone-900">
              No open restaurants to show just now
            </h3>
            <p className="mt-1 text-sm text-stone-600">
              Explore the full catalogue to see every restaurant and its hours.
            </p>
            <Link
              to="/restaurants"
              className="mt-4 inline-flex text-sm font-semibold text-brand-700 hover:underline"
            >
              Browse restaurants
            </Link>
          </div>
        )}
      </section>
    </div>
  );
}
