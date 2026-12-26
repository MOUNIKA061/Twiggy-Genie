import type { OrderDto, OrderStatus } from '@twiggy/shared';
import { COMMERCE_API_PATHS } from '@twiggy/shared';
import { Clock3, PackageCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.js';
import { frontendEnv } from '../../lib/env.js';
import { Badge } from '../ui/Badge.js';

interface TrackingEvent {
  status: OrderStatus;
  remaining_eta_minutes: number;
  is_simulated: boolean;
}

function statusLabel(status: OrderStatus): string {
  return status
    .split('_')
    .map((part) => `${part.slice(0, 1)}${part.slice(1).toLowerCase()}`)
    .join(' ');
}

function statusVariant(status: OrderStatus) {
  if (status === 'DELIVERED') return 'success' as const;
  if (status === 'CANCELLED') return 'danger' as const;
  return 'brand' as const;
}

/** Live order state deliberately appears in chat as well as the order detail view. */
export function LiveOrderCard({ order }: { order: OrderDto }) {
  const { accessToken } = useAuth();
  const [event, setEvent] = useState<TrackingEvent | null>(null);
  const status = event?.status ?? order.status;

  useEffect(() => {
    if (!accessToken || status === 'DELIVERED' || status === 'CANCELLED') return;

    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const response = await fetch(
          `${frontendEnv.apiBaseUrl}${COMMERCE_API_PATHS.orders}/${order.id}/events`,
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
            const data = block
              .split('\n')
              .find((line) => line.startsWith('data:'))
              ?.slice(5)
              .trim();
            if (!data) continue;
            try {
              const next = JSON.parse(data) as TrackingEvent;
              if (active) setEvent(next);
            } catch {
              // Ignore a malformed frame and retain the last verified state.
            }
          }
        }
      } catch {
        // /orders/:id remains the fallback if a stream is transiently unavailable.
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [accessToken, order.id, status]);

  return (
    <Link
      to={`/orders/${order.id}`}
      className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-xs transition hover:border-brand-300 hover:bg-brand-50/40"
    >
      <div className="flex min-w-0 items-center gap-2">
        <PackageCheck className="h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
        <div className="min-w-0">
          <p className="truncate font-semibold text-stone-900">
            {order.restaurant_name ?? 'Restaurant order'}
          </p>
          <p className="mt-0.5 flex items-center gap-1 truncate text-stone-500">
            <Clock3 className="h-3 w-3 shrink-0" aria-hidden="true" />
            {event
              ? `~${event.remaining_eta_minutes} min remaining`
              : `Est. ~${order.estimated_delivery_minutes} min`}
            {event?.is_simulated ? ' · simulated' : ''}
          </p>
        </div>
      </div>
      <Badge variant={statusVariant(status)}>{statusLabel(status)}</Badge>
    </Link>
  );
}
