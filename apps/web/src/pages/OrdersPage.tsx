import { useQuery } from '@tanstack/react-query';
import type { OrderDto } from '@twiggy/shared';
import { CheckCircle2, ChevronRight, Clock3, PackageCheck, ShoppingBag } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Alert } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { fetchOrders } from '../lib/commerceApi.js';
import { ORDERS_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

type Filter = 'active' | 'past' | 'cancelled';
const activeStatuses = new Set(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']);
function statusLabel(status: string) {
  return status
    .split('_')
    .map((part) => part.slice(0, 1) + part.slice(1).toLowerCase())
    .join(' ');
}
function statusVariant(status: string) {
  return status === 'DELIVERED' ? 'success' : status === 'CANCELLED' ? 'danger' : 'brand';
}
function matches(filter: Filter, order: OrderDto) {
  return filter === 'active'
    ? activeStatuses.has(order.status)
    : filter === 'past'
      ? order.status === 'DELIVERED'
      : order.status === 'CANCELLED';
}

export function OrdersPage() {
  const { user, accessToken } = useAuth();
  const [searchParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('active');
  const userId = user?.id ?? '';
  const query = useQuery({
    queryKey: queryKeys.orders(userId),
    queryFn: () => fetchOrders(accessToken ?? ''),
    enabled: Boolean(accessToken && userId),
    staleTime: ORDERS_STALE_TIME_MS,
    refetchInterval: 10_000,
  });
  const filtered = useMemo(
    () => (query.data?.orders ?? []).filter((order) => matches(filter, order)),
    [filter, query.data],
  );
  const counts = useMemo(
    () => ({
      active: (query.data?.orders ?? []).filter((order) => matches('active', order)).length,
      past: (query.data?.orders ?? []).filter((order) => matches('past', order)).length,
      cancelled: (query.data?.orders ?? []).filter((order) => matches('cancelled', order)).length,
    }),
    [query.data],
  );

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <p className="text-sm font-semibold text-brand-700">YOUR FOOD JOURNEY</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight text-stone-900">Orders</h1>
        <p className="mt-2 text-sm text-stone-600">
          Keep track of active deliveries and revisit past meals.
        </p>
      </div>
      {searchParams.get('success') === '1' && (query.data?.orders?.length ?? 0) > 0 ? (
        (() => {
          const allOrders = query.data?.orders ?? [];
          const newest = allOrders[0]!;
          const recentGroup = newest.checkout_group_id
            ? allOrders.filter((o) => o.checkout_group_id === newest.checkout_group_id)
            : [newest];
          const combinedTotal = recentGroup.reduce((sum, o) => sum + o.total_inr, 0);
          const maxEta = recentGroup.reduce(
            (max, o) => Math.max(max, o.estimated_delivery_minutes),
            0,
          );
          return (
            <section
              aria-label="Order confirmation summary"
              className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="space-y-1">
                    <h2 className="text-base font-semibold text-emerald-950">
                      {recentGroup.length > 1
                        ? `${recentGroup.length} restaurant orders confirmed`
                        : 'Order confirmed'}
                    </h2>
                    <p className="text-sm text-emerald-900/80">
                      {recentGroup.length > 1
                        ? 'Each restaurant prepares and delivers independently.'
                        : `Sent to ${newest.restaurant_name ?? 'your restaurant'} for preparation.`}
                    </p>
                    <ul className="mt-2 space-y-1 text-xs text-emerald-950">
                      {recentGroup.map((ord) => (
                        <li key={ord.id} className="flex flex-wrap items-center gap-2 tabular-nums">
                          <span className="font-medium">
                            {ord.restaurant_name ?? ord.restaurant_id}
                          </span>
                          <span className="text-emerald-800/80">
                            ₹{ord.total_inr} · ~{ord.estimated_delivery_minutes}m
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="pt-1 text-xs font-semibold tabular-nums text-emerald-950">
                      Combined total: ₹{combinedTotal}
                      {maxEta > 0 ? ` · Max est. ~${maxEta} mins` : ''}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Link
                    to={`/orders/${newest.id}`}
                    className="inline-flex items-center rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    Track order
                  </Link>
                  <Link
                    to="/restaurants"
                    className="inline-flex items-center rounded-lg border border-emerald-300 bg-white px-3.5 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50"
                  >
                    Continue browsing
                  </Link>
                </div>
              </div>
            </section>
          );
        })()
      ) : searchParams.get('success') === '1' ? (
        <Alert variant="success">
          Your order is confirmed. Restaurant orders are prepared and delivered independently.
        </Alert>
      ) : null}
      <div
        className="hide-scrollbar flex gap-2 overflow-x-auto border-b border-stone-200 pb-2"
        role="tablist"
        aria-label="Order filters"
      >
        {(['active', 'past', 'cancelled'] as const).map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={filter === item}
            onClick={() => setFilter(item)}
            className={`shrink-0 rounded-lg px-3 py-2 text-sm font-semibold transition ${filter === item ? 'bg-brand-600 text-white' : 'text-stone-600 hover:bg-stone-100'}`}
          >
            {item === 'active' ? 'Active' : item === 'past' ? 'Past orders' : 'Cancelled'}
            {counts[item] ? (
              <span
                className={`ml-1.5 text-xs ${filter === item ? 'text-white/80' : 'text-stone-400'}`}
              >
                {counts[item]}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {query.isPending ? (
        <div className="space-y-3" aria-busy="true">
          {Array.from({ length: 3 }).map((_, index) => (
            <div
              key={index}
              className="h-28 animate-pulse rounded-2xl bg-stone-200 motion-reduce:animate-none"
            />
          ))}
        </div>
      ) : query.isError ? (
        <Alert variant="error">
          {query.error instanceof Error ? query.error.message : 'We couldn’t load your orders.'}
        </Alert>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
          <ShoppingBag className="mx-auto h-8 w-8 text-brand-600" />
          <h2 className="mt-3 font-semibold text-stone-900">
            {filter === 'active'
              ? 'No active deliveries'
              : filter === 'past'
                ? 'No past orders yet'
                : 'No cancelled orders'}
          </h2>
          <p className="mt-1 text-sm text-stone-600">
            {filter === 'active'
              ? 'When you place an order, its progress will appear here.'
              : 'Your completed orders will be here when you’re ready to revisit them.'}
          </p>
          {filter === 'active' ? (
            <Link
              to="/restaurants"
              className="mt-4 inline-flex text-sm font-semibold text-brand-700 hover:underline"
            >
              Explore restaurants
            </Link>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((order) => (
            <OrderCard key={order.id} order={order} />
          ))}
        </div>
      )}
    </div>
  );
}

function OrderCard({ order }: { order: OrderDto }) {
  return (
    <Link
      to={`/orders/${order.id}`}
      className="group block rounded-2xl border border-stone-200 bg-white p-4 surface-shadow transition hover:-translate-y-0.5 hover:border-brand-300 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
            <PackageCheck className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate font-semibold text-stone-900">
              {order.restaurant_name ?? 'Restaurant order'}
            </h2>
            <p className="mt-0.5 text-sm text-stone-500">
              {order.items
                .map((item) => item.dish_name_snapshot)
                .slice(0, 2)
                .join(', ')}
              {order.items.length > 2 ? ` +${order.items.length - 2} more` : ''}
            </p>
            <p className="mt-1 inline-flex items-center gap-1 text-xs text-stone-500">
              <Clock3 className="h-3.5 w-3.5" />
              {new Date(order.created_at).toLocaleDateString(undefined, {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-right">
            <p className="font-semibold tabular-nums text-stone-900">₹{order.total_inr}</p>
            <Badge variant={statusVariant(order.status)} className="mt-1">
              {statusLabel(order.status)}
            </Badge>
          </div>
          <ChevronRight className="h-5 w-5 text-stone-300 transition group-hover:translate-x-0.5 group-hover:text-brand-600" />
        </div>
      </div>
    </Link>
  );
}
