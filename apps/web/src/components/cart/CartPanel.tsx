import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CartItemDto, CartRestaurantGroupDto, OrderPreviewDto } from '@twiggy/shared';
import { Clock, Loader2, Minus, Plus, ShoppingBag, Store, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.js';
import { useCart } from '../../hooks/useCart.js';
import { dishImage } from '../../lib/catalogVisuals.js';
import { approveHighValueApi, placeOrderApi, previewOrderApi } from '../../lib/commerceApi.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { Badge } from '../ui/Badge.js';
import { Button } from '../ui/Button.js';
import { Card, CardContent, CardHeader } from '../ui/Card.js';
import { Alert, Input, Label } from '../ui/Field.js';
import { FoodImage } from '../ui/FoodImage.js';

export type CartHookState = ReturnType<typeof useCart>;

interface CartPanelProps {
  cartState?: CartHookState;
  /** Optional callback fired after an order is placed (e.g. closing the global cart drawer). */
  onOrderPlaced?: () => void;
  /** Render flat without outer Card chrome when embedded inside a slide-over drawer. */
  embedded?: boolean;
}

function resolveDisplayGroups(cart: NonNullable<CartHookState['cart']>): Array<{
  id: string;
  name: string;
  etaMinutes: number | null;
  subtotalInr: number;
  items: CartItemDto[];
}> {
  if (cart.restaurant_groups && cart.restaurant_groups.length > 0) {
    return cart.restaurant_groups.map((grp: CartRestaurantGroupDto) => ({
      id: grp.restaurant.id,
      name: grp.restaurant.name,
      etaMinutes: grp.estimated_delivery_minutes,
      subtotalInr: grp.subtotal_inr,
      items: grp.items,
    }));
  }

  return [
    {
      id: cart.restaurant?.id ?? 'default',
      name: cart.restaurant?.name ?? 'Your restaurant',
      etaMinutes: cart.estimated_delivery_minutes,
      subtotalInr: cart.subtotal_inr,
      items: cart.items,
    },
  ];
}

export function CartPanel({ cartState, onOrderPlaced, embedded = false }: CartPanelProps) {
  const internalCart = useCart();
  const activeCart = cartState ?? internalCart;
  const { user, accessToken } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [maxBudget, setMaxBudget] = useState('');
  const [preview, setPreview] = useState<OrderPreviewDto | null>(null);
  const [previewCartEpoch, setPreviewCartEpoch] = useState<number | null>(null);
  const [highValueApproved, setHighValueApproved] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  const userId = user?.id ?? '';

  // Invalidate any stale checkout preview the instant a cart mutation starts.
  const activePreview = preview && previewCartEpoch === activeCart.mutationEpoch ? preview : null;

  const previewMutation = useMutation({
    mutationFn: () => {
      const trimmed = maxBudget.trim();
      const input = trimmed ? { max_budget_inr: Number(trimmed) } : {};
      return previewOrderApi(accessToken ?? '', input);
    },
    onSuccess: (data) => {
      setCheckoutError(null);
      setPreview(data);
      setPreviewCartEpoch(activeCart.mutationEpoch);
      setHighValueApproved(data.high_value_approved);
    },
    onError: (err) => setCheckoutError(err instanceof Error ? err.message : 'Preview failed'),
  });

  const approveHighValueMutation = useMutation({
    mutationFn: () => {
      if (!activePreview || !activePreview.high_value_challenge) {
        throw new Error('No high-value challenge available');
      }
      return approveHighValueApi(
        accessToken ?? '',
        activePreview.confirmation_id,
        activePreview.high_value_challenge,
      );
    },
    onSuccess: () => {
      setCheckoutError(null);
      setHighValueApproved(true);
    },
    onError: (err) => setCheckoutError(err instanceof Error ? err.message : 'Approval failed'),
  });

  const placeMutation = useMutation({
    mutationFn: () => {
      if (!activePreview) throw new Error('Preview the order first');
      return placeOrderApi(accessToken ?? '', activePreview.confirmation_id);
    },
    onSuccess: (order) => {
      setPreview(null);
      setPreviewCartEpoch(null);
      setHighValueApproved(false);
      if (userId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.cart(userId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.orders(userId) });
      }
      onOrderPlaced?.();
      navigate(
        activePreview?.is_multi_restaurant ? '/orders?success=1' : `/orders/${order.id}?success=1`,
      );
    },
    onError: (err) =>
      setCheckoutError(err instanceof Error ? err.message : 'Order placement failed'),
  });

  if (!accessToken) {
    const signInCopy = (
      <p className="text-sm text-stone-600">
        Sign in to add dishes, preview orders, and track deliveries.
      </p>
    );
    return embedded ? (
      <div className="p-4">{signInCopy}</div>
    ) : (
      <Card>
        <CardContent>{signInCopy}</CardContent>
      </Card>
    );
  }

  const cart = activeCart.cart;
  const visibleError = checkoutError ?? activeCart.actionError;
  const groups = cart && cart.items.length > 0 ? resolveDisplayGroups(cart) : [];
  const isMulti = groups.length > 1;

  const body = (
    <div className="space-y-4">
      {visibleError ? <Alert variant="error">{visibleError}</Alert> : null}

      {activeCart.isLoading ? (
        <div className="space-y-2.5" aria-busy="true" aria-label="Loading cart">
          <div className="h-4 w-2/3 animate-pulse rounded bg-stone-200 motion-reduce:animate-none" />
          <div className="h-16 w-full animate-pulse rounded-lg bg-stone-100 motion-reduce:animate-none" />
          <div className="h-16 w-full animate-pulse rounded-lg bg-stone-100 motion-reduce:animate-none" />
        </div>
      ) : !cart || cart.items.length === 0 ? (
        <div className="py-6 text-center">
          <ShoppingBag className="mx-auto mb-2 h-8 w-8 text-stone-300" aria-hidden="true" />
          <p className="text-sm font-medium text-stone-700">Your cart is empty</p>
          <p className="mt-1 text-xs text-stone-500">
            Browse restaurants or ask Genie to build your meal.
          </p>
        </div>
      ) : (
        <>
          {isMulti ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <p className="font-semibold">Ordering from {groups.length} restaurants</p>
              <p className="mt-0.5">
                Checkout creates separate restaurant orders that you can track and cancel
                independently.
              </p>
            </div>
          ) : null}

          <div className="space-y-3">
            {groups.map((group) => (
              <section
                key={group.id}
                className="rounded-lg border border-stone-200 bg-white"
                aria-label={`Items from ${group.name}`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-stone-100 bg-stone-50/80 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Store className="h-3.5 w-3.5 shrink-0 text-brand-600" aria-hidden="true" />
                    <h3 className="truncate text-xs font-semibold text-stone-900">{group.name}</h3>
                  </div>
                  {group.etaMinutes ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-stone-500">
                      <Clock className="h-3 w-3" aria-hidden="true" />~{group.etaMinutes}m
                    </span>
                  ) : null}
                </div>

                <ul className="divide-y divide-stone-100 px-3">
                  {group.items.map((item) => {
                    const isItemPending = activeCart.pendingDishIds.has(item.dish_id);
                    return (
                      <li
                        key={item.dish_id}
                        className={`flex items-center justify-between gap-2 py-2.5 text-sm transition-opacity motion-reduce:transition-none ${
                          isItemPending ? 'opacity-75' : 'opacity-100'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <FoodImage
                            src={dishImage({ name: item.name, veg_type: item.veg_type })}
                            alt={`Illustrative image of ${item.name}`}
                            className="h-10 w-10 shrink-0 rounded-lg bg-stone-100 object-cover"
                          />
                          <div className="min-w-0">
                            <p className="flex items-center gap-1.5 font-medium text-stone-900">
                              <span className="truncate">{item.name}</span>
                              {isItemPending ? (
                                <Loader2
                                  className="h-3 w-3 shrink-0 animate-spin text-brand-600 motion-reduce:animate-none"
                                  aria-label="Updating item"
                                />
                              ) : null}
                            </p>
                            <p className="text-xs tabular-nums text-stone-500">
                              ₹{item.unit_price_inr} each · ₹{item.line_total_inr}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Decrease quantity of ${item.name}`}
                            className="rounded border border-stone-200 p-1 hover:bg-stone-100"
                            onClick={() => {
                              setCheckoutError(null);
                              if (item.quantity > 1) {
                                void activeCart.updateQuantity(item.dish_id, item.quantity - 1);
                              } else {
                                void activeCart.removeDish(item.dish_id);
                              }
                            }}
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="w-6 text-center text-xs font-medium tabular-nums">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            aria-label={`Increase quantity of ${item.name}`}
                            className="rounded border border-stone-200 p-1 hover:bg-stone-100"
                            onClick={() => {
                              setCheckoutError(null);
                              void activeCart.updateQuantity(item.dish_id, item.quantity + 1);
                            }}
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${item.name}`}
                            className="ml-1 rounded p-1 text-rose-600 hover:bg-rose-50"
                            onClick={() => {
                              setCheckoutError(null);
                              void activeCart.removeDish(item.dish_id);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <div className="flex items-center justify-between border-t border-stone-100 px-3 py-1.5 text-xs tabular-nums text-stone-600">
                  <span>Restaurant subtotal</span>
                  <span className="font-semibold text-stone-900">₹{group.subtotalInr}</span>
                </div>
              </section>
            ))}
          </div>

          <dl className="space-y-1 border-t border-stone-200 pt-3 text-sm tabular-nums">
            <div className="flex justify-between">
              <dt className="text-stone-600">Subtotal</dt>
              <dd className="font-medium">₹{cart.subtotal_inr}</dd>
            </div>
            <div className="flex justify-between text-xs text-stone-500">
              <dt>Delivery fee</dt>
              <dd>{cart.delivery_fee_inr === 0 ? 'Free' : `₹${cart.delivery_fee_inr}`}</dd>
            </div>
            {cart.discount_inr > 0 ? (
              <div className="flex justify-between text-xs text-emerald-700">
                <dt>Discount</dt>
                <dd>−₹{cart.discount_inr}</dd>
              </div>
            ) : null}
            <div className="flex justify-between border-t border-stone-100 pt-1.5 font-semibold text-stone-900">
              <dt>Total</dt>
              <dd>₹{cart.total_inr}</dd>
            </div>
            {cart.estimated_delivery_minutes ? (
              <div className="flex justify-between text-xs text-stone-500">
                <dt>{isMulti ? 'Max estimated arrival' : 'Estimated delivery'}</dt>
                <dd>~{cart.estimated_delivery_minutes} mins</dd>
              </div>
            ) : null}
          </dl>

          <div className="space-y-1.5">
            <Label htmlFor={embedded ? 'drawer-cart-budget' : 'cart-budget'}>
              Max budget (INR, optional)
            </Label>
            <Input
              id={embedded ? 'drawer-cart-budget' : 'cart-budget'}
              type="number"
              min={1}
              step={1}
              value={maxBudget}
              onChange={(e) => {
                setMaxBudget(e.target.value);
                setPreview(null);
                setPreviewCartEpoch(null);
                setHighValueApproved(false);
              }}
              placeholder="e.g. 500"
            />
          </div>

          {!activePreview ? (
            <Button
              className="w-full"
              disabled={previewMutation.isPending || activeCart.isCartSyncing}
              onClick={() => previewMutation.mutate()}
            >
              {activeCart.isCartSyncing
                ? 'Updating cart…'
                : previewMutation.isPending
                  ? 'Checking order…'
                  : 'Review order'}
            </Button>
          ) : (
            <div className="space-y-3 rounded-lg border border-brand-100 bg-brand-50 p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-brand-700">Ready to confirm</span>
                <Badge variant="neutral">
                  Valid until {new Date(activePreview.expires_at).toLocaleTimeString()}
                </Badge>
              </div>
              {activePreview.budget_warning ? (
                <Alert variant="warning">{activePreview.budget_warning}</Alert>
              ) : null}
              {activePreview.requires_high_value_approval && !highValueApproved ? (
                <div className="space-y-2">
                  <Alert variant="warning">
                    Order exceeds ₹{activePreview.high_value_threshold_inr}. Please complete the
                    extra confirmation step before placing your order.
                  </Alert>
                  <Button
                    variant="secondary"
                    className="w-full"
                    disabled={approveHighValueMutation.isPending || activeCart.isCartSyncing}
                    onClick={() => approveHighValueMutation.mutate()}
                  >
                    {approveHighValueMutation.isPending
                      ? 'Approving…'
                      : `Approve high-value order (₹${activePreview.total_inr})`}
                  </Button>
                </div>
              ) : null}
              <Button
                className="w-full"
                disabled={
                  placeMutation.isPending ||
                  activeCart.isCartSyncing ||
                  (activePreview.requires_high_value_approval && !highValueApproved)
                }
                onClick={() => placeMutation.mutate()}
              >
                {activeCart.isCartSyncing
                  ? 'Updating cart…'
                  : placeMutation.isPending
                    ? 'Placing order…'
                    : `Confirm & place order (₹${activePreview.total_inr})`}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );

  if (embedded) {
    return (
      <div className="space-y-3">
        {cart && cart.items.length > 0 ? (
          <div className="flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              disabled={activeCart.isCartSyncing}
              onClick={() => {
                setCheckoutError(null);
                void activeCart.clearCart();
              }}
            >
              Clear cart
            </Button>
          </div>
        ) : null}
        {body}
      </div>
    );
  }

  return (
    <Card className="sticky top-20">
      <CardHeader className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-brand-600" aria-hidden="true" />
          <h2 className="text-base font-semibold text-stone-900">Your Cart</h2>
          {activeCart.isCartSyncing ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
              <Loader2
                className="h-3 w-3 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              Saving
            </span>
          ) : null}
        </div>
        {cart && cart.items.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={activeCart.isCartSyncing}
            onClick={() => {
              setCheckoutError(null);
              void activeCart.clearCart();
            }}
          >
            Clear
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
}
