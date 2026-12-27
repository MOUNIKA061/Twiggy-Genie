import type { ToolAnnotations } from '@modelcontextprotocol/server';
import { McpCancelOrderInputSchema, type McpCancelOrderInput } from '@twiggy/shared';
import { cancelOrder } from '../../services/order.service.js';
import { getMcpContext } from '../context.js';

export const cancelOrderTool = {
  name: 'cancel_order' as const,
  title: 'Cancel Order',
  description:
    'Cancel an eligible order (PLACED or ACCEPTED status only) belonging to the authenticated user. ' +
    'CONSEQUENTIAL STATE-CHANGING OPERATION: only call this when the user explicitly intends to cancel the specified order.',
  inputSchema: McpCancelOrderInputSchema,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  } satisfies ToolAnnotations,

  async execute(input: McpCancelOrderInput): Promise<Record<string, unknown>> {
    const ctx = getMcpContext();
    const order = await cancelOrder(
      ctx.adminClient,
      ctx.auth.userId,
      input.order_id,
      {
        ...(input.reason ? { reason: input.reason } : {}),
      },
      ctx.now(),
      {
        logger: ctx.logger,
        ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
      },
      ctx.lifecycleOptions,
    );

    return {
      order_id: order.id,
      status: order.status,
      restaurant_id: order.restaurant_id,
      restaurant_name: order.restaurant_name,
      total_inr: order.total_inr,
      cancelled_at: order.cancelled_at,
      cancellation_reason: order.cancellation_reason,
    };
  },
};
