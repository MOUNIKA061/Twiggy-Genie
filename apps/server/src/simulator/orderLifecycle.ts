import type { OrderStatus } from '@twiggy/shared';

export type OrderLifecycleMode = 'demo' | 'normal';

export interface OrderLifecycleOptions {
  mode?: OrderLifecycleMode;
  timeMultiplier?: number;
  estimatedDeliveryMinutes?: number;
}

/**
 * Deterministic, restart-safe demo lifecycle schedule (elapsed seconds since created_at).
 * Preserves existing 0 / 30 / 90 / 180 / 300s baseline for backwards compatibility.
 */
const DEMO_STAGES: ReadonlyArray<{ status: OrderStatus; minElapsedSeconds: number }> = [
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

function resolveStageThresholdsSeconds(options: OrderLifecycleOptions = {}): ReadonlyArray<{
  status: OrderStatus;
  minElapsedSeconds: number;
}> {
  const multiplier = Math.max(1, options.timeMultiplier ?? 1);

  if (
    options.mode === 'normal' &&
    options.estimatedDeliveryMinutes &&
    options.estimatedDeliveryMinutes > 0
  ) {
    const totalSec = options.estimatedDeliveryMinutes * 60;
    return [
      { status: 'PLACED', minElapsedSeconds: 0 },
      { status: 'ACCEPTED', minElapsedSeconds: Math.round((totalSec * 0.08) / multiplier) },
      { status: 'PREPARING', minElapsedSeconds: Math.round((totalSec * 0.2) / multiplier) },
      { status: 'OUT_FOR_DELIVERY', minElapsedSeconds: Math.round((totalSec * 0.6) / multiplier) },
      { status: 'DELIVERED', minElapsedSeconds: Math.round(totalSec / multiplier) },
    ];
  }

  return DEMO_STAGES.map((stage) => ({
    status: stage.status,
    minElapsedSeconds: stage.minElapsedSeconds / multiplier,
  }));
}

export function computeTargetSimulatedStatus(
  createdAtIso: string,
  now: Date = new Date(),
  options: OrderLifecycleOptions = {},
): OrderStatus {
  const createdMs = new Date(createdAtIso).getTime();
  const elapsedSeconds = Math.max(0, (now.getTime() - createdMs) / 1000);
  const stages = resolveStageThresholdsSeconds(options);

  let target: OrderStatus = 'PLACED';
  for (const stage of stages) {
    if (elapsedSeconds >= stage.minElapsedSeconds) {
      target = stage.status;
    }
  }
  return target;
}

/**
 * Computes remaining estimated delivery minutes deterministically from persisted
 * created_at and estimated_delivery_minutes (0 for terminal orders).
 */
export function computeRemainingEtaMinutes(
  status: OrderStatus,
  createdAtIso: string,
  estimatedDeliveryMinutes: number,
  now: Date = new Date(),
  options: OrderLifecycleOptions = {},
): number {
  if (TERMINAL_STATUSES.has(status)) return 0;

  const stages = resolveStageThresholdsSeconds(options);
  const deliveredThreshold = stages[stages.length - 1]?.minElapsedSeconds ?? 300;
  const elapsedSeconds = Math.max(0, (now.getTime() - new Date(createdAtIso).getTime()) / 1000);
  const fractionRemaining = Math.max(
    0,
    Math.min(1, 1 - elapsedSeconds / Math.max(1, deliveredThreshold)),
  );
  return Math.max(1, Math.ceil(estimatedDeliveryMinutes * fractionRemaining));
}

/**
 * Returns the ordered sequence of valid step-by-step forward transitions from
 * currentStatus up to the target simulated status. Terminal states return [].
 */
export function getPendingOrderTransitions(
  currentStatus: OrderStatus,
  createdAtIso: string,
  now: Date = new Date(),
  options: OrderLifecycleOptions = {},
): OrderStatus[] {
  if (TERMINAL_STATUSES.has(currentStatus)) {
    return [];
  }

  const targetStatus = computeTargetSimulatedStatus(createdAtIso, now, options);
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

export function isActiveOrderStatus(status: OrderStatus): boolean {
  return !TERMINAL_STATUSES.has(status);
}
