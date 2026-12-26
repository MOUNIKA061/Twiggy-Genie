import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { COMMERCE_API_PATHS, type OrderStatus } from '@twiggy/shared';
import { CheckCircle2, Circle, Radio, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { cancelOrderApi, fetchOrderById } from '../lib/commerceApi.js';
import { frontendEnv } from '../lib/env.js';
import { ORDERS_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

const TIMELINE_STEPS: ReadonlyArray<{ status: OrderStatus; label: string }> = [
  { status: 'PLACED', label: 'Placed' },
  { status: 'ACCEPTED', label: 'Accepted' },
  { status: 'PREPARING', label: 'Preparing' },
  { status: 'OUT_FOR_DELIVERY', label: 'Out for delivery' },
  { status: 'DELIVERED', label: 'Delivered' },
];

interface LiveOrderEvent {
  status: OrderStatus;
  remaining_eta_minutes: number;
  is_simulated: boolean;
  simulation_mode: string;
}

export function OrderDetailPage() {
  const { orderId = '' } = useParams();
  const { user, accessToken } = useAuth();
  const userId = user?.id ?? '';
  const queryClient = useQueryClient();
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [liveEvent, setLiveEvent] = useState<LiveOrderEvent | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  const orderQuery = useQuery({
    queryKey: queryKeys.order(userId, orderId),
    queryFn: () => fetchOrderById(accessToken ?? '', orderId),
    enabled: Boolean(accessToken && userId && orderId),
    staleTime: ORDERS_STALE_TIME_MS,
    // Polling fallback automatically slows down when SSE is live.
    refetchInterval: sseConnected ? 30_000 : 5_000,
  });

  // Authenticated SSE live order tracking stream with clean abort & polling fallback.
  useEffect(() => {
    if (!accessToken || !orderId || !userId) return;
    const status = orderQuery.data?.status;
    if (status === 'DELIVERED' || status === 'CANCELLED') return;

    const controller = new AbortController();
    let active = true;

    (async () => {
      try {
        const res = await fetch(
          `${frontendEnv.apiBaseUrl}${COMMERCE_API_PATHS.orders}/${orderId}/events`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              Accept: 'text/event-stream',
            },
            signal: controller.signal,
          },
        );
        if (!res.ok || !res.body) return;
        if (active) setSseConnected(true);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';

          for (const block of blocks) {
            const dataLine = block
              .split('\n')
              .find((l) => l.startsWith('data:'))
              ?.slice(5)
              .trim();
            if (!dataLine) continue;
            try {
              const evt = JSON.parse(dataLine) as LiveOrderEvent;
              if (!active) return;
              setLiveEvent(evt);
              if (evt.status === 'DELIVERED' || evt.status === 'CANCELLED') {
                void queryClient.invalidateQueries({ queryKey: queryKeys.order(userId, orderId) });
                void queryClient.invalidateQueries({ queryKey: queryKeys.orders(userId) });
              }
            } catch {
              // Ignore malformed SSE frame.
            }
          }
        }
      } catch {
        // Polling fallback handles reconnect seamlessly.
      } finally {
        if (active) setSseConnected(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
      setSseConnected(false);
    };
  }, [accessToken, orderId, userId, orderQuery.data?.status, queryClient]);

  const cancelMutation = useMutation({
    mutationFn: () => cancelOrderApi(accessToken ?? '', orderId, 'Cancelled by customer'),
    onSuccess: (updatedOrder) => {
      setCancelError(null);
      setLiveEvent(null);
      if (userId) {
        queryClient.setQueryData(queryKeys.order(userId, orderId), updatedOrder);
        void queryClient.invalidateQueries({ queryKey: queryKeys.orders(userId) });
      }
    },
    onError: (err) => setCancelError(err instanceof Error ? err.message : 'Cancel failed'),
  });

  const order = orderQuery.data;
  const effectiveStatus = liveEvent?.status ?? order?.status;
  const cancellable = effectiveStatus === 'PLACED' || effectiveStatus === 'ACCEPTED';
  const currentStepIndex = TIMELINE_STEPS.findIndex((s) => s.status === effectiveStatus);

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
            <div className="flex items-center gap-2">
              {sseConnected ? (
                <Badge variant="success">
                  <Radio className="mr-1 h-3 w-3" aria-hidden="true" />
                  Live
                </Badge>
              ) : null}
              <Badge
                variant={
                  effectiveStatus === 'DELIVERED'
                    ? 'success'
                    : effectiveStatus === 'CANCELLED'
                      ? 'danger'
                      : 'brand'
                }
              >
                {effectiveStatus}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            {cancelError ? <Alert variant="error">{cancelError}</Alert> : null}

            {/* Order Lifecycle Timeline */}
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-stone-800">Simulated delivery lifecycle</span>
                {liveEvent && effectiveStatus !== 'DELIVERED' && effectiveStatus !== 'CANCELLED' ? (
                  <span className="font-medium text-brand-700">
                    ~{liveEvent.remaining_eta_minutes} min remaining
                  </span>
                ) : null}
              </div>

              {effectiveStatus === 'CANCELLED' ? (
                <div className="flex items-center gap-2 text-sm font-medium text-rose-700">
                  <XCircle className="h-4 w-4" aria-hidden="true" />
                  Order cancelled
                  {order.cancellation_reason ? ` — ${order.cancellation_reason}` : ''}
                </div>
              ) : (
                <ol className="grid gap-2 sm:grid-cols-5">
                  {TIMELINE_STEPS.map((step, idx) => {
                    const done = currentStepIndex >= idx;
                    return (
                      <li key={step.status} className="flex items-center gap-1.5 text-xs">
                        {done ? (
                          <CheckCircle2
                            className="h-4 w-4 shrink-0 text-emerald-600"
                            aria-hidden="true"
                          />
                        ) : (
                          <Circle className="h-4 w-4 shrink-0 text-stone-300" aria-hidden="true" />
                        )}
                        <span className={done ? 'font-medium text-stone-900' : 'text-stone-400'}>
                          {step.label}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            <ul className="divide-y divide-stone-100 text-sm">
              {order.items.map((item) => (
                <li key={item.id} className="flex justify-between py-2">
                  <span>
                    {item.dish_name_snapshot} × {item.quantity}
                  </span>
                  <span className="font-medium tabular-nums">₹{item.line_total_inr}</span>
                </li>
              ))}
            </ul>

            <dl className="space-y-1 border-t border-stone-100 pt-3 text-sm tabular-nums">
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
