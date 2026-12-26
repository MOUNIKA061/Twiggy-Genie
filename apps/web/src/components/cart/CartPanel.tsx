import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OrderPreviewDto } from '@twiggy/shared';
import { Loader2, Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.js';
import { useCart } from '../../hooks/useCart.js';
import { approveHighValueApi, placeOrderApi, previewOrderApi } from '../../lib/commerceApi.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { Badge } from '../ui/Badge.js';
import { Button } from '../ui/Button.js';
import { Card, CardContent, CardHeader } from '../ui/Card.js';
import { Alert, Input, Label } from '../ui/Field.js';

export type CartHookState = ReturnType<typeof useCart>;

interface CartPanelProps {
  cartState?: CartHookState;
}

export function CartPanel({ cartState }: CartPanelProps) {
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
      navigate(`/orders/${order.id}`);
    },
    onError: (err) =>
      setCheckoutError(err instanceof Error ? err.message : 'Order placement failed'),
  });

  if (!accessToken) {
    return (
      <Card>
        <CardContent className="text-sm text-stone-600">
          Sign in to add dishes, preview orders, and track deliveries.
        </CardContent>
      </Card>
    );
  }

  const cart = activeCart.cart;
  const visibleError = checkoutError ?? activeCart.actionError;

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
              Syncing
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
      <CardContent className="space-y-4">
        {visibleError ? <Alert variant="error">{visibleError}</Alert> : null}

        {activeCart.isLoading ? (
          <div className="space-y-2.5" aria-busy="true" aria-label="Loading cart">
            <div className="h-4 w-2/3 animate-pulse rounded bg-stone-200 motion-reduce:animate-none" />
            <div className="h-10 w-full animate-pulse rounded bg-stone-100 motion-reduce:animate-none" />
            <div className="h-10 w-full animate-pulse rounded bg-stone-100 motion-reduce:animate-none" />
          </div>
        ) : !cart || cart.items.length === 0 ? (
          <p className="text-sm text-stone-600">Your cart is empty.</p>
        ) : (
          <>
            {cart.restaurant_groups && cart.restaurant_groups.length > 1 ? (
              <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                <p className="font-semibold">
                  Grouped multi-restaurant cart ({cart.restaurant_groups.length} restaurants)
                </p>
                <p>Items from different restaurants may arrive separately.</p>
                <ul className="mt-1 space-y-0.5">
                  {cart.restaurant_groups.map((grp) => (
                    <li key={grp.restaurant.id} className="flex justify-between tabular-nums">
                      <span>{grp.restaurant.name}</span>
                      <span>
                        ₹{grp.subtotal_inr} · ~{grp.estimated_delivery_minutes ?? 30}m
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : cart.restaurant ? (
              <div className="text-xs text-stone-600">
                From <strong className="text-stone-900">{cart.restaurant.name}</strong> · v
                {cart.version}
              </div>
            ) : null}

            <ul className="divide-y divide-stone-100">
              {cart.items.map((item) => {
                const isItemPending = activeCart.pendingDishIds.has(item.dish_id);
                return (
                  <li
                    key={item.dish_id}
                    className={`flex items-center justify-between gap-2 py-2 text-sm transition-opacity motion-reduce:transition-none ${
                      isItemPending ? 'opacity-80' : 'opacity-100'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 truncate font-medium text-stone-900">
                        <span className="truncate">{item.name}</span>
                        {isItemPending ? (
                          <Loader2
                            className="h-3 w-3 shrink-0 animate-spin text-brand-600 motion-reduce:animate-none"
                            aria-label="Updating item"
                          />
                        ) : null}
                      </p>
                      <p className="text-xs tabular-nums text-stone-500">
                        ₹{item.unit_price_inr} × {item.quantity} = ₹{item.line_total_inr}
                      </p>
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

            <dl className="space-y-1 border-t border-stone-100 pt-3 text-sm tabular-nums">
              <div className="flex justify-between">
                <dt className="text-stone-600">Subtotal</dt>
                <dd className="font-medium">₹{cart.subtotal_inr}</dd>
              </div>
              <div className="flex justify-between text-xs text-stone-500">
                <dt>Delivery fee</dt>
                <dd>₹{cart.delivery_fee_inr}</dd>
              </div>
              <div className="flex justify-between font-semibold text-stone-900">
                <dt>Total</dt>
                <dd>₹{cart.total_inr}</dd>
              </div>
              {cart.estimated_delivery_minutes ? (
                <div className="flex justify-between text-xs text-stone-500">
                  <dt>Est. ETA</dt>
                  <dd>~{cart.estimated_delivery_minutes} mins</dd>
                </div>
              ) : null}
            </dl>

            <div className="space-y-1.5">
              <Label htmlFor="cart-budget">Explicit max budget (INR, optional)</Label>
              <Input
                id="cart-budget"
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
                  ? 'Syncing cart…'
                  : previewMutation.isPending
                    ? 'Checking guardrails…'
                    : 'Preview order'}
              </Button>
            ) : (
              <div className="space-y-3 rounded-lg border border-brand-100 bg-brand-50 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-brand-700">Preview Ready</span>
                  <Badge variant="neutral">
                    Expires {new Date(activePreview.expires_at).toLocaleTimeString()}
                  </Badge>
                </div>
                {activePreview.budget_warning ? (
                  <Alert variant="warning">{activePreview.budget_warning}</Alert>
                ) : null}
                {activePreview.requires_high_value_approval && !highValueApproved ? (
                  <div className="space-y-2">
                    <Alert variant="warning">
                      Order exceeds ₹{activePreview.high_value_threshold_inr}. Explicit second
                      approval is required before placing this order.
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
                    ? 'Syncing cart…'
                    : placeMutation.isPending
                      ? 'Placing order…'
                      : `Confirm & place order (₹${activePreview.total_inr})`}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
