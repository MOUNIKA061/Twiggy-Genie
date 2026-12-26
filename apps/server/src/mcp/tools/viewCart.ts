import type { ToolAnnotations } from '@modelcontextprotocol/server';
import { McpViewCartInputSchema } from '@twiggy/shared';
import { findProfileByUserId } from '../../repositories/profile.repository.js';
import { getCart } from '../../services/cart.service.js';
import { formatMcpRestaurant, getMcpContext } from '../context.js';

export const viewCartTool = {
  name: 'view_cart' as const,
  title: 'View Cart',
  description:
    'Retrieve the authenticated user current database-backed shopping cart, including items, authoritative unit prices, totals, ETA, and any default-budget warnings. Read-only operation.',
  inputSchema: McpViewCartInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  } satisfies ToolAnnotations,

  async execute(): Promise<Record<string, unknown>> {
    const ctx = getMcpContext();
    const [cart, profile] = await Promise.all([
      getCart(ctx.adminClient, ctx.auth.userId, ctx.now()),
      findProfileByUserId(ctx.adminClient, ctx.auth.userId),
    ]);

    const budgetWarning =
      profile?.default_budget_paise !== null &&
      profile?.default_budget_paise !== undefined &&
      cart.total_paise > profile.default_budget_paise
        ? `Cart total ₹${cart.total_inr} exceeds your saved default budget of ₹${profile.default_budget_paise / 100}.`
        : null;

    return {
      cart_id: cart.cart_id,
      version: cart.version,
      empty: cart.items.length === 0,
      is_multi_restaurant: cart.is_multi_restaurant ?? false,
      restaurant: cart.restaurant ? formatMcpRestaurant(cart.restaurant) : null,
      ...(cart.restaurant_groups
        ? {
            restaurant_groups: cart.restaurant_groups.map((g) => ({
              restaurant: formatMcpRestaurant(g.restaurant),
              item_count: g.item_count,
              subtotal_inr: g.subtotal_inr,
              delivery_fee_inr: g.delivery_fee_inr,
              estimated_delivery_minutes: g.estimated_delivery_minutes,
            })),
          }
        : {}),
      items: cart.items.map((item) => ({
        dish_id: item.dish_id,
        name: item.name,
        ...(item.restaurant_id ? { restaurant_id: item.restaurant_id } : {}),
        ...(item.restaurant_name ? { restaurant_name: item.restaurant_name } : {}),
        quantity: item.quantity,
        unit_price_inr: item.unit_price_inr,
        line_total_inr: item.line_total_inr,
        veg_type: item.veg_type,
        jain_friendly: item.jain_friendly,
        allergens: item.allergens,
        is_available: item.is_available,
      })),
      item_count: cart.item_count,
      subtotal_inr: cart.subtotal_inr,
      delivery_fee_inr: cart.delivery_fee_inr,
      total_inr: cart.total_inr,
      estimated_delivery_minutes: cart.estimated_delivery_minutes,
      budget_warning: budgetWarning,
    };
  },
};
