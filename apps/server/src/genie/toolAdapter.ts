import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  MAX_ITEM_QUANTITY,
  type CartDto,
  type GenieApprovalPreview,
  type GenieRecommendationItem,
  type GenieStreamEvent,
  type GenieToolTraceItem,
} from '@twiggy/shared';
import { jsonSchema, tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { clearCart, getCart, removeCartItem, updateCartItemQty } from '../services/cart.service.js';
import { rankDishCandidates, type CandidateDish } from './discovery.js';
import type { GenieMcpSession } from './mcpClient.js';

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: 'Searching restaurants',
  get_menu: 'Checking menu',
  add_to_cart: 'Adding item to cart',
  view_cart: 'Checking your cart',
  preview_order: 'Preparing order preview',
  place_order: 'Placing order (blocked — requires user approval)',
  track_order: 'Tracking order status',
  cancel_order: 'Cancelling order',
  update_cart_item: 'Updating item quantity',
  remove_from_cart: 'Removing item from cart',
  clear_cart: 'Clearing cart',
};

export interface ToolAdapterResultState {
  recommendations: GenieRecommendationItem[];
  lastCart: CartDto | null;
  pendingApproval: GenieApprovalPreview | null;
  toolTrace: GenieToolTraceItem[];
  toolCallCount: number;
  totalToolDurationMs: number;
}

export interface BuildGenieToolsOptions {
  mcpSession: GenieMcpSession;
  adminClient: SupabaseClient;
  userId: string;
  conversationId: string;
  emit: (event: GenieStreamEvent) => void;
  state: ToolAdapterResultState;
  now: () => Date;
}

function summarizeToolOutcome(
  toolName: string,
  ok: boolean,
  data: Record<string, unknown>,
): string {
  if (!ok) {
    const msg =
      typeof data.message === 'string' ? data.message : 'Operation could not be completed.';
    return msg;
  }
  switch (toolName) {
    case 'search_restaurants':
      return `Found ${Number(data.returned_count ?? 0)} matching restaurant(s).`;
    case 'get_menu':
      return `Found ${Number(data.dish_count ?? 0)} eligible dish(es).`;
    case 'add_to_cart':
    case 'update_cart_item':
    case 'remove_from_cart':
    case 'clear_cart':
      return `Cart updated (${Number(data.item_count ?? 0)} item(s), ₹${Number(data.total_inr ?? 0)}).`;
    case 'view_cart':
      return data.empty
        ? 'Your cart is currently empty.'
        : `${Number(data.item_count ?? 0)} item(s), ₹${Number(data.total_inr ?? 0)}.`;
    case 'preview_order':
      return `Preview ready (₹${Number(data.total_inr ?? 0)}). Waiting for your approval.`;
    case 'track_order':
      return `Order status: ${String(data.status ?? 'unknown')}.`;
    case 'cancel_order':
      return `Order status: ${String(data.status ?? 'CANCELLED')}.`;
    default:
      return 'Completed.';
  }
}

function sanitizeArgsPreview(args: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (/token|secret|password|key|auth|challenge/i.test(k)) continue;
    safe[k] = v;
  }
  return safe;
}

function buildRecommendationsFromMenu(
  data: Record<string, unknown>,
  maxPrice?: number,
): GenieRecommendationItem[] {
  const rest = data.restaurant as
    { id?: string; name?: string; cuisine?: string; city?: string } | undefined;
  const dishes = Array.isArray(data.dishes) ? (data.dishes as Array<Record<string, unknown>>) : [];
  if (!rest?.id || !rest?.name || dishes.length === 0) return [];

  const candidates: CandidateDish[] = dishes.map((d) => ({
    id: String(d.id ?? ''),
    name: String(d.name ?? ''),
    price_inr: Number(d.price_inr ?? 0),
    veg_type: (d.veg_type as CandidateDish['veg_type']) ?? 'veg',
    jain_friendly: Boolean(d.jain_friendly),
    spice_level: Number(d.spice_level ?? 0),
    allergens: Array.isArray(d.allergens) ? (d.allergens as CandidateDish['allergens']) : [],
    rating: Number(d.rating ?? 0),
    is_available: d.is_available !== false,
    estimated_eta_minutes:
      typeof d.estimated_eta_minutes === 'number' ? d.estimated_eta_minutes : null,
    restaurant_id: rest.id!,
    restaurant_name: rest.name!,
    ...(rest.cuisine ? { cuisine: rest.cuisine } : {}),
    ...(rest.city ? { city: rest.city as NonNullable<CandidateDish['city']> } : {}),
  }));

  const ranked = rankDishCandidates(
    candidates,
    maxPrice !== undefined ? { maxPriceInr: maxPrice } : {},
    6,
  );
  return [...ranked.exactMatches, ...ranked.relaxedAlternatives];
}

