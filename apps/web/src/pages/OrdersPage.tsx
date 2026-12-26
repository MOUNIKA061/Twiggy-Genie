import { useQuery } from '@tanstack/react-query';
import { Package } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Card, CardContent } from '../components/ui/Card.js';
import { Alert } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { fetchOrders } from '../lib/commerceApi.js';
import { ORDERS_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

function orderStatusVariant(status: string) {
  if (status === 'DELIVERED') return 'success';
  if (status === 'CANCELLED') return 'danger';
  return 'brand';
}

export function OrdersPage() {
  const { user, accessToken } = useAuth();
  const userId = user?.id ?? '';
  const ordersQuery = useQuery({
    queryKey: queryKeys.orders(userId),
    queryFn: () => fetchOrders(accessToken ?? ''),
    enabled: Boolean(accessToken && userId),
    staleTime: ORDERS_STALE_TIME_MS,
    refetchInterval: 10_000,
  });

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-stone-900">Your Orders</h1>
        <p className="text-sm text-stone-600">
          Statuses advance deterministically from persisted order timestamps (restart-safe).
        </p>
      </div>

      {ordersQuery.isPending ? (
        <p className="text-sm text-stone-600">Loading orders…</p>
      ) : ordersQuery.isError ? (
        <Alert variant="error">
          {ordersQuery.error instanceof Error
            ? ordersQuery.error.message
            : 'Failed to load orders.'}
        </Alert>
      ) : ordersQuery.data.orders.length === 0 ? (
        <Alert variant="info">
          No orders yet.{' '}
          <Link to="/restaurants" className="font-medium underline">
            Browse restaurants
          </Link>{' '}
          to place your first order.
        </Alert>
      ) : (
        <div className="space-y-3">
          {ordersQuery.data.orders.map((order) => (
            <Link key={order.id} to={`/orders/${order.id}`} className="block">
              <Card className="transition-colors hover:border-brand-500">
                <CardContent className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Package className="h-5 w-5 text-brand-600" aria-hidden="true" />
                    <div>
                      <p className="font-semibold text-stone-900">
                        {order.restaurant_name ?? order.restaurant_id}
                      </p>
                      <p className="text-xs text-stone-500">
                        {order.items.length} item(s) · Placed{' '}
                        {new Date(order.created_at).toLocaleString()}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-semibold text-stone-900">₹{order.total_inr}</span>
                    <Badge variant={orderStatusVariant(order.status)}>{order.status}</Badge>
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
