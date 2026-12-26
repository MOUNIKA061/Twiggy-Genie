import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ApprovalAction,
  ConversationMessage,
  GenieApprovalPreview,
  GenieRecommendationItem,
  GenieToolTraceItem,
  GenieTurnMetrics,
  OrderDto,
} from '@twiggy/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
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
  metrics?: GenieTurnMetrics;
  order?: OrderDto;
  isStreaming?: boolean;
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
    ...(meta.metrics && typeof meta.metrics === 'object'
      ? { metrics: meta.metrics as GenieTurnMetrics }
      : {}),
  };
}

export function useGenieChat(initialConversationId?: string) {
  const { user, accessToken } = useAuth();
  const userId = user?.id ?? '';
  const queryClient = useQueryClient();

  const [activeConversationId, setActiveConversationId] = useState<string | undefined>(
    initialConversationId,
  );
  const [messages, setMessages] = useState<GenieChatItem[]>([]);
  const [pendingApproval, setPendingApproval] = useState<GenieApprovalPreview | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [latestOrder, setLatestOrder] = useState<OrderDto | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  const conversationsQuery = useQuery({
    queryKey: queryKeys.conversations(userId),
    queryFn: () => fetchConversations(accessToken ?? ''),
    enabled: Boolean(accessToken && userId),
    staleTime: 15_000,
  });

  useQuery({
    queryKey: queryKeys.conversation(userId, activeConversationId ?? ''),
    queryFn: async () => {
      const data = await fetchConversationDetail(accessToken ?? '', activeConversationId ?? '');
      if (!inFlightRef.current) {
        setMessages(
          data.messages
            .filter((m) => m.role === 'user' || m.role === 'assistant')
            .map(hydrateMessage),
        );
        setPendingApproval(data.pending_approval);
      }
      return data;
    },
    enabled: Boolean(accessToken && userId && activeConversationId && !isStreaming),
    staleTime: 5_000,
  });

  // Clear local state on sign-out or user switch.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, [userId]);

  const startNewChat = useCallback(() => {
    abortRef.current?.abort();
    inFlightRef.current = false;
    setIsStreaming(false);
    setActiveConversationId(undefined);
    setMessages([]);
    setPendingApproval(null);
    setLatestOrder(null);
    setError(null);
  }, []);

  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = false;
    setIsStreaming(false);
    setMessages((prev) => prev.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)));
  }, []);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || !accessToken || !userId || inFlightRef.current) return;

      inFlightRef.current = true;
      setIsStreaming(true);
      setError(null);

      const userTempId = `u-${crypto.randomUUID()}`;
      const assistantTempId = `a-${crypto.randomUUID()}`;
      const controller = new AbortController();
      abortRef.current = controller;

      setMessages((prev) => [
        ...prev,
        { id: userTempId, role: 'user', content: trimmed },
        { id: assistantTempId, role: 'assistant', content: '', toolTrace: [], isStreaming: true },
      ]);

      try {
        await streamGenieChat({
          accessToken,
          message: trimmed,
          turnId: crypto.randomUUID(),
          ...(activeConversationId ? { conversationId: activeConversationId } : {}),
          signal: controller.signal,
          onEvent: (event) => {
            switch (event.type) {
              case 'conversation':
                setActiveConversationId(event.conversationId);
                void queryClient.invalidateQueries({ queryKey: queryKeys.conversations(userId) });
                break;

              case 'text_delta':
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId ? { ...m, content: m.content + event.delta } : m,
                  ),
                );
                break;

              case 'tool_start':
                setMessages((prev) =>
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
                setMessages((prev) =>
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
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId ? { ...m, recommendations: event.items } : m,
                  ),
                );
                break;

              case 'cart_updated':
                // Synchronize directly with TanStack Query cart cache (single source of truth).
                queryClient.setQueryData(queryKeys.cart(userId), event.cart);
                setPendingApproval(null);
                break;

              case 'approval_required':
                setPendingApproval(event.preview);
                break;

              case 'order_result':
                setLatestOrder(event.order);
                setPendingApproval(null);
                void queryClient.invalidateQueries({ queryKey: queryKeys.cart(userId) });
                void queryClient.invalidateQueries({ queryKey: queryKeys.orders(userId) });
                break;

              case 'error':
                setError({ code: event.code, message: event.message });
                break;

              case 'done':
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantTempId
                      ? { ...m, id: event.messageId, isStreaming: false, metrics: event.metrics }
                      : m,
                  ),
                );
                void queryClient.invalidateQueries({ queryKey: queryKeys.conversations(userId) });
                break;
            }
          },
        });
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code)
            : undefined;
        const message = err instanceof Error ? err.message : 'Failed to send message.';
        setError({ ...(code ? { code } : {}), message });
        setMessages((prev) =>
          prev.filter((m) => m.id !== assistantTempId || m.content.trim().length > 0),
        );
      } finally {
        inFlightRef.current = false;
        abortRef.current = null;
        setIsStreaming(false);
        setMessages((prev) => prev.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)));
      }
    },
    [accessToken, userId, activeConversationId, queryClient],
  );

  const submitApproval = useCallback(
    async (confirmationId: string, action: ApprovalAction) => {
      if (!accessToken || !userId || !activeConversationId || isApproving) return;
      setIsApproving(true);
      setError(null);
      try {
        const res = await approveConversationOrderApi(accessToken, activeConversationId, {
          confirmation_id: confirmationId,
          action,
        });

        if (action === 'decline_order') {
          setPendingApproval(null);
          setMessages((prev) => [
            ...prev,
            {
              id: `sys-${crypto.randomUUID()}`,
              role: 'assistant',
              content: 'Okay, I cancelled that order preview. Your items are still in your cart.',
            },
          ]);
        } else if (action === 'approve_high_value' && res.high_value_approved) {
          setPendingApproval((prev) =>
            prev
              ? { ...prev, high_value_approved: true, state: 'AWAITING_APPROVAL', warnings: [] }
              : null,
          );
        } else if (action === 'confirm_order' && res.order) {
          const placedOrder = res.order;
          setPendingApproval(null);
          setLatestOrder(placedOrder);
          setMessages((prev) => [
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
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Approval action failed.';
        setError({ message });
      } finally {
        setIsApproving(false);
      }
    },
    [accessToken, userId, activeConversationId, isApproving, queryClient],
  );

  const deleteConversation = useCallback(
    async (conversationId: string) => {
      if (!accessToken || !userId) return;
      await deleteConversationApi(accessToken, conversationId);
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
    activeConversationId,
    messages,
    pendingApproval,
    latestOrder,
    isStreaming,
    isApproving,
    error,
    clearError: () => setError(null),
    selectConversation: (id: string) => {
      setError(null);
      setActiveConversationId(id);
    },
    startNewChat,
    sendMessage,
    stopGeneration,
    submitApproval,
    deleteConversation,
  };
}
