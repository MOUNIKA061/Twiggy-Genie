/**
 * Small, bounded, in-memory TTL cache with LRU eviction (zero Redis / external infra).
 *
 * Safety invariants:
 * - Bounded maxEntries prevents unbounded memory growth.
 * - Callers MUST include userId in keys for any user-scoped data (profile, cart).
 * - Never treat cached catalogue prices or availability as authoritative at checkout.
 */
export class BoundedTtlCache<V> {
  private readonly store = new Map<string, { value: V; expiresAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
  ) {}

  get(key: string, nowMs: number = Date.now()): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= nowMs) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency for simple LRU eviction.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, nowMs: number = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: nowMs + this.ttlMs });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

/**
 * Shared bounded caches (user-scoped keys for profiles, read-only discovery only for menus).
 * Invalidated on profile updates; never relied upon for checkout price/availability/safety.
 */
export const profileCache = new BoundedTtlCache<unknown>(30_000, 200);
export const discoveryMenuCache = new BoundedTtlCache<unknown>(30_000, 120);
export const discoveryRestaurantListCache = new BoundedTtlCache<unknown>(60_000, 20);

export function invalidateUserProfileCache(userId: string): void {
  profileCache.delete(`profile:${userId}`);
}

/**
 * Clears public read-only discovery caches immediately when catalogue prices,
 * availability, or restaurant metadata change.
 */
export function invalidateCatalogCaches(): void {
  discoveryMenuCache.clear();
  discoveryRestaurantListCache.clear();
}

/**
 * Coalesces identical concurrent read-only public catalogue requests so parallel
 * discovery calls never trigger duplicate DB queries (never used for private user state).
 */
const inFlightPublicRequests = new Map<string, Promise<unknown>>();

export async function withInFlightPublicDedup<T>(
  key: string,
  loader: () => Promise<T>,
): Promise<T> {
  const existing = inFlightPublicRequests.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = loader().finally(() => {
    if (inFlightPublicRequests.get(key) === promise) {
      inFlightPublicRequests.delete(key);
    }
  });
  inFlightPublicRequests.set(key, promise);
  return promise;
}
