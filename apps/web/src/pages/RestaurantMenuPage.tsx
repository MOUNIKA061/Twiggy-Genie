import { useQuery } from '@tanstack/react-query';
import type { DishDto } from '@twiggy/shared';
import { ArrowLeft, Clock3, Loader2, MapPin, Search, Star } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { MenuDishCard } from '../components/catalog/MenuDishCard.js';
import { CartPanel } from '../components/cart/CartPanel.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Alert, Input } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { restaurantCoverImage } from '../lib/catalogVisuals.js';
import { FoodImage } from '../components/ui/FoodImage.js';
import { fetchRestaurantMenu } from '../lib/commerceApi.js';
import { CATALOG_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';
import { useCart } from '../hooks/useCart.js';

export function RestaurantMenuPage() {
  const { id = '' } = useParams();
  const { user, accessToken } = useAuth();
  const cart = useCart();
  const [query, setQuery] = useState('');
  const [switchConflictDish, setSwitchConflictDish] = useState<DishDto | null>(null);
  const menuQuery = useQuery({
    queryKey: queryKeys.menu(id, query, user?.id ?? null),
    queryFn: () => fetchRestaurantMenu(id, { q: query || undefined }, accessToken),
    enabled: Boolean(id),
    staleTime: CATALOG_STALE_TIME_MS,
  });
  const quantities = new Map((cart.cart?.items ?? []).map((item) => [item.dish_id, item.quantity]));
  const addDish = (dish: DishDto, replaceCart = false) => {
    if (!menuQuery.data) return;
    void cart.addDish(dish, menuQuery.data.restaurant, 1, {
      replaceCart,
      onRestaurantConflict: () => setSwitchConflictDish(dish),
    });
  };

  if (menuQuery.isPending)
    return (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" aria-busy="true">
        <div className="space-y-4">
          <div className="h-64 animate-pulse rounded-3xl bg-stone-200" />
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="h-36 animate-pulse rounded-2xl bg-stone-100" />
          ))}
        </div>
        <div className="hidden h-96 animate-pulse rounded-2xl bg-stone-100 lg:block" />
      </div>
    );
  if (menuQuery.isError || !menuQuery.data)
    return (
      <Alert variant="error">
        {menuQuery.error instanceof Error ? menuQuery.error.message : 'We couldn’t load this menu.'}
      </Alert>
    );
  const { restaurant, dishes } = menuQuery.data;

  return (
    <div className="space-y-5">
      <Link
        to="/restaurants"
        className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:text-brand-800"
      >
        <ArrowLeft className="h-4 w-4" />
        All restaurants
      </Link>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-5">
          <section className="relative overflow-hidden rounded-3xl bg-stone-950 text-white">
            <FoodImage
              src={restaurantCoverImage(restaurant)}
              alt={`Illustrative ${restaurant.cuisine} food for ${restaurant.name}`}
              loading="eager"
              className="absolute inset-0 h-full w-full object-cover opacity-55"
            />
            <div className="absolute inset-0 bg-linear-to-r from-stone-950 via-stone-950/70 to-transparent" />
            <div className="relative px-6 py-8 sm:px-8 sm:py-10">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-brand-200">
                    {restaurant.cuisine} · {'₹'.repeat(restaurant.price_band)}
                  </p>
                  <h1 className="mt-1 text-3xl font-semibold tracking-tight">{restaurant.name}</h1>
                </div>
                <Badge
                  variant={restaurant.currently_open ? 'success' : 'danger'}
                  className="bg-white/95 shadow-sm"
                >
                  {restaurant.currently_open ? 'Open now' : 'Closed'}
                </Badge>
              </div>
              <div className="mt-5 flex flex-wrap gap-x-4 gap-y-2 text-sm text-stone-100">
                <span className="inline-flex items-center gap-1.5">
                  <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
                  {restaurant.rating.toFixed(1)}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Clock3 className="h-4 w-4" />
                  {restaurant.estimated_eta_minutes
                    ? `~${restaurant.estimated_eta_minutes} min delivery`
                    : 'Delivery estimate unavailable'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-4 w-4" />
                  {restaurant.city}
                </span>
              </div>
              <p className="mt-3 text-sm text-stone-200">
                {restaurant.currently_open
                  ? 'Representative cuisine image. Menu availability is verified when you add an item.'
                  : restaurant.availability_reason}
              </p>
            </div>
          </section>
          {cart.actionError ? <Alert variant="error">{cart.actionError}</Alert> : null}
          {switchConflictDish ? (
            <Alert variant="warning">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  This cart is configured for one restaurant. Replace its items with{' '}
                  <strong>{switchConflictDish.name}</strong>?
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      const dish = switchConflictDish;
                      setSwitchConflictDish(null);
                      addDish(dish, true);
                    }}
                  >
                    Replace cart
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setSwitchConflictDish(null)}>
                    Keep cart
                  </Button>
                </div>
              </div>
            </Alert>
          ) : null}
          <div className="flex items-center gap-2 rounded-xl border border-stone-300 bg-white px-3 focus-within:border-brand-600 focus-within:ring-1 focus-within:ring-brand-600">
            <Search className="h-4 w-4 text-stone-400" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search this menu"
              aria-label="Search this menu"
              className="border-0 px-0 shadow-none focus:ring-0"
            />
            {menuQuery.isFetching ? (
              <Loader2 className="h-4 w-4 animate-spin text-brand-600" />
            ) : null}
          </div>
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-stone-900">Menu</h2>
            <span className="text-sm text-stone-500">
              {dishes.length} dish{dishes.length === 1 ? '' : 'es'}
            </span>
          </div>
          {dishes.length ? (
            <div className="space-y-3">
              {dishes.map((dish) => (
                <MenuDishCard
                  key={dish.id}
                  dish={dish}
                  restaurant={restaurant}
                  quantity={quantities.get(dish.id) ?? 0}
                  pending={cart.pendingDishIds.has(dish.id)}
                  disabled={!accessToken || !restaurant.currently_open || !dish.is_available}
                  onAdd={() => addDish(dish)}
                  onDecrease={() => {
                    const qty = quantities.get(dish.id) ?? 0;
                    if (qty <= 1) void cart.removeDish(dish.id);
                    else void cart.updateQuantity(dish.id, qty - 1);
                  }}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-12 text-center">
              <h2 className="font-semibold text-stone-900">No dishes found</h2>
              <p className="mt-1 text-sm text-stone-600">Try another search term.</p>
            </div>
          )}
        </div>
        <aside className="hidden lg:block">
          <CartPanel cartState={cart} />
        </aside>
      </div>
    </div>
  );
}
