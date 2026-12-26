import type { ToolAnnotations } from '@modelcontextprotocol/server';
import { McpPreviewOrderInputSchema, type McpPreviewOrderInput } from '@twiggy/shared';
import { previewOrder } from '../../services/order.service.js';
import { formatMcpRestaurant, getMcpContext } from '../context.js';

export const previewOrderTool = {
  name: 'preview_order' as const,
  title: 'Preview Order',
  description:
    'Validate the authenticated user active cart and create a short-lived database confirmation record without placing the order. ' +
    'Revalidates restaurant availability, dish prices, diet, allergens, and optional explicit budget. ' +
    'IMPORTANT: Previewing does NOT place an order. You MUST present the complete order summary, total, ETA, and any warnings to the user and wait for explicit approval before calling place_order. ' +
    'Orders above the high-value threshold require additional user approval inside the trusted Twiggy web application before place_order will succeed.',
  inputSchema: McpPreviewOrderInputSchema,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  } satisfies ToolAnnotations,

  async execute(input: McpPreviewOrderInput): Promise<Record<string, unknown>> {
    const ctx = getMcpContext();
    const preview = await previewOrder(
      ctx.adminClient,
      ctx.auth.userId,
      {
        ...(input.max_budget_inr !== undefined ? { max_budget_inr: input.max_budget_inr } : {}),
        ...(input.delivery_address ? { delivery_address: input.delivery_address } : {}),
      },
      ctx.orderConfig,
      ctx.now(),
    );

    const warnings: string[] = [];
    if (preview.budget_warning) {
      warnings.push(preview.budget_warning);
    }
    if (preview.requires_high_value_approval) {
      warnings.push(
        `High-value order (above ₹${preview.high_value_threshold_inr}): additional human approval is required in the Twiggy web application before place_order can succeed.`,
      );
    }

    // Security: NEVER return high_value_challenge to external MCP/LLM clients so an
    // agent cannot self-approve a high-value order without trusted user interaction.
    return {
      order_placed: false,
      confirmation_id: preview.confirmation_id,
      cart_id: preview.cart_id,
      cart_version: preview.cart_version,
      is_multi_restaurant: preview.is_multi_restaurant ?? false,
      restaurant: formatMcpRestaurant(preview.restaurant),
      ...(preview.restaurant_groups
        ? {
            restaurant_groups: preview.restaurant_groups.map((g) => ({
              restaurant: formatMcpRestaurant(g.restaurant),
              item_count: g.item_count,
              subtotal_inr: g.subtotal_inr,
              delivery_fee_inr: g.delivery_fee_inr,
              estimated_delivery_minutes: g.estimated_delivery_minutes,
            })),
          }
        : {}),
      items: preview.items.map((item) => ({
        dish_id: item.dish_id,
        name: item.name,
        quantity: item.quantity,
        unit_price_inr: item.unit_price_inr,
        line_total_inr: item.line_total_inr,
      })),
      subtotal_inr: preview.subtotal_inr,
      delivery_fee_inr: preview.delivery_fee_inr,
      total_inr: preview.total_inr,
      estimated_delivery_minutes: preview.estimated_delivery_minutes,
      delivery_address: preview.delivery_address,
      expires_at: preview.expires_at,
      requires_high_value_approval: preview.requires_high_value_approval,
      high_value_threshold_inr: preview.high_value_threshold_inr,
      high_value_approved: preview.high_value_approved,
      warnings,
      next_step: preview.requires_high_value_approval
        ? 'Present this summary to the user. Because this order exceeds the high-value threshold, the user must complete additional approval through the trusted Twiggy web application before place_order can be called.'
        : 'Present this summary to the user and wait for explicit confirmation before calling place_order with confirmation_id.',
    };
  },
};
