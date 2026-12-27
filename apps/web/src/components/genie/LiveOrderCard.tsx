import type { OrderDto, OrderStatus } from '@twiggy/shared';
import { COMMERCE_API_PATHS } from '@twiggy/shared';
import { Clock3, PackageCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.js';
import { frontendEnv } from '../../lib/env.js';
import { Badge } from '../ui/Badge.js';

interface TrackingEvent {
  status: OrderStatus;
  remaining_eta_minutes: number;
  is_simulated: boolean;
}

const TERMINAL_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set(['DELIVERED', 'CANCELLED']);
const MAX_RECONNECT_ATTEMPTS = 4;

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

/**
 * Live order state rendered directly inside Genie chat as well as order detail view.
 * Subscribes stably to (accessToken, order.id) — never disconnects/reconnects on
 * intermediate status transitions, retries transiently with bounded backoff, and
 * terminates cleanly on terminal status, unmount, conversation change, or sign-out.
 */
export function LiveOrderCard({ order }: { order: OrderDto }) {
  const { accessToken } = useAuth();
  const [tracked, setTracked] = useState<{ orderId: string; event: TrackingEvent } | null>(null);
  const [liveOrderId, setLiveOrderId] = useState<string | null>(null);
  const initialStatusRef = useRef<OrderStatus>(order.status);

  const event = tracked?.orderId === order.id ? tracked.event : null;
  const isLive = liveOrderId === order.id;
  const status = event?.status ?? order.status;

  useEffect(() => {
    initialStatusRef.current = order.status;
  }, [order.id, order.status]);

  useEffect(() => {
    if (!accessToken || TERMINAL_ORDER_STATUSES.has(initialStatusRef.current)) {
      return;
    }

    let active = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    let reachedTerminal = false;
    let currentController: AbortController | null = null;

    const connect = async () => {
      if (!active || reachedTerminal) return;
      const controller = new AbortController();
      currentController = controller;

      try {
        const response = await fetch(
          `${frontendEnv.apiBaseUrl}${COMMERCE_API_PATHS.orders}/${order.id}/events`,
          {
            headers: { Authorization: `Bearer ${accessToken}`, Accept: 'text/event-stream' },
            signal: controller.signal,
          },
        );
        if (!response.ok || !response.body) {
          throw new Error(`SSE unavailable (${response.status})`);
        }
        if (active) {
          setLiveOrderId(order.id);
          attempts = 0;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (active && !reachedTerminal) {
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
              if (active) {
                setTracked({ orderId: order.id, event: next });
                if (TERMINAL_ORDER_STATUSES.has(next.status)) {
                  reachedTerminal = true;
                  setLiveOrderId(null);
                  controller.abort();
                  return;
                }
              }
            } catch {
              // Ignore a malformed frame and retain the last verified state.
            }
          }
        }
      } catch {
        // Handled below via bounded reconnect backoff unless aborted or terminal.
      } finally {
        if (currentController === controller) {
          currentController = null;
        }
      }

      if (active && !reachedTerminal && attempts < MAX_RECONNECT_ATTEMPTS) {
        setLiveOrderId(null);
        const delayMs = Math.min(8000, 1000 * 2 ** attempts);
        attempts += 1;
        reconnectTimer = setTimeout(() => {
          void connect();
        }, delayMs);
      } else if (active) {
        setLiveOrderId(null);
      }
    };

    void connect();

    return () => {
      active = false;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
      }
      currentController?.abort();
    };
  }, [accessToken, order.id]);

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
            {isLive ? ' · live' : ''}
            {event?.is_simulated ? ' · simulated' : ' · simulated lifecycle'}
          </p>
        </div>
      </div>
      <Badge variant={statusVariant(status)}>{statusLabel(status)}</Badge>
    </Link>
  );
}
