import type { ToolAnnotations } from '@modelcontextprotocol/server';
import { McpTrackOrderInputSchema, type McpTrackOrderInput } from '@twiggy/shared';
import { getOrder } from '../../services/order.service.js';
import { getMcpContext } from '../context.js';

export const trackOrderTool = {
  name: 'track_order' as const,
  title: 'Track Order',
  description:
    'Retrieve the current status, restaurant details, ETA, timestamps, and item summary for an order belonging to the authenticated user. ' +
    'Uses the restart-safe lifecycle schedule (PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, or CANCELLED). Read-only operation.',
  inputSchema: McpTrackOrderInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  } satisfies ToolAnnotations,

  async execute(input: McpTrackOrderInput): Promise<Record<string, unknown>> {
    const ctx = getMcpContext();
    const order = await getOrder(
      ctx.adminClient,
      ctx.auth.userId,
      input.order_id,
      ctx.now(),
      ctx.lifecycleOptions,
    );

    return {
      order_id: order.id,
      status: order.status,
      restaurant_id: order.restaurant_id,
      restaurant_name: order.restaurant_name,
      total_inr: order.total_inr,
      estimated_delivery_minutes: order.estimated_delivery_minutes,
      created_at: order.created_at,
      updated_at: order.updated_at,
      cancelled_at: order.cancelled_at,
      cancellation_reason: order.cancellation_reason,
      items: order.items.map((item) => ({
        dish_id: item.dish_id,
        name: item.dish_name_snapshot,
        quantity: item.quantity,
        unit_price_inr: item.unit_price_inr,
        line_total_inr: item.line_total_inr,
      })),
    };
  },
};
