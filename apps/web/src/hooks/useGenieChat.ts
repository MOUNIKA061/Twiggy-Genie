import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  classifyApprovalUtterance,
  type ApprovalAction,
  type ConversationMessage,
  type GenieApprovalPreview,
  type GenieRecommendationItem,
  type GenieToolTraceItem,
  type GenieTurnMetrics,
  type OrderDto,
} from '@twiggy/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext.js';
import {
  approveConversationOrderApi,
  deleteConversationApi,
  fetchConversationDetail,
  fetchConversations,
  streamGenieChat,
} from '../lib/genieApi.js';
import { queryKeys } from '../lib/queryKeys.js';

export interface GenieChatItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolTrace?: GenieToolTraceItem[];
  recommendations?: GenieRecommendationItem[];
  preferenceAlert?: string;
  orders?: OrderDto[];
  fallbackNotice?: string;
  metrics?: GenieTurnMetrics;
  order?: OrderDto;
  isStreaming?: boolean;
}

export interface GenieSendResult {
  conversationId?: string | undefined;
  assistantText: string;
  recommendations: GenieRecommendationItem[];
  preferenceAlert?: string | undefined;
  orders: OrderDto[];
  pendingApproval: GenieApprovalPreview | null;
  error?: { code?: string; message: string } | undefined;
}

function hydrateMessage(m: ConversationMessage): GenieChatItem {
  const meta = m.metadata ?? {};
  return {
    id: m.id,
    role: m.role === 'user' ? 'user' : 'assistant',
    content: m.content,
    ...(Array.isArray(meta.tool_trace)
      ? { toolTrace: meta.tool_trace as GenieToolTraceItem[] }
      : {}),
    ...(Array.isArray(meta.recommendations)
      ? { recommendations: meta.recommendations as GenieRecommendationItem[] }
      : {}),
    ...(meta.pending_preference_conflict &&
    typeof meta.pending_preference_conflict === 'object' &&
    typeof (meta.pending_preference_conflict as { prompt?: unknown }).prompt === 'string'
      ? {
          preferenceAlert: String((meta.pending_preference_conflict as { prompt: string }).prompt),
        }
      : {}),
    ...(meta.metrics && typeof meta.metrics === 'object'
      ? { metrics: meta.metrics as GenieTurnMetrics }
      : {}),
  };
}

export interface UseGenieChatOptions {
  /** Called once when a new conversation is created on the server so the URL updates cleanly. */
  onConversationCreated?: (conversationId: string) => void;
  /** Optional callbacks invoked during live SSE turns (used by Genie Live voice mode). */
  onTurnProgress?: (message: string) => void;
}

/**
 * Authoritative React hook for Twiggy Genie conversations:
 * - Route conversationId (`initialConversationId`) is the source of truth when switching or refreshing.
 * - Derives resting messages directly from TanStack Query cache (no stale useEffect hydration bugs!).
 * - Uses monotonic sessionEpochRef so late SSE events from a previous chat can never leak into a new chat.
 * - Deduplicates rapid identical submissions on frontend AND sends turn_id for backend idempotency.
 */
