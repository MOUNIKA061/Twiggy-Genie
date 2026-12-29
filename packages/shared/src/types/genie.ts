import type { z } from 'zod';
import type { CartDto, OrderDto } from '../schemas/commerce.js';
import type {
  ApprovalActionSchema,
  ChatRequestSchema,
  ConversationApprovalRequestSchema,
  ConversationMessageSchema,
  ConversationSummarySchema,
  GenieApprovalPreviewSchema,
  GenieApprovalStateSchema,
  GenieRecommendationItemSchema,
  GenieToolTraceItemSchema,
  GenieTurnMetricsSchema,
  RenameConversationRequestSchema,
} from '../schemas/genie.js';

export type ChatRequest = z.infer<typeof ChatRequestSchema>;
export type RenameConversationRequest = z.infer<typeof RenameConversationRequestSchema>;
export type ApprovalAction = z.infer<typeof ApprovalActionSchema>;
export type ConversationApprovalRequest = z.infer<typeof ConversationApprovalRequestSchema>;
export type GenieApprovalState = z.infer<typeof GenieApprovalStateSchema>;
export type GenieRecommendationItem = z.infer<typeof GenieRecommendationItemSchema>;
export type GenieApprovalPreview = z.infer<typeof GenieApprovalPreviewSchema>;
export type GenieToolTraceItem = z.infer<typeof GenieToolTraceItemSchema>;
export type GenieTurnMetrics = z.infer<typeof GenieTurnMetricsSchema>;
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;
export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;

export interface ConversationDetailResponse {
  conversation: ConversationSummary;
  messages: ConversationMessage[];
  pending_approval: GenieApprovalPreview | null;
}

export type GenieStreamEvent =
  | { type: 'conversation'; conversationId: string; title: string }
  | { type: 'progress'; message: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'provider_fallback'; from: string; to: string; model: string; reason: string }
  | {
      type: 'tool_start';
      callId: string;
      toolName: string;
      label: string;
      args?: Record<string, unknown>;
    }
  | {
      type: 'tool_result';
      callId: string;
      toolName: string;
      label: string;
      ok: boolean;
      durationMs: number;
      summary: string;
      errorCode?: string;
    }
  | {
      type: 'recommendations';
      items: GenieRecommendationItem[];
      note?: string;
    }
  | {
      type: 'preference_alert';
      topic: string;
      message: string;
    }
  | { type: 'cart_updated'; cart: CartDto }
  | { type: 'approval_required'; preview: GenieApprovalPreview }
  | { type: 'order_result'; order: OrderDto }
  | { type: 'order_list'; orders: OrderDto[] }
  | { type: 'error'; code: string; message: string; recoverable: boolean }
  | { type: 'done'; conversationId: string; messageId: string; metrics: GenieTurnMetrics };

export interface ConversationDbRow {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface MessageDbRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  metadata: Record<string, unknown>;
  created_at: string;
}
