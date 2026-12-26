import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CartDto, DishDto, RestaurantDto } from '@twiggy/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext.js';
import { ApiClientError } from '../lib/api.js';
import {
  applyOptimisticAdd,
  applyOptimisticRemove,
  applyOptimisticUpdateQty,
  checkPreliminaryDishSafety,
  createEmptyCartDto,
  createSerializedQueue,
} from '../lib/cartOptimistic.js';
import {
  addCartItemApi,
  clearCartApi,
  fetchCart,
  removeCartItemApi,
  updateCartItemApi,
} from '../lib/commerceApi.js';
import { CART_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

interface CartOperationState {
  pendingCount: number;
  pendingDishIds: ReadonlySet<string>;
  mutationEpoch: number;
  error: string | null;
}

const moduleQueue = createSerializedQueue();

/**
 * Shared responsive cart hook backed by TanStack Query.
 *
 * Guarantees:
 * - Immediate optimistic updates using local dish/restaurant metadata.
 * - Preliminary client-side guardrail check before optimistic insert.
 * - Strictly serialized FIFO server requests (prevents out-of-order overwrites).
 * - Reconciles directly with authoritative server CartDto (no redundant GET /api/cart).
 * - Rolls back to the last authoritative server snapshot on failure.
 * - Exposes isCartSyncing and mutationEpoch so checkout preview is immediately invalidated
 *   and order placement is blocked while mutations are in flight.
 */
export function useCart() {
  const { user, accessToken, profile } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id ?? '';
  const cartKey = queryKeys.cart(userId);

  const [opState, setOpState] = useState<CartOperationState>({
    pendingCount: 0,
    pendingDishIds: new Set(),
    mutationEpoch: 0,
    error: null,
  });

  // Track authoritative server state separately from optimistic overlay so rollback is exact.
  const serverSnapshotRef = useRef<CartDto | undefined>(undefined);
  const inFlightCountRef = useRef(0);
  const pendingDishCounterRef = useRef<Map<string, number>>(new Map());
  const activeUserIdRef = useRef(userId);

  useEffect(() => {
    if (activeUserIdRef.current !== userId) {
      activeUserIdRef.current = userId;
      serverSnapshotRef.current = undefined;
      inFlightCountRef.current = 0;
      pendingDishCounterRef.current.clear();
      setOpState({
        pendingCount: 0,
        pendingDishIds: new Set(),
        mutationEpoch: 0,
        error: null,
      });
    }
  }, [userId]);

  const cartQuery = useQuery({
    queryKey: cartKey,
    queryFn: async () => {
      const data = await fetchCart(accessToken ?? '');
      // Only update authoritative snapshot if no newer mutation is mid-flight.
      if (inFlightCountRef.current === 0) {
        serverSnapshotRef.current = data;
      }
      return data;
    },
    enabled: Boolean(accessToken && userId),
    staleTime: CART_STALE_TIME_MS,
  });

  const beginOp = useCallback((dishId?: string) => {
    inFlightCountRef.current += 1;
    if (dishId) {
      pendingDishCounterRef.current.set(
        dishId,
        (pendingDishCounterRef.current.get(dishId) ?? 0) + 1,
      );
    }
    setOpState((prev) => ({
      pendingCount: inFlightCountRef.current,
      pendingDishIds: new Set(pendingDishCounterRef.current.keys()),
      mutationEpoch: prev.mutationEpoch + 1,
      error: null,
    }));
  }, []);

  const endOp = useCallback((dishId?: string, errorMsg?: string | null) => {
    inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
    if (dishId) {
      const next = (pendingDishCounterRef.current.get(dishId) ?? 1) - 1;
      if (next <= 0) pendingDishCounterRef.current.delete(dishId);
      else pendingDishCounterRef.current.set(dishId, next);
    }
    setOpState((prev) => ({
      pendingCount: inFlightCountRef.current,
      pendingDishIds: new Set(pendingDishCounterRef.current.keys()),
      mutationEpoch: prev.mutationEpoch,
      error: errorMsg !== undefined ? errorMsg : prev.error,
    }));
  }, []);

  const clearError = useCallback(() => {
    setOpState((prev) => (prev.error ? { ...prev, error: null } : prev));
  }, []);

  const setAuthoritativeCart = useCallback(
    (data: CartDto) => {
      serverSnapshotRef.current = data;
      queryClient.setQueryData(cartKey, data);
    },
    [queryClient, cartKey],
  );

  const rollbackToAuthoritative = useCallback(() => {
    if (serverSnapshotRef.current) {
      queryClient.setQueryData(cartKey, serverSnapshotRef.current);
    } else {
      void queryClient.invalidateQueries({ queryKey: cartKey });
    }
  }, [queryClient, cartKey]);

  const runQueuedMutation = useCallback(
    async (
      dishId: string | undefined,
      optimisticUpdate: () => void,
      networkTask: () => Promise<CartDto>,
      onConflict?: () => void,
    ): Promise<{ ok: boolean; conflict?: boolean; error?: string }> => {
      if (!accessToken || !userId) {
        return { ok: false, error: 'Please sign in to modify your cart.' };
      }

      const currentCache = queryClient.getQueryData<CartDto>(cartKey);
      if (inFlightCountRef.current === 0 && currentCache) {
        serverSnapshotRef.current = currentCache;
      }

      await queryClient.cancelQueries({ queryKey: cartKey });
      optimisticUpdate();
      beginOp(dishId);

      try {
        const result = await moduleQueue.enqueue(async () => networkTask());
        if (activeUserIdRef.current === userId) {
          serverSnapshotRef.current = result;
          // Keep optimistic display if another mutation is already queued behind this one.
          if (inFlightCountRef.current <= 1) {
            queryClient.setQueryData(cartKey, result);
          }
        }
        endOp(dishId, null);
        return { ok: true };
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'CART_RESTAURANT_CONFLICT') {
          rollbackToAuthoritative();
          endOp(dishId, null);
          onConflict?.();
          return { ok: false, conflict: true };
        }
        const message = err instanceof Error ? err.message : 'Cart update failed.';
        rollbackToAuthoritative();
        endOp(dishId, message);
        return { ok: false, error: message };
      }
    },
    [accessToken, userId, queryClient, cartKey, beginOp, endOp, rollbackToAuthoritative],
  );

  const addDish = useCallback(
    async (
      dish: DishDto,
      restaurant: RestaurantDto,
      quantity = 1,
      options?: { replaceCart?: boolean; onRestaurantConflict?: () => void },
    ) => {
      const safety = checkPreliminaryDishSafety(dish, restaurant, profile);
      if (!safety.allowed) {
        const message = safety.message ?? 'This dish cannot be added to your cart.';
        setOpState((prev) => ({ ...prev, error: message }));
        return { ok: false, error: message };
      }

      const current = queryClient.getQueryData<CartDto>(cartKey);
      const preview = applyOptimisticAdd(
        current,
        dish,
        restaurant,
        quantity,
        options?.replaceCart ?? false,
      );
      if (preview.conflict) {
        options?.onRestaurantConflict?.();
        return { ok: false, conflict: true };
      }

      return runQueuedMutation(
        dish.id,
        () => queryClient.setQueryData(cartKey, preview.cart),
        () =>
          addCartItemApi(accessToken ?? '', {
            dish_id: dish.id,
            quantity,
            ...(options?.replaceCart ? { replace_cart: true } : {}),
          }),
        options?.onRestaurantConflict,
      );
    },
    [profile, queryClient, cartKey, runQueuedMutation, accessToken],
  );

  const updateQuantity = useCallback(
    async (dishId: string, quantity: number) => {
      const current = queryClient.getQueryData<CartDto>(cartKey);
      return runQueuedMutation(
        dishId,
        () =>
          queryClient.setQueryData(cartKey, applyOptimisticUpdateQty(current, dishId, quantity)),
        () => updateCartItemApi(accessToken ?? '', dishId, quantity),
      );
    },
    [queryClient, cartKey, runQueuedMutation, accessToken],
  );

  const removeDish = useCallback(
    async (dishId: string) => {
      const current = queryClient.getQueryData<CartDto>(cartKey);
      return runQueuedMutation(
        dishId,
        () => queryClient.setQueryData(cartKey, applyOptimisticRemove(current, dishId)),
        () => removeCartItemApi(accessToken ?? '', dishId),
      );
    },
    [queryClient, cartKey, runQueuedMutation, accessToken],
  );

  const clearCart = useCallback(async () => {
    return runQueuedMutation(
      undefined,
      () => queryClient.setQueryData(cartKey, createEmptyCartDto()),
      () => clearCartApi(accessToken ?? ''),
    );
  }, [queryClient, cartKey, runQueuedMutation, accessToken]);

  return {
    cart: cartQuery.data,
    isLoading: cartQuery.isPending,
    isFetching: cartQuery.isFetching,
    isError: cartQuery.isError,
    queryError: cartQuery.error,
    isCartSyncing: opState.pendingCount > 0,
    pendingDishIds: opState.pendingDishIds,
    mutationEpoch: opState.mutationEpoch,
    actionError: opState.error,
    clearError,
    addDish,
    updateQuantity,
    removeDish,
    clearCart,
    setAuthoritativeCart,
  };
}
