import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OrderPreviewDto } from '@twiggy/shared';
import { Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.js';
import {
  approveHighValueApi,
  clearCartApi,
  fetchCart,
  placeOrderApi,
  previewOrderApi,
  removeCartItemApi,
  updateCartItemApi,
} from '../../lib/commerceApi.js';
import { Badge } from '../ui/Badge.js';
import { Button } from '../ui/Button.js';
import { Card, CardContent, CardHeader } from '../ui/Card.js';
import { Alert, Input, Label } from '../ui/Field.js';

export function CartPanel() {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [maxBudget, setMaxBudget] = useState('');
  const [preview, setPreview] = useState<OrderPreviewDto | null>(null);
  const [highValueApproved, setHighValueApproved] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const cartQuery = useQuery({
    queryKey: ['commerce', 'cart'],
    queryFn: () => fetchCart(accessToken ?? ''),
    enabled: Boolean(accessToken),
  });

  const invalidateCart = () => {
    setPreview(null);
    setHighValueApproved(false);
    void queryClient.invalidateQueries({ queryKey: ['commerce', 'cart'] });
  };

  const qtyMutation = useMutation({
    mutationFn: ({ dishId, quantity }: { dishId: string; quantity: number }) =>
      updateCartItemApi(accessToken ?? '', dishId, quantity),
    onSuccess: invalidateCart,
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Failed to update cart'),
  });

  const removeMutation = useMutation({
    mutationFn: (dishId: string) => removeCartItemApi(accessToken ?? '', dishId),
    onSuccess: invalidateCart,
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Failed to remove item'),
  });

  const clearMutation = useMutation({
    mutationFn: () => clearCartApi(accessToken ?? ''),
    onSuccess: invalidateCart,
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Failed to clear cart'),
  });

  const previewMutation = useMutation({
    mutationFn: () => {
      const trimmed = maxBudget.trim();
      const input = trimmed ? { max_budget_inr: Number(trimmed) } : {};
      return previewOrderApi(accessToken ?? '', input);
    },
    onSuccess: (data) => {
      setActionError(null);
      setPreview(data);
      setHighValueApproved(data.high_value_approved);
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Preview failed'),
  });

  const approveHighValueMutation = useMutation({
    mutationFn: () => {
      if (!preview || !preview.high_value_challenge) {
        throw new Error('No high-value challenge available');
      }
      return approveHighValueApi(
        accessToken ?? '',
        preview.confirmation_id,
        preview.high_value_challenge,
      );
    },
    onSuccess: () => {
      setActionError(null);
      setHighValueApproved(true);
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Approval failed'),
  });

  const placeMutation = useMutation({
    mutationFn: () => {
      if (!preview) throw new Error('Preview the order first');
      return placeOrderApi(accessToken ?? '', preview.confirmation_id);
    },
    onSuccess: (order) => {
      setPreview(null);
      setHighValueApproved(false);
      void queryClient.invalidateQueries({ queryKey: ['commerce', 'cart'] });
      void queryClient.invalidateQueries({ queryKey: ['commerce', 'orders'] });
      navigate(`/orders/${order.id}`);
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Order placement failed'),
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

  const cart = cartQuery.data;

  return (
    <Card className="sticky top-20">
      <CardHeader className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-brand-600" aria-hidden="true" />
          <h2 className="text-base font-semibold text-stone-900">Your Cart</h2>
        </div>
        {cart && cart.items.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={clearMutation.isPending}
            onClick={() => clearMutation.mutate()}
          >
            Clear
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {actionError ? <Alert variant="error">{actionError}</Alert> : null}

        {cartQuery.isPending ? (
          <p className="text-sm text-stone-600">Loading cart…</p>
        ) : !cart || cart.items.length === 0 ? (
          <p className="text-sm text-stone-600">Your cart is empty.</p>
        ) : (
          <>
            {cart.restaurant ? (
              <div className="text-xs text-stone-600">
                From <strong className="text-stone-900">{cart.restaurant.name}</strong> · v
                {cart.version}
              </div>
            ) : null}

            <ul className="divide-y divide-stone-100">
              {cart.items.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-stone-900">{item.name}</p>
                    <p className="text-xs text-stone-500">
                      ₹{item.unit_price_inr} × {item.quantity} = ₹{item.line_total_inr}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Decrease quantity of ${item.name}`}
                      className="rounded border border-stone-200 p-1 hover:bg-stone-100"
                      onClick={() =>
                        item.quantity > 1
                          ? qtyMutation.mutate({
                              dishId: item.dish_id,
                              quantity: item.quantity - 1,
                            })
                          : removeMutation.mutate(item.dish_id)
                      }
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="w-6 text-center text-xs font-medium">{item.quantity}</span>
                    <button
                      type="button"
                      aria-label={`Increase quantity of ${item.name}`}
                      className="rounded border border-stone-200 p-1 hover:bg-stone-100"
                      onClick={() =>
                        qtyMutation.mutate({ dishId: item.dish_id, quantity: item.quantity + 1 })
                      }
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      className="ml-1 rounded p-1 text-rose-600 hover:bg-rose-50"
                      onClick={() => removeMutation.mutate(item.dish_id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <dl className="space-y-1 border-t border-stone-100 pt-3 text-sm">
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
                  setHighValueApproved(false);
                }}
                placeholder="e.g. 500"
              />
            </div>

            {!preview ? (
              <Button
                className="w-full"
                disabled={previewMutation.isPending}
                onClick={() => previewMutation.mutate()}
              >
                {previewMutation.isPending ? 'Checking guardrails…' : 'Preview order'}
              </Button>
            ) : (
              <div className="space-y-3 rounded-lg border border-brand-100 bg-brand-50 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-brand-700">Preview Ready</span>
                  <Badge variant="neutral">
                    Expires {new Date(preview.expires_at).toLocaleTimeString()}
                  </Badge>
                </div>
                {preview.budget_warning ? (
                  <Alert variant="warning">{preview.budget_warning}</Alert>
                ) : null}
                {preview.requires_high_value_approval && !highValueApproved ? (
                  <div className="space-y-2">
                    <Alert variant="warning">
                      Order exceeds ₹{preview.high_value_threshold_inr}. Explicit second approval is
                      required before placing this order.
                    </Alert>
                    <Button
                      variant="secondary"
                      className="w-full"
                      disabled={approveHighValueMutation.isPending}
                      onClick={() => approveHighValueMutation.mutate()}
                    >
                      {approveHighValueMutation.isPending
                        ? 'Approving…'
                        : `Approve high-value order (₹${preview.total_inr})`}
                    </Button>
                  </div>
                ) : null}
                <Button
                  className="w-full"
                  disabled={
                    placeMutation.isPending ||
                    (preview.requires_high_value_approval && !highValueApproved)
                  }
                  onClick={() => placeMutation.mutate()}
                >
                  {placeMutation.isPending
                    ? 'Placing order…'
                    : `Confirm & place order (₹${preview.total_inr})`}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
