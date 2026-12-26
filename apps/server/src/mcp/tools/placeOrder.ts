import type { ToolAnnotations } from '@modelcontextprotocol/server';
import { McpPlaceOrderInputSchema, type McpPlaceOrderInput } from '@twiggy/shared';
import { placeOrder } from '../../services/order.service.js';
import { getMcpContext } from '../context.js';

export const placeOrderTool = {
  name: 'place_order' as const,
  title: 'Place Order',
  description:
    'Atomically place a previously previewed order using a valid confirmation_id returned by preview_order. ' +
    'CONSEQUENTIAL STATE-CHANGING OPERATION: only call this after the user has explicitly reviewed and approved the preview summary. ' +
    'Enforces confirmation ownership, expiry, single-use, cart version, live prices, availability, diet, allergen, budget, and high-value approval checks inside a PostgreSQL transaction. ' +
    'Cannot bypass high-value approval.',
  inputSchema: McpPlaceOrderInputSchema,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  } satisfies ToolAnnotations,

  async execute(input: McpPlaceOrderInput): Promise<Record<string, unknown>> {
    const ctx = getMcpContext();
    const order = await placeOrder(
      ctx.adminClient,
      ctx.auth.userId,
      input.confirmation_id,
      ctx.now(),
      {
        logger: ctx.logger,
        ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
      },
    );

    return {
      order_id: order.id,
      ...(order.checkout_group_id ? { checkout_group_id: order.checkout_group_id } : {}),
      status: order.status,
      restaurant_id: order.restaurant_id,
      restaurant_name: order.restaurant_name,
      total_inr: order.total_inr,
      subtotal_inr: order.subtotal_inr,
      delivery_fee_inr: order.delivery_fee_inr,
      estimated_delivery_minutes: order.estimated_delivery_minutes,
      created_at: order.created_at,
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
