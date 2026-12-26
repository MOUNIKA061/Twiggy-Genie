import { useQuery } from '@tanstack/react-query';
import type { DishDto } from '@twiggy/shared';
import { Flame, Loader2, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CartPanel } from '../components/cart/CartPanel.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent } from '../components/ui/Card.js';
import { Alert, Input } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { useCart } from '../hooks/useCart.js';
import { fetchRestaurantMenu } from '../lib/commerceApi.js';
import { CATALOG_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

export function RestaurantMenuPage() {
  const { id = '' } = useParams();
  const { user, accessToken } = useAuth();
  const cartState = useCart();

  const [q, setQ] = useState('');
  const [switchConflictDish, setSwitchConflictDish] = useState<DishDto | null>(null);

  const menuQuery = useQuery({
    queryKey: queryKeys.menu(id, q, user?.id ?? null),
    queryFn: () => fetchRestaurantMenu(id, { q: q || undefined }, accessToken),
    enabled: Boolean(id),
    staleTime: CATALOG_STALE_TIME_MS,
  });

  const cartQtyByDishId = new Map(
    (cartState.cart?.items ?? []).map((item) => [item.dish_id, item.quantity]),
  );

  return (
    <div className="space-y-6">
      <Link to="/restaurants" className="text-sm font-medium text-brand-700 hover:underline">
        ← Back to restaurants
      </Link>

      {menuQuery.isPending ? (
        <div
          className="grid gap-6 lg:grid-cols-[1fr_340px]"
          aria-busy="true"
          aria-label="Loading menu"
        >
          <div className="space-y-3">
            <div className="h-24 animate-pulse rounded-xl bg-stone-200 motion-reduce:animate-none" />
            <div className="h-20 animate-pulse rounded-xl bg-stone-100 motion-reduce:animate-none" />
            <div className="h-20 animate-pulse rounded-xl bg-stone-100 motion-reduce:animate-none" />
            <div className="h-20 animate-pulse rounded-xl bg-stone-100 motion-reduce:animate-none" />
          </div>
          <div className="h-64 animate-pulse rounded-xl bg-stone-100 motion-reduce:animate-none" />
        </div>
      ) : menuQuery.isError ? (
        <Alert variant="error">
          {menuQuery.error instanceof Error ? menuQuery.error.message : 'Menu failed to load.'}
        </Alert>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
          <div className="space-y-4">
            <Card>
              <CardContent className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h1 className="text-2xl font-bold text-stone-900">
                    {menuQuery.data.restaurant.name}
                  </h1>
                  <div className="flex items-center gap-2">
                    {menuQuery.isFetching ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin text-stone-400 motion-reduce:animate-none"
                        aria-label="Refreshing menu"
                      />
                    ) : null}
                    <Badge
                      variant={menuQuery.data.restaurant.currently_open ? 'success' : 'danger'}
                    >
                      {menuQuery.data.restaurant.currently_open ? 'Open now' : 'Closed'}
                    </Badge>
                  </div>
                </div>
                <p className="text-sm text-stone-600">
                  {menuQuery.data.restaurant.city} · {menuQuery.data.restaurant.cuisine} ·{' '}
                  {menuQuery.data.restaurant.open_hours}
                </p>
                <p className="text-xs text-stone-500">
                  {menuQuery.data.restaurant.availability_reason}
                </p>
              </CardContent>
            </Card>

            {cartState.actionError ? <Alert variant="error">{cartState.actionError}</Alert> : null}

            {switchConflictDish ? (
              <Alert variant="warning">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Your cart has items from another restaurant. Replace your cart to add{' '}
                    <strong>{switchConflictDish.name}</strong>?
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() => {
                        const dish = switchConflictDish;
                        setSwitchConflictDish(null);
                        void cartState.addDish(dish, menuQuery.data.restaurant, 1, {
                          replaceCart: true,
                        });
                      }}
                    >
                      Replace cart
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setSwitchConflictDish(null)}
                    >
                      Keep existing
                    </Button>
                  </div>
                </div>
              </Alert>
            ) : null}

            <Input
              placeholder="Filter dishes by name…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Filter menu dishes"
            />

            <div className="space-y-3">
              {menuQuery.data.dishes.map((dish) => {
                const isDishPending = cartState.pendingDishIds.has(dish.id);
                const qtyInCart = cartQtyByDishId.get(dish.id) ?? 0;

                return (
                  <Card key={dish.id}>
                    <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="font-medium text-stone-900">{dish.name}</h2>
                          <code className="text-[11px] text-stone-400">{dish.id}</code>
                          <Badge
                            variant={
                              dish.veg_type === 'veg'
                                ? 'success'
                                : dish.veg_type === 'egg'
                                  ? 'warning'
                                  : 'danger'
                            }
                          >
                            {dish.veg_type}
                          </Badge>
                          {dish.jain_friendly ? <Badge variant="brand">jain</Badge> : null}
                        </div>
                        <p className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
                          <span className="font-semibold tabular-nums text-stone-900">
                            ₹{dish.price_inr}
                          </span>
                          <span className="inline-flex items-center gap-0.5">
                            <Flame className="h-3 w-3 text-brand-600" aria-hidden="true" />
                            Spice {dish.spice_level}/5
                          </span>
                          <span>Prep {dish.prep_minutes}m</span>
                          {dish.allergens.length > 0 ? (
                            <span className="text-rose-700">
                              Allergens: {dish.allergens.join(', ')}
                            </span>
                          ) : (
                            <span>No listed allergens</span>
                          )}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        className="min-w-[84px] tabular-nums"
                        disabled={!accessToken || !menuQuery.data.restaurant.currently_open}
                        onClick={() => {
                          void cartState.addDish(dish, menuQuery.data.restaurant, 1, {
                            onRestaurantConflict: () => setSwitchConflictDish(dish),
                          });
                        }}
                      >
                        {isDishPending ? (
                          <Loader2
                            className="h-4 w-4 animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                        ) : (
                          <Plus className="h-4 w-4" aria-hidden="true" />
                        )}
                        {qtyInCart > 0 ? `Add (${qtyInCart})` : 'Add'}
                      </Button>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </div>

          <CartPanel cartState={cartState} />
        </div>
      )}
    </div>
  );
}
