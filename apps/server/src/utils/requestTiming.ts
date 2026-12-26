import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

export interface RequestTimingStore {
  startMs: number;
  operation?: string;
  authDurationMs: number;
  guardrailDurationMs: number;
  dbRequestCount: number;
  dbDurationMs: number;
  checkoutRpcDurationMs: number;
}

const timingStorage = new AsyncLocalStorage<RequestTimingStore>();

export function runWithRequestTiming<T>(fn: () => T): { store: RequestTimingStore; result: T } {
  const store: RequestTimingStore = {
    startMs: performance.now(),
    authDurationMs: 0,
    guardrailDurationMs: 0,
    dbRequestCount: 0,
    dbDurationMs: 0,
    checkoutRpcDurationMs: 0,
  };
  const result = timingStorage.run(store, fn);
  return { store, result };
}

export function getCurrentTiming(): RequestTimingStore | undefined {
  return timingStorage.getStore();
}

export function setTimingOperation(operation: string): void {
  const store = timingStorage.getStore();
  if (store) store.operation = operation;
}

export async function measureDbCall<T>(fn: () => PromiseLike<T>): Promise<T> {
  const store = timingStorage.getStore();
  if (!store) {
    return fn();
  }
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    store.dbRequestCount += 1;
    store.dbDurationMs += performance.now() - t0;
  }
}

export async function measureAuthCall<T>(fn: () => PromiseLike<T>): Promise<T> {
  const store = timingStorage.getStore();
  if (!store) {
    return fn();
  }
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    store.authDurationMs += performance.now() - t0;
  }
}

export function recordGuardrailDuration(durationMs: number): void {
  const store = timingStorage.getStore();
  if (store) store.guardrailDurationMs += durationMs;
}

export function recordCheckoutRpcDuration(durationMs: number): void {
  const store = timingStorage.getStore();
  if (store) {
    store.checkoutRpcDurationMs += durationMs;
    store.dbRequestCount += 1;
    store.dbDurationMs += durationMs;
  }
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

export function getTimingSnapshot(store: RequestTimingStore) {
  return {
    operation: store.operation,
    durationMs: roundMs(performance.now() - store.startMs),
    authDurationMs: roundMs(store.authDurationMs),
    guardrailDurationMs: roundMs(store.guardrailDurationMs),
    dbRequestCount: store.dbRequestCount,
    dbDurationMs: roundMs(store.dbDurationMs),
    checkoutRpcDurationMs: roundMs(store.checkoutRpcDurationMs),
  };
}

export function formatServerTimingHeader(store: RequestTimingStore): string {
  const snap = getTimingSnapshot(store);
  const parts = [`total;dur=${snap.durationMs}`];
  if (snap.authDurationMs > 0) parts.push(`auth;dur=${snap.authDurationMs}`);
  if (snap.dbRequestCount > 0) {
    parts.push(`db;dur=${snap.dbDurationMs};desc="${snap.dbRequestCount} queries"`);
  }
  if (snap.guardrailDurationMs > 0) parts.push(`guardrails;dur=${snap.guardrailDurationMs}`);
  if (snap.checkoutRpcDurationMs > 0) parts.push(`rpc;dur=${snap.checkoutRpcDurationMs}`);
  return parts.join(', ');
}