export function useGenieChat(initialConversationId?: string, options: UseGenieChatOptions = {}) {
  const { user, accessToken } = useAuth();
  const userId = user?.id ?? '';
  const queryClient = useQueryClient();

  const [createdConversationId, setCreatedConversationId] = useState<string | undefined>(undefined);
  const activeConversationId = initialConversationId ?? createdConversationId;

  // Live optimistic/streaming overlay scoped strictly to the conversation ID it belongs to.
  const [liveOverlay, setLiveOverlay] = useState<{
    conversationKey: string;
    messages: GenieChatItem[];
  } | null>(null);
  const [pendingApprovalOverride, setPendingApprovalOverride] = useState<{
    conversationKey: string;
    preview: GenieApprovalPreview | null;
  } | null>(null);

  const [isStreaming, setIsStreaming] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [isApproving, setIsApproving] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [latestOrder, setLatestOrder] = useState<OrderDto | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const sessionEpochRef = useRef(0);
  const prevRouteIdRef = useRef<string | undefined>(initialConversationId);
  const lastSubmissionRef = useRef<{ text: string; atMs: number } | null>(null);
  const onConversationCreatedRef = useRef(options.onConversationCreated);
  const onTurnProgressRef = useRef(options.onTurnProgress);
  const submitApprovalRef = useRef<
    (
      confirmationId: string,
      action: ApprovalAction,
    ) => Promise<{ order?: OrderDto; error?: string }>
  >(async () => ({}));

  useEffect(() => {
    onConversationCreatedRef.current = options.onConversationCreated;
    onTurnProgressRef.current = options.onTurnProgress;
  });

  // Cancel any in-flight stream when route conversationId changes (external navigation / back-forward).
  useEffect(() => {
    if (prevRouteIdRef.current !== initialConversationId) {
      // Only abort if the URL wasn't just updated to the newly created conversation we're actively streaming.
      if (initialConversationId !== createdConversationId) {
        sessionEpochRef.current += 1;
        abortRef.current?.abort();
        abortRef.current = null;
        inFlightRef.current = false;
      }
      prevRouteIdRef.current = initialConversationId;
    }
  }, [initialConversationId, createdConversationId]);

  useEffect(() => {
    return () => {
      sessionEpochRef.current += 1;
      abortRef.current?.abort();
    };
  }, [userId]);

  const conversationsQuery = useQuery({
    queryKey: queryKeys.conversations(userId),
    queryFn: () => fetchConversations(accessToken ?? ''),
    enabled: Boolean(accessToken && userId),
    staleTime: 15_000,
  });

  const conversationQuery = useQuery({
    queryKey: queryKeys.conversation(userId, activeConversationId ?? ''),
    queryFn: () => fetchConversationDetail(accessToken ?? '', activeConversationId ?? ''),
    enabled: Boolean(accessToken && userId && activeConversationId && !isStreaming),
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const currentKey = activeConversationId ?? 'new';

  const messages = useMemo<GenieChatItem[]>(() => {
    if (liveOverlay && liveOverlay.conversationKey === currentKey) {
      return liveOverlay.messages;
    }
    if (
      activeConversationId &&
      conversationQuery.data &&
      conversationQuery.data.conversation.id === activeConversationId
    ) {
      return conversationQuery.data.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map(hydrateMessage);
    }
    return [];
  }, [liveOverlay, currentKey, activeConversationId, conversationQuery.data]);

  const pendingApproval = useMemo<GenieApprovalPreview | null>(() => {
    if (pendingApprovalOverride && pendingApprovalOverride.conversationKey === currentKey) {
      return pendingApprovalOverride.preview;
    }
    if (
      activeConversationId &&
      conversationQuery.data &&
      conversationQuery.data.conversation.id === activeConversationId
    ) {
      return conversationQuery.data.pending_approval;
    }
    return null;
  }, [pendingApprovalOverride, currentKey, activeConversationId, conversationQuery.data]);

  const updateMessages = useCallback(
    (targetKey: string, updater: (prev: GenieChatItem[]) => GenieChatItem[]) => {
      setLiveOverlay((prev) => {
        const base =
          prev && prev.conversationKey === targetKey
            ? prev.messages
            : targetKey !== 'new' &&
                conversationQuery.data &&
                conversationQuery.data.conversation.id === targetKey
              ? conversationQuery.data.messages
                  .filter((m) => m.role === 'user' || m.role === 'assistant')
                  .map(hydrateMessage)
              : [];
        return { conversationKey: targetKey, messages: updater(base) };
      });
    },
    [conversationQuery.data],
  );

  const startNewChat = useCallback(() => {
    sessionEpochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = false;
    lastSubmissionRef.current = null;
    setCreatedConversationId(undefined);
    setLiveOverlay(null);
    setPendingApprovalOverride(null);
    setIsStreaming(false);
    setProgressText(null);
    setLatestOrder(null);
    setError(null);
  }, []);

  const selectConversation = useCallback(
    (id: string) => {
      if (id === activeConversationId) return;
      sessionEpochRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      inFlightRef.current = false;
      setCreatedConversationId(undefined);
      setLiveOverlay(null);
      setPendingApprovalOverride(null);
      setIsStreaming(false);
      setProgressText(null);
      setLatestOrder(null);
      setError(null);
    },
    [activeConversationId],
  );

  const stopGeneration = useCallback(() => {
    sessionEpochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = false;
    setIsStreaming(false);
    setProgressText(null);
    setLiveOverlay((prev) =>
      prev
        ? {
            ...prev,
            messages: prev.messages.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)),
          }
        : prev,
    );
  }, []);

  const sendMessage = useCallback(
    async (rawText: string, sendOpts?: { turnId?: string }): Promise<GenieSendResult | null> => {
      const trimmed = rawText.trim();
      if (!trimmed || !accessToken || !userId || inFlightRef.current) return null;

      const nowMs = Date.now();
      if (
        lastSubmissionRef.current &&
        lastSubmissionRef.current.text === trimmed.toLowerCase() &&
        nowMs - lastSubmissionRef.current.atMs < 1500
      ) {
        return null;
      }
      lastSubmissionRef.current = { text: trimmed.toLowerCase(), atMs: nowMs };

      // Single shared confirmation interceptor for BOTH text chat and Genie Live voice mode:
      // typing "Yes, confirm my order" while a valid preview is active executes checkout ONCE
      // via the trusted approval endpoint instead of asking the LLM (which would re-preview!).
      if (pendingApproval && activeConversationId && !isApproving) {
        const decision = classifyApprovalUtterance(trimmed);
        if (decision === 'confirm') {
          if (
            pendingApproval.requires_high_value_approval &&
            !pendingApproval.high_value_approved
          ) {
            setError({
              code: 'HIGH_VALUE_APPROVAL_REQUIRED',
              message: `Order exceeds ₹${pendingApproval.high_value_threshold_inr}. Please click Step 1: Approve High-Value Order first.`,
            });
            return null;
          }
          const approved = await submitApprovalRef.current(
            pendingApproval.confirmation_id,
            'confirm_order',
          );
          return {
            conversationId: activeConversationId,
            assistantText: approved.order
              ? `Order placed from ${approved.order.restaurant_name ?? 'restaurant'} for ₹${approved.order.total_inr}.`
              : (approved.error ?? 'Order confirmation failed.'),
            recommendations: [],
            orders: approved.order ? [approved.order] : [],
            pendingApproval: null,
            ...(approved.error ? { error: { message: approved.error } } : {}),
          };
        }
        if (decision === 'decline') {
          await submitApprovalRef.current(pendingApproval.confirmation_id, 'decline_order');
          return {
            conversationId: activeConversationId,
            assistantText: 'Okay, I declined that order preview. Your cart is unchanged.',
            recommendations: [],
            orders: [],
            pendingApproval: null,
          };
        }
      }

      const turnEpoch = sessionEpochRef.current;
      const turnId = sendOpts?.turnId ?? crypto.randomUUID();
      let streamKey = activeConversationId ?? 'new';
      inFlightRef.current = true;
      setIsStreaming(true);
      setError(null);

      const userTempId = `u-${crypto.randomUUID()}`;
      const assistantTempId = `a-${crypto.randomUUID()}`;
      const controller = new AbortController();
      abortRef.current = controller;

      const resultAccum: GenieSendResult = {
        conversationId: activeConversationId,
        assistantText: '',
        recommendations: [],
        orders: [],
        pendingApproval: null,
      };

      const baseMessages = messages;
      setLiveOverlay({
        conversationKey: streamKey,
        messages: [
          ...baseMessages,
          { id: userTempId, role: 'user', content: trimmed },
          { id: assistantTempId, role: 'assistant', content: '', toolTrace: [], isStreaming: true },
        ],
      });

      try {
        await streamGenieChat({
          accessToken,
          message: trimmed,
          turnId,
          ...(activeConversationId ? { conversationId: activeConversationId } : {}),
          signal: controller.signal,
          onEvent: (event) => {
            if (sessionEpochRef.current !== turnEpoch) return;

            switch (event.type) {
              case 'conversation': {
                const wasNew = !activeConversationId && streamKey === 'new';
                resultAccum.conversationId = event.conversationId;
                if (wasNew) {
                  streamKey = event.conversationId;
                  setCreatedConversationId(event.conversationId);
                  setLiveOverlay((prev) =>
                    prev ? { ...prev, conversationKey: event.conversationId } : prev,
                  );
                  onConversationCreatedRef.current?.(event.conversationId);
                }
                void queryClient.invalidateQueries({ queryKey: queryKeys.conversations(userId) });
                break;
              }

              case 'progress':
                setProgressText(event.message);
                onTurnProgressRef.current?.(event.message);
                break;

              case 'provider_fallback':
                updateMessages(streamKey, (prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId
                      ? {
                          ...m,
                          fallbackNotice: `Switched from ${event.from} to ${event.to} (${event.model})`,
                        }
                      : m,
                  ),
                );
                break;

              case 'order_list':
                resultAccum.orders = event.orders;
                updateMessages(streamKey, (prev) =>
                  prev.map((m) => (m.id === assistantTempId ? { ...m, orders: event.orders } : m)),
                );
                break;

              case 'text_delta':
                resultAccum.assistantText += event.delta;
                updateMessages(streamKey, (prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId ? { ...m, content: m.content + event.delta } : m,
                  ),
                );
                break;

              case 'tool_start':
                updateMessages(streamKey, (prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId
                      ? {
                          ...m,
                          toolTrace: [
                            ...(m.toolTrace ?? []),
                            {
                              call_id: event.callId,
                              tool_name: event.toolName,
                              label: event.label,
                              status: 'running',
                              ...(event.args ? { args_preview: event.args } : {}),
                            },
                          ],
                        }
                      : m,
                  ),
                );
                break;

              case 'tool_result':
                updateMessages(streamKey, (prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId
                      ? {
                          ...m,
                          toolTrace: (m.toolTrace ?? []).map((t) =>
                            t.call_id === event.callId
                              ? {
                                  ...t,
                                  status: event.ok ? 'completed' : 'failed',
                                  duration_ms: event.durationMs,
                                  summary: event.summary,
                                  ...(event.errorCode ? { error_code: event.errorCode } : {}),
                                }
                              : t,
                          ),
                        }
                      : m,
                  ),
                );
                break;

              case 'recommendations':
                resultAccum.recommendations = event.items;
                updateMessages(streamKey, (prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId ? { ...m, recommendations: event.items } : m,
                  ),
                );
                break;

              case 'preference_alert':
                resultAccum.preferenceAlert = event.message;
                updateMessages(streamKey, (prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId ? { ...m, preferenceAlert: event.message } : m,
                  ),
                );
                break;

              case 'cart_updated':
                queryClient.setQueryData(queryKeys.cart(userId), event.cart);
                setPendingApprovalOverride({ conversationKey: streamKey, preview: null });
                resultAccum.pendingApproval = null;
                break;

              case 'approval_required':
                setPendingApprovalOverride({ conversationKey: streamKey, preview: event.preview });
                resultAccum.pendingApproval = event.preview;
                break;

              case 'order_result':
                setLatestOrder(event.order);
                setPendingApprovalOverride({ conversationKey: streamKey, preview: null });
                resultAccum.pendingApproval = null;
                void queryClient.invalidateQueries({ queryKey: queryKeys.cart(userId) });
                void queryClient.invalidateQueries({ queryKey: queryKeys.orders(userId) });
                break;

              case 'error':
                resultAccum.error = { code: event.code, message: event.message };
                setError({ code: event.code, message: event.message });
                break;

              case 'done':
                updateMessages(streamKey, (prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId
                      ? { ...m, id: event.messageId, isStreaming: false, metrics: event.metrics }
                      : m,
                  ),
                );
                void queryClient.invalidateQueries({ queryKey: queryKeys.conversations(userId) });
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.conversation(userId, event.conversationId),
                });
                break;
            }
          },
        });
        return sessionEpochRef.current === turnEpoch ? resultAccum : null;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return null;
        if (sessionEpochRef.current !== turnEpoch) return null;
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code)
            : undefined;
        const message = err instanceof Error ? err.message : 'Failed to send message.';
        resultAccum.error = { ...(code ? { code } : {}), message };
        setError({ ...(code ? { code } : {}), message });
        updateMessages(streamKey, (prev) =>
          prev.filter((m) => m.id !== assistantTempId || m.content.trim().length > 0),
        );
        return resultAccum;
      } finally {
        if (sessionEpochRef.current === turnEpoch) {
          inFlightRef.current = false;
          abortRef.current = null;
          setIsStreaming(false);
          setProgressText(null);
          updateMessages(streamKey, (prev) =>
            prev.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)),
          );
        }
      }
    },
    [
      accessToken,
      userId,
      activeConversationId,
      messages,
      pendingApproval,
      isApproving,
      queryClient,
      updateMessages,
    ],
  );

  const submitApproval = useCallback(
    async (
      confirmationId: string,
      action: ApprovalAction,
    ): Promise<{ order?: OrderDto; error?: string }> => {
      if (!accessToken || !userId || !activeConversationId || isApproving) return {};
      const key = activeConversationId;
      setIsApproving(true);
      setError(null);
      try {
        const res = await approveConversationOrderApi(accessToken, activeConversationId, {
          confirmation_id: confirmationId,
          action,
        });

        if (action === 'decline_order') {
          setPendingApprovalOverride({ conversationKey: key, preview: null });
          updateMessages(key, (prev) => [
            ...prev,
            {
              id: `sys-${crypto.randomUUID()}`,
              role: 'assistant',
              content: 'Okay, I cancelled that order preview. Your items are still in your cart.',
            },
          ]);
          return {};
        }
        if (action === 'approve_high_value' && res.high_value_approved) {
          setPendingApprovalOverride((prev) =>
            prev?.preview
              ? {
                  conversationKey: key,
                  preview: {
                    ...prev.preview,
                    high_value_approved: true,
                    state: 'AWAITING_APPROVAL',
                    warnings: [],
                  },
                }
              : null,
          );
          return {};
        }
        if (action === 'confirm_order' && res.order) {
          const placedOrder = res.order;
          setPendingApprovalOverride({ conversationKey: key, preview: null });
          setLatestOrder(placedOrder);
          updateMessages(key, (prev) => [
            ...prev,
            {
              id: `ord-${placedOrder.id}`,
              role: 'assistant',
              content: `Order placed! #${placedOrder.id.slice(0, 8)} from ${placedOrder.restaurant_name ?? 'restaurant'} (₹${placedOrder.total_inr}, est. ~${placedOrder.estimated_delivery_minutes} mins).`,
              order: placedOrder,
            },
          ]);
          void queryClient.invalidateQueries({ queryKey: queryKeys.cart(userId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.orders(userId) });
          void queryClient.invalidateQueries({
            queryKey: queryKeys.conversation(userId, activeConversationId),
          });
          return { order: placedOrder };
        }
        return {};
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Approval action failed.';
        setError({ message });
        return { error: message };
      } finally {
        setIsApproving(false);
      }
    },
    [accessToken, userId, activeConversationId, isApproving, queryClient, updateMessages],
  );

  useEffect(() => {
    submitApprovalRef.current = submitApproval;
  }, [submitApproval]);

  const deleteConversation = useCallback(
    async (conversationId: string) => {
      if (!accessToken || !userId) return;
      await deleteConversationApi(accessToken, conversationId);
      queryClient.removeQueries({ queryKey: queryKeys.conversation(userId, conversationId) });
      if (activeConversationId === conversationId) {
        startNewChat();
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations(userId) });
    },
    [accessToken, userId, activeConversationId, startNewChat, queryClient],
  );

  return {
    conversations: conversationsQuery.data?.conversations ?? [],
    isLoadingConversations: conversationsQuery.isPending,
    isLoadingMessages:
      Boolean(activeConversationId) &&
      conversationQuery.isLoading &&
      !(liveOverlay && liveOverlay.conversationKey === currentKey),
    activeConversationId,
    messages,
    pendingApproval,
    latestOrder,
    isStreaming,
    progressText,
    isApproving,
    error,
    clearError: () => setError(null),
    selectConversation,
    startNewChat,
    sendMessage,
    stopGeneration,
    submitApproval,
    deleteConversation,
  };
}
