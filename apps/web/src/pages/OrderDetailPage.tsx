import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { COMMERCE_API_PATHS, type OrderStatus } from '@twiggy/shared';
import { Check, ChevronLeft, Circle, Clock3, MapPin, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { dishImage } from '../lib/catalogVisuals.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Alert } from '../components/ui/Field.js';
import { FoodImage } from '../components/ui/FoodImage.js';
import { useAuth } from '../context/AuthContext.js';
import { cancelOrderApi, fetchOrderById } from '../lib/commerceApi.js';
import { frontendEnv } from '../lib/env.js';
import { ORDERS_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

const STEPS: ReadonlyArray<{ status: OrderStatus; label: string; detail: string }> = [
  { status: 'PLACED', label: 'Order placed', detail: 'Your restaurant has received the order.' },
  {
    status: 'ACCEPTED',
    label: 'Accepted by restaurant',
    detail: 'The kitchen is taking it from here.',
  },
  { status: 'PREPARING', label: 'Preparing your food', detail: 'Your meal is being prepared.' },
  { status: 'OUT_FOR_DELIVERY', label: 'Out for delivery', detail: 'Your order is on its way.' },
  { status: 'DELIVERED', label: 'Delivered', detail: 'Enjoy your meal.' },
];
interface LiveOrderEvent {
  status: OrderStatus;
  remaining_eta_minutes: number;
  is_simulated: boolean;
}
function label(status: string) {
  return status
    .split('_')
    .map((word) => word[0] + word.slice(1).toLowerCase())
    .join(' ');
}

export function OrderDetailPage() {
  const { orderId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const { user, accessToken } = useAuth();
  const userId = user?.id ?? '';
  const client = useQueryClient();
  const [event, setEvent] = useState<LiveOrderEvent | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const query = useQuery({
    queryKey: queryKeys.order(userId, orderId),
    queryFn: () => fetchOrderById(accessToken ?? '', orderId),
    enabled: Boolean(accessToken && userId && orderId),
    staleTime: ORDERS_STALE_TIME_MS,
    refetchInterval: 5_000,
  });

  useEffect(() => {
    if (
      !accessToken ||
      !userId ||
      !orderId ||
      !query.data ||
      ['DELIVERED', 'CANCELLED'].includes(query.data.status)
    )
      return;
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const response = await fetch(
          `${frontendEnv.apiBaseUrl}${COMMERCE_API_PATHS.orders}/${orderId}/events`,
          {
            headers: { Authorization: `Bearer ${accessToken}`, Accept: 'text/event-stream' },
            signal: controller.signal,
          },
        );
        if (!response.ok || !response.body) return;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (active) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const raw = block
              .split('\n')
              .find((line) => line.startsWith('data:'))
              ?.slice(5)
              .trim();
            if (!raw) continue;
            try {
              const next = JSON.parse(raw) as LiveOrderEvent;
              if (active) setEvent(next);
              if (next.status === 'DELIVERED' || next.status === 'CANCELLED') {
                void client.invalidateQueries({ queryKey: queryKeys.order(userId, orderId) });
                void client.invalidateQueries({ queryKey: queryKeys.orders(userId) });
              }
            } catch {
              /* ignore malformed event */
            }
          }
        }
      } catch {
        /* regular polling remains available */
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [accessToken, client, orderId, query.data, userId]);

  const cancel = useMutation({
    mutationFn: () => cancelOrderApi(accessToken ?? '', orderId, 'Cancelled by customer'),
    onSuccess: (order) => {
      setCancelError(null);
      setEvent(null);
      client.setQueryData(queryKeys.order(userId, orderId), order);
      void client.invalidateQueries({ queryKey: queryKeys.orders(userId) });
    },
    onError: (error) =>
      setCancelError(error instanceof Error ? error.message : 'Unable to cancel this order.'),
  });
  if (query.isPending)
    return (
      <div className="mx-auto max-w-3xl space-y-4" aria-busy="true">
        <div className="h-6 w-32 animate-pulse rounded bg-stone-200" />
        <div className="h-96 animate-pulse rounded-3xl bg-stone-100" />
      </div>
    );
  if (query.isError || !query.data)
    return (
      <Alert variant="error">
        {query.error instanceof Error ? query.error.message : 'Order not found.'}
      </Alert>
    );
  const order = query.data;
  const status = event?.status ?? order.status;
  const current = STEPS.findIndex((step) => step.status === status);
  const cancellable = status === 'PLACED' || status === 'ACCEPTED';
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Link
        to="/orders"
        className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:text-brand-800"
      >
        <ChevronLeft className="h-4 w-4" />
        Back to orders
      </Link>
      {searchParams.get('success') === '1' ? (
        <Alert variant="success">
          Order confirmed. We’ll keep this page updated as it progresses.
        </Alert>
      ) : null}
      <section className="overflow-hidden rounded-3xl border border-stone-200 bg-white surface-shadow">
        <div className="bg-stone-950 px-6 py-7 text-white sm:px-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-brand-200">ORDER TRACKING</p>
              <h1 className="mt-1 text-2xl font-semibold">
                {order.restaurant_name ?? 'Restaurant order'}
              </h1>
              <p className="mt-2 text-sm text-stone-300">
                Placed {new Date(order.created_at).toLocaleString()}
              </p>
            </div>
            <Badge
              variant={
                status === 'DELIVERED' ? 'success' : status === 'CANCELLED' ? 'danger' : 'brand'
              }
              className="bg-white/95"
            >
              {label(status)}
            </Badge>
          </div>
          {status !== 'CANCELLED' ? (
            <div className="mt-5 flex flex-wrap items-center gap-2 text-sm text-stone-200">
              <Clock3 className="h-4 w-4 text-brand-300" />
              {event
                ? `About ${event.remaining_eta_minutes} min remaining`
                : `Estimated delivery: ~${order.estimated_delivery_minutes} min`}
            </div>
          ) : null}
        </div>
        <div className="space-y-7 p-6 sm:p-8">
          {cancelError ? <Alert variant="error">{cancelError}</Alert> : null}
          {status === 'CANCELLED' ? (
            <div className="flex gap-3 rounded-2xl bg-rose-50 p-4 text-rose-800">
              <XCircle className="h-5 w-5 shrink-0" />
              <div>
                <h2 className="font-semibold">Order cancelled</h2>
                <p className="mt-1 text-sm">
                  {order.cancellation_reason ?? 'This order was cancelled.'}
                </p>
              </div>
            </div>
          ) : (
            <>
              <div>
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold text-stone-900">Delivery progress</h2>
                  <span className="text-xs text-stone-500">
                    Simulated tracking for this competition app
                  </span>
                </div>
                <ol className="mt-5 space-y-0">
                  {STEPS.map((step, index) => {
                    const done = index <= current;
                    const active = index === current;
                    return (
                      <li key={step.status} className="relative flex gap-3 pb-5 last:pb-0">
                        <span
                          className={`relative z-10 grid h-7 w-7 shrink-0 place-items-center rounded-full ${done ? 'bg-brand-600 text-white' : 'border border-stone-200 bg-white text-stone-300'}`}
                        >
                          {done ? <Check className="h-4 w-4" /> : <Circle className="h-3 w-3" />}
                        </span>
                        {index < STEPS.length - 1 ? (
                          <span
                            className={`absolute left-3.25 top-7 h-[calc(100%-8px)] w-px ${index < current ? 'bg-brand-300' : 'bg-stone-200'}`}
                          />
                        ) : null}
                        <div className="pt-0.5">
                          <p
                            className={
                              done ? 'font-semibold text-stone-900' : 'font-medium text-stone-400'
                            }
                          >
                            {step.label}
                          </p>
                          {active ? (
                            <p className="mt-0.5 text-sm text-stone-600">{step.detail}</p>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
              {cancellable ? (
                <Button
                  variant="secondary"
                  disabled={cancel.isPending}
                  onClick={() => cancel.mutate()}
                  className="text-rose-700 hover:bg-rose-50"
                >
                  {cancel.isPending ? 'Cancelling…' : 'Cancel order'}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </section>
      <section className="rounded-2xl border border-stone-200 bg-white p-5 surface-shadow">
        <h2 className="font-semibold text-stone-900">Order summary</h2>
        <ul className="mt-3 divide-y divide-stone-100">
          {order.items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-4 py-3 text-sm">
              <div className="flex min-w-0 items-center gap-3">
                <FoodImage
                  src={dishImage({ name: item.dish_name_snapshot })}
                  alt={`Illustrative image of ${item.dish_name_snapshot}`}
                  className="h-10 w-10 shrink-0 rounded-lg bg-stone-100 object-cover"
                />
                <span className="truncate text-stone-700">
                  {item.dish_name_snapshot}{' '}
                  <span className="text-stone-400">× {item.quantity}</span>
                </span>
              </div>
              <span className="font-semibold tabular-nums text-stone-900">
                ₹{item.line_total_inr}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex items-center justify-between border-t border-stone-200 pt-3">
          <span className="inline-flex items-center gap-1.5 text-sm text-stone-600">
            <MapPin className="h-4 w-4" />
            Delivery total
          </span>
          <strong className="text-lg tabular-nums text-stone-900">₹{order.total_inr}</strong>
        </div>
      </section>
    </div>
  );
}