/**
 * Discovers Twiggy's 8 MCP tools dynamically via the MCP protocol and adapts them
 * to Vercel AI SDK v7 tools, enforcing loop prevention, telemetry, live cart sync,
 * and strict checkout approval gating.
 *
 * Also attaches 3 minimal orchestration-level cart-editing helpers backed directly
 * by shared cartService (keeping /mcp cleanly at the exact 8 mandatory tools).
 */
export async function buildGenieTools(options: BuildGenieToolsOptions): Promise<ToolSet> {
  const { mcpSession, adminClient, userId, conversationId, emit, state, now } = options;
  const discovered = await mcpSession.listTools();
  const seenCalls = new Set<string>();
  const toolSet: ToolSet = {};

  const recordStart = (toolName: string, args: Record<string, unknown>) => {
    const callId = randomUUID();
    const label = TOOL_LABELS[toolName] ?? toolName;
    const argsPreview = sanitizeArgsPreview(args);
    state.toolCallCount += 1;
    state.toolTrace.push({
      call_id: callId,
      tool_name: toolName,
      label,
      status: 'running',
      args_preview: argsPreview,
    });
    emit({ type: 'tool_start', callId, toolName, label, args: argsPreview });
    return { callId, label, t0: performance.now() };
  };

  const recordEnd = (
    meta: { callId: string; label: string; t0: number },
    toolName: string,
    ok: boolean,
    summary: string,
    errorCode?: string,
  ) => {
    const durationMs = Math.round((performance.now() - meta.t0) * 100) / 100;
    state.totalToolDurationMs += durationMs;
    const idx = state.toolTrace.findIndex((t) => t.call_id === meta.callId);
    if (idx !== -1) {
      state.toolTrace[idx] = {
        ...state.toolTrace[idx]!,
        status: ok ? 'completed' : 'failed',
        duration_ms: durationMs,
        summary,
        ...(errorCode ? { error_code: errorCode } : {}),
      };
    }
    emit({
      type: 'tool_result',
      callId: meta.callId,
      toolName,
      label: meta.label,
      ok,
      durationMs,
      summary,
      ...(errorCode ? { errorCode } : {}),
    });
  };

  for (const mcpTool of discovered.tools) {
    const name = mcpTool.name;

    // Security invariant: NEVER allow the LLM to invoke place_order directly.
    if (name === 'place_order') {
      continue;
    }

    const schemaObj = (mcpTool.inputSchema ?? {
      type: 'object',
      properties: {},
    }) as Record<string, unknown>;

    toolSet[name] = tool({
      description: mcpTool.description ?? name,
      inputSchema: jsonSchema<Record<string, unknown>>(schemaObj),
      execute: async (rawArgs) => {
        const args = (rawArgs ?? {}) as Record<string, unknown>;
        const dedupKey = `${name}:${JSON.stringify(args)}`;

        // Prevent identical infinite loops on read-only tools.
        if (
          seenCalls.has(dedupKey) &&
          (name === 'search_restaurants' || name === 'get_menu' || name === 'view_cart')
        ) {
          return {
            note: 'Identical read-only call already executed in this turn. Use the previous result instead of repeating it.',
          };
        }
        seenCalls.add(dedupKey);

        const meta = recordStart(name, args);
        try {
          const result = await mcpSession.callTool(name, args);
          const data = result.structuredContent;
          const ok = !result.isError;
          const errorCode = !ok && typeof data.error === 'string' ? data.error : undefined;
          const summary = summarizeToolOutcome(name, ok, data);

          if (ok && name === 'get_menu') {
            const recs = buildRecommendationsFromMenu(
              data,
              typeof args.max_price === 'number' ? args.max_price : undefined,
            );
            if (recs.length > 0) {
              state.recommendations = recs;
              emit({ type: 'recommendations', items: recs });
            }
          }

          if (ok && name === 'add_to_cart') {
            const freshCart = await getCart(adminClient, userId, now());
            state.lastCart = freshCart;
            state.pendingApproval = null;
            emit({ type: 'cart_updated', cart: freshCart });
          }

          if (ok && name === 'preview_order') {
            const previewItems = Array.isArray(data.items)
              ? (data.items as GenieApprovalPreview['items'])
              : [];
            const restObj = (data.restaurant ?? {}) as { id?: string; name?: string };
            const approval: GenieApprovalPreview = {
              confirmation_id: String(data.confirmation_id ?? ''),
              conversation_id: conversationId,
              cart_id: String(data.cart_id ?? ''),
              cart_version: Number(data.cart_version ?? 1),
              restaurant_id: String(restObj.id ?? ''),
              restaurant_name: String(restObj.name ?? ''),
              items: previewItems,
              subtotal_inr: Number(data.subtotal_inr ?? 0),
              delivery_fee_inr: Number(data.delivery_fee_inr ?? 0),
              total_inr: Number(data.total_inr ?? 0),
              estimated_delivery_minutes: Number(data.estimated_delivery_minutes ?? 30),
              delivery_address:
                typeof data.delivery_address === 'string' ? data.delivery_address : null,
              expires_at: String(data.expires_at ?? ''),
              requires_high_value_approval: Boolean(data.requires_high_value_approval),
              high_value_approved: Boolean(data.high_value_approved),
              high_value_threshold_inr: Number(data.high_value_threshold_inr ?? 2000),
              warnings: Array.isArray(data.warnings) ? (data.warnings as string[]) : [],
              state: data.requires_high_value_approval
                ? 'HIGH_VALUE_APPROVAL_REQUIRED'
                : 'AWAITING_APPROVAL',
            };
            state.pendingApproval = approval;
            emit({ type: 'approval_required', preview: approval });
          }

          recordEnd(meta, name, ok, summary, errorCode);
          return data;
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : 'MCP tool execution failed unexpectedly.';
          recordEnd(meta, name, false, msg, 'MCP_TOOL_FAILED');
          return { error: 'MCP_TOOL_FAILED', message: msg };
        }
      },
    });
  }

  // Minimal orchestration-level cart-edit helpers (reuse shared cartService directly).
  toolSet.update_cart_item = tool({
    description:
      'Update the quantity (positive integer 1 to 50) of a dish already in the user cart. Uses shared cart guardrails and invalidates any stale checkout preview.',
    inputSchema: z.object({
      dish_id: z.string().regex(/^D\d{4,}$/),
      quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY),
    }),
    execute: async ({ dish_id, quantity }) => {
      const meta = recordStart('update_cart_item', { dish_id, quantity });
      try {
        const cart = await updateCartItemQty(adminClient, userId, dish_id, { quantity }, now());
        state.lastCart = cart;
        state.pendingApproval = null;
        emit({ type: 'cart_updated', cart });
        recordEnd(
          meta,
          'update_cart_item',
          true,
          `Cart updated (${cart.item_count} item(s), ₹${cart.total_inr}).`,
        );
        return {
          cart_id: cart.cart_id,
          version: cart.version,
          item_count: cart.item_count,
          total_inr: cart.total_inr,
          items: cart.items.map((i) => ({
            dish_id: i.dish_id,
            name: i.name,
            quantity: i.quantity,
            unit_price_inr: i.unit_price_inr,
            line_total_inr: i.line_total_inr,
          })),
        };
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code ?? 'CART_UPDATE_FAILED')
            : 'CART_UPDATE_FAILED';
        const message = err instanceof Error ? err.message : 'Could not update cart item.';
        recordEnd(meta, 'update_cart_item', false, message, code);
        return { error: code, message };
      }
    },
  });

  toolSet.remove_from_cart = tool({
    description: 'Remove a specific dish completely from the authenticated user cart.',
    inputSchema: z.object({
      dish_id: z.string().regex(/^D\d{4,}$/),
    }),
    execute: async ({ dish_id }) => {
      const meta = recordStart('remove_from_cart', { dish_id });
      try {
        const cart = await removeCartItem(adminClient, userId, dish_id, now());
        state.lastCart = cart;
        state.pendingApproval = null;
        emit({ type: 'cart_updated', cart });
        recordEnd(
          meta,
          'remove_from_cart',
          true,
          `Removed ${dish_id}. Cart has ${cart.item_count} item(s).`,
        );
        return {
          cart_id: cart.cart_id,
          version: cart.version,
          item_count: cart.item_count,
          total_inr: cart.total_inr,
        };
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code ?? 'CART_REMOVE_FAILED')
            : 'CART_REMOVE_FAILED';
        const message = err instanceof Error ? err.message : 'Could not remove cart item.';
        recordEnd(meta, 'remove_from_cart', false, message, code);
        return { error: code, message };
      }
    },
  });

  toolSet.clear_cart = tool({
    description:
      'Clear the entire active cart. DESTRUCTIVE: only invoke with confirm_clear: true after explicit user confirmation.',
    inputSchema: z.object({
      confirm_clear: z.literal(true),
    }),
    execute: async () => {
      const meta = recordStart('clear_cart', { confirm_clear: true });
      try {
        const cart = await clearCart(adminClient, userId);
        state.lastCart = cart;
        state.pendingApproval = null;
        emit({ type: 'cart_updated', cart });
        recordEnd(meta, 'clear_cart', true, 'Cart cleared.');
        return { cleared: true, item_count: 0, total_inr: 0 };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Could not clear cart.';
        recordEnd(meta, 'clear_cart', false, message, 'CART_CLEAR_FAILED');
        return { error: 'CART_CLEAR_FAILED', message };
      }
    },
  });

  return toolSet;
}
