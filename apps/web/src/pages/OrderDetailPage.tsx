import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { cancelOrderApi, fetchOrderById } from '../lib/commerceApi.js';
import { ORDERS_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

export function OrderDetailPage() {
  const { orderId = '' } = useParams();
  const { user, accessToken } = useAuth();
  const userId = user?.id ?? '';
  const queryClient = useQueryClient();
  const [cancelError, setCancelError] = useState<string | null>(null);

  const orderQuery = useQuery({
    queryKey: queryKeys.order(userId, orderId),
    queryFn: () => fetchOrderById(accessToken ?? '', orderId),
    enabled: Boolean(accessToken && userId && orderId),
    staleTime: ORDERS_STALE_TIME_MS,
    refetchInterval: 5_000,
  });

  const cancelMutation = useMutation({
    mutationFn: () => cancelOrderApi(accessToken ?? '', orderId, 'Cancelled by customer'),
    onSuccess: (updatedOrder) => {
      setCancelError(null);
      if (userId) {
        queryClient.setQueryData(queryKeys.order(userId, orderId), updatedOrder);
        void queryClient.invalidateQueries({ queryKey: queryKeys.orders(userId) });
      }
    },
    onError: (err) => setCancelError(err instanceof Error ? err.message : 'Cancel failed'),
  });

  const order = orderQuery.data;
  const cancellable = order?.status === 'PLACED' || order?.status === 'ACCEPTED';

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <Link to="/orders" className="text-sm font-medium text-brand-700 hover:underline">
        ← Back to orders
      </Link>

      {orderQuery.isPending ? (
        <p className="text-sm text-stone-600">Loading order…</p>
      ) : orderQuery.isError || !order ? (
        <Alert variant="error">
          {orderQuery.error instanceof Error ? orderQuery.error.message : 'Order not found.'}
        </Alert>
      ) : (
        <Card>
          <CardHeader className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-xl font-semibold text-stone-900">
                {order.restaurant_name ?? order.restaurant_id}
              </h1>
              <p className="text-xs text-stone-500">Order ID: {order.id}</p>
            </div>
            <Badge
              variant={
                order.status === 'DELIVERED'
                  ? 'success'
                  : order.status === 'CANCELLED'
                    ? 'danger'
                    : 'brand'
              }
            >
              {order.status}
            </Badge>
          </CardHeader>
          <CardContent className="space-y-4">
            {cancelError ? <Alert variant="error">{cancelError}</Alert> : null}

            <ul className="divide-y divide-stone-100 text-sm">
              {order.items.map((item) => (
                <li key={item.id} className="flex justify-between py-2">
                  <span>
                    {item.dish_name_snapshot} × {item.quantity}
                  </span>
                  <span className="font-medium">₹{item.line_total_inr}</span>
                </li>
              ))}
            </ul>

            <dl className="space-y-1 border-t border-stone-100 pt-3 text-sm">
              <div className="flex justify-between">
                <dt className="text-stone-600">Total</dt>
                <dd className="font-semibold text-stone-900">₹{order.total_inr}</dd>
              </div>
              <div className="flex justify-between text-xs text-stone-500">
                <dt>Estimated ETA</dt>
                <dd>~{order.estimated_delivery_minutes} mins</dd>
              </div>
            </dl>

            {cancellable ? (
              <Button
                variant="secondary"
                disabled={cancelMutation.isPending}
                onClick={() => cancelMutation.mutate()}
                className="text-rose-700 hover:bg-rose-50"
              >
                {cancelMutation.isPending ? 'Cancelling…' : 'Cancel order'}
              </Button>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
