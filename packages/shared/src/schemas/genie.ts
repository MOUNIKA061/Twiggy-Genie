import { z } from 'zod';
import { AllergenSchema, CitySchema, DietSchema, DishVegTypeSchema } from './index.js';

export const GENIE_API_PATHS = {
  chat: '/api/chat',
  conversations: '/api/conversations',
} as const;

export const DEFAULT_GENIE_MAX_STEPS = 10;
export const DEFAULT_GENIE_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_GENIE_MAX_OUTPUT_TOKENS = 2048;
export const MAX_CHAT_MESSAGE_LENGTH = 2000;
export const MAX_CONVERSATION_TITLE_LENGTH = 80;

export const ChatRequestSchema = z
  .object({
    conversation_id: z.string().uuid('conversation_id must be a valid UUID').optional(),
    message: z
      .string()
      .trim()
      .min(1, 'Message cannot be empty')
      .max(
        MAX_CHAT_MESSAGE_LENGTH,
        `Message must be at most ${MAX_CHAT_MESSAGE_LENGTH} characters`,
      ),
    turn_id: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export const RenameConversationRequestSchema = z
  .object({
    title: z.string().trim().min(1, 'Title cannot be empty').max(MAX_CONVERSATION_TITLE_LENGTH),
  })
  .strict();

export const ApprovalActionSchema = z.enum([
  'confirm_order',
  'approve_high_value',
  'decline_order',
]);

export const ConversationApprovalRequestSchema = z
  .object({
    confirmation_id: z.string().uuid('confirmation_id must be a valid UUID'),
    action: ApprovalActionSchema,
  })
  .strict();

export const GenieApprovalStateSchema = z.enum([
  'IDLE',
  'PREVIEW_CREATED',
  'AWAITING_APPROVAL',
  'HIGH_VALUE_APPROVAL_REQUIRED',
  'APPROVED',
  'PLACING_ORDER',
  'ORDER_PLACED',
  'EXPIRED',
  'INVALIDATED',
  'REJECTED',
  'FAILED',
]);

export const GenieRecommendationItemSchema = z.object({
  rank: z.number().int().min(1),
  dish_id: z.string(),
  dish_name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  cuisine: z.string().optional(),
  city: CitySchema.optional(),
  price_inr: z.number().positive(),
  estimated_eta_minutes: z.number().int().positive().nullable(),
  rating: z.number().min(0).max(5),
  veg_type: DishVegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  reason: z.string(),
  is_alternative: z.boolean().default(false),
  is_highest_rated: z.boolean().optional(),
  is_fastest: z.boolean().optional(),
  is_cheapest: z.boolean().optional(),
  meal_match: z.boolean().optional(),
  is_best_pick: z.boolean().optional(),
  weighted_score: z.number().optional(),
  alternative_label: z.string().optional(),
});

export const GenieApprovalPreviewSchema = z.object({
  confirmation_id: z.string().uuid(),
  conversation_id: z.string().uuid(),
  cart_id: z.string().uuid(),
  cart_version: z.number().int().min(1),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number().int().positive(),
      unit_price_inr: z.number().positive(),
      line_total_inr: z.number().positive(),
    }),
  ),
  subtotal_inr: z.number().positive(),
  delivery_fee_inr: z.number().min(0),
  total_inr: z.number().positive(),
  estimated_delivery_minutes: z.number().int().positive(),
  delivery_address: z.string().nullable(),
  expires_at: z.string(),
  requires_high_value_approval: z.boolean(),
  high_value_approved: z.boolean(),
  high_value_threshold_inr: z.number().int().positive(),
  warnings: z.array(z.string()),
  state: GenieApprovalStateSchema,
});

export const GenieToolTraceItemSchema = z.object({
  call_id: z.string(),
  tool_name: z.string(),
  label: z.string(),
  status: z.enum(['running', 'completed', 'failed']),
  duration_ms: z.number().nonnegative().optional(),
  summary: z.string().optional(),
  error_code: z.string().optional(),
  args_preview: z.record(z.string(), z.unknown()).optional(),
});

export const GenieTurnMetricsSchema = z.object({
  ttft_ms: z.number().nonnegative().nullable(),
  total_ms: z.number().nonnegative(),
  model_duration_ms: z.number().nonnegative(),
  tool_duration_ms: z.number().nonnegative(),
  tool_call_count: z.number().int().min(0),
  step_count: z.number().int().min(0),
  input_tokens: z.number().int().min(0).nullable(),
  output_tokens: z.number().int().min(0).nullable(),
  estimated_cost_usd: z.number().nonnegative().nullable(),
  provider: z.enum(['gemini', 'groq', 'fast_path']).optional(),
  fallback_used: z.boolean().optional(),
  model: z.string().nullable(),
  pricing_note: z.string().optional(),
});

export const ConversationSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const ConversationMessageSchema = z.object({
  id: z.string().uuid(),
  conversation_id: z.string().uuid(),
  role: z.enum(['user', 'assistant', 'tool']),
  content: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.string(),
});

export const GenieUserPreferencesHintSchema = z.object({
  diet: DietSchema.nullable(),
  allergens: z.array(AllergenSchema),
  city: CitySchema.nullable(),
  default_budget_inr: z.number().int().positive().nullable(),
});
