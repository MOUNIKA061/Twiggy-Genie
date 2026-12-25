import type { OrderStatus } from '@twiggy/shared';

/**
 * Deterministic, restart-safe order lifecycle schedule (elapsed seconds since created_at).
 * No in-memory timers are required: state is derived from persisted created_at and stepped
 * forward through PostgreSQL's enforce_order_status_transition() trigger.
 */
const LIFECYCLE_STAGES: ReadonlyArray<{ status: OrderStatus; minElapsedSeconds: number }> = [
  { status: 'PLACED', minElapsedSeconds: 0 },
  { status: 'ACCEPTED', minElapsedSeconds: 30 },
  { status: 'PREPARING', minElapsedSeconds: 90 },
  { status: 'OUT_FOR_DELIVERY', minElapsedSeconds: 180 },
  { status: 'DELIVERED', minElapsedSeconds: 300 },
];

const LINEAR_ORDER: ReadonlyArray<OrderStatus> = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set(['PLACED', 'ACCEPTED']);
export const TERMINAL_STATUSES: ReadonlySet<OrderStatus> = new Set(['DELIVERED', 'CANCELLED']);

export function computeTargetSimulatedStatus(
  createdAtIso: string,
  now: Date = new Date(),
): OrderStatus {
  const createdMs = new Date(createdAtIso).getTime();
  const elapsedSeconds = Math.max(0, (now.getTime() - createdMs) / 1000);

  let target: OrderStatus = 'PLACED';
  for (const stage of LIFECYCLE_STAGES) {
    if (elapsedSeconds >= stage.minElapsedSeconds) {
      target = stage.status;
    }
  }
  return target;
}

/**
 * Returns the ordered sequence of valid step-by-step forward transitions from
 * currentStatus up to the target simulated status. Terminal states return [].
 */
export function getPendingOrderTransitions(
  currentStatus: OrderStatus,
  createdAtIso: string,
  now: Date = new Date(),
): OrderStatus[] {
  if (TERMINAL_STATUSES.has(currentStatus)) {
    return [];
  }

  const targetStatus = computeTargetSimulatedStatus(createdAtIso, now);
  const currentIdx = LINEAR_ORDER.indexOf(currentStatus);
  const targetIdx = LINEAR_ORDER.indexOf(targetStatus);

  if (currentIdx === -1 || targetIdx === -1 || targetIdx <= currentIdx) {
    return [];
  }

  return LINEAR_ORDER.slice(currentIdx + 1, targetIdx + 1);
}

export function canCancelOrder(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.has(status);
}
