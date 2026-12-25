import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Flame, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CartPanel } from '../components/cart/CartPanel.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent } from '../components/ui/Card.js';
import { Alert, Input } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { ApiClientError } from '../lib/api.js';
import { addCartItemApi, fetchRestaurantMenu } from '../lib/commerceApi.js';

export function RestaurantMenuPage() {
  const { id = '' } = useParams();
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();

  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [switchConflictDishId, setSwitchConflictDishId] = useState<string | null>(null);

  const menuQuery = useQuery({
    queryKey: ['commerce', 'menu', id, q],
    queryFn: () => fetchRestaurantMenu(id, { q: q || undefined }, accessToken),
    enabled: Boolean(id),
  });

  const addMutation = useMutation({
    mutationFn: ({ dishId, replaceCart }: { dishId: string; replaceCart?: boolean }) =>
      addCartItemApi(accessToken ?? '', {
        dish_id: dishId,
        quantity: 1,
        ...(replaceCart ? { replace_cart: true } : {}),
      }),
    onSuccess: () => {
      setError(null);
      setSwitchConflictDishId(null);
      void queryClient.invalidateQueries({ queryKey: ['commerce', 'cart'] });
    },
    onError: (err, vars) => {
      if (err instanceof ApiClientError && err.code === 'CART_RESTAURANT_CONFLICT') {
        setSwitchConflictDishId(vars.dishId);
        setError(null);
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to add dish');
    },
  });

  return (
    <div className="space-y-6">
      <Link to="/restaurants" className="text-sm font-medium text-brand-700 hover:underline">
        ← Back to restaurants
      </Link>

      {menuQuery.isPending ? (
        <p className="text-sm text-stone-600">Loading menu…</p>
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
                  <Badge variant={menuQuery.data.restaurant.currently_open ? 'success' : 'danger'}>
                    {menuQuery.data.restaurant.currently_open ? 'Open now' : 'Closed'}
                  </Badge>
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

            {error ? <Alert variant="error">{error}</Alert> : null}

            {switchConflictDishId ? (
              <Alert variant="warning">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Your cart has items from another restaurant. Replace your cart to add this dish?
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() =>
                        addMutation.mutate({ dishId: switchConflictDishId, replaceCart: true })
                      }
                    >
                      Replace cart
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setSwitchConflictDishId(null)}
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
              {menuQuery.data.dishes.map((dish) => (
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
                        <span className="font-semibold text-stone-900">₹{dish.price_inr}</span>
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
                      disabled={
                        !accessToken ||
                        addMutation.isPending ||
                        !menuQuery.data.restaurant.currently_open
                      }
                      onClick={() => addMutation.mutate({ dishId: dish.id })}
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      Add
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>

          <CartPanel />
        </div>
      )}
    </div>
  );
}
