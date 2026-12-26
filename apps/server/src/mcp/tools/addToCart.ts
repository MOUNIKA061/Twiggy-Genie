import type { ToolAnnotations } from '@modelcontextprotocol/server';
import { McpAddToCartInputSchema, type McpAddToCartInput } from '@twiggy/shared';
import { addCartItem } from '../../services/cart.service.js';
import { formatMcpRestaurant, getMcpContext } from '../context.js';

export const addToCartTool = {
  name: 'add_to_cart' as const,
  title: 'Add Item to Cart',
  description:
    'Add an eligible dish (e.g. D0001) to the authenticated user cart. ' +
    'Prices are always fetched authoritatively from the database. ' +
    'Enforces restaurant opening hours, dish availability, diet, and allergen safety guardrails. ' +
    'State-changing operation. Never silently clears a cart from a different restaurant — returns CART_RESTAURANT_CONFLICT unless the user explicitly approves replace_cart: true.',
  inputSchema: McpAddToCartInputSchema,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  } satisfies ToolAnnotations,

  async execute(input: McpAddToCartInput): Promise<Record<string, unknown>> {
    const ctx = getMcpContext();
    const cart = await addCartItem(
      ctx.adminClient,
      ctx.auth.userId,
      {
        dish_id: input.dish_id,
        quantity: input.quantity,
        ...(input.replace_cart === true ? { replace_cart: true } : {}),
      },
      ctx.now(),
      { multiRestaurantEnabled: ctx.multiRestaurantEnabled === true },
    );

    return {
      cart_id: cart.cart_id,
      version: cart.version,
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
      })),
      item_count: cart.item_count,
      subtotal_inr: cart.subtotal_inr,
      delivery_fee_inr: cart.delivery_fee_inr,
      total_inr: cart.total_inr,
      estimated_delivery_minutes: cart.estimated_delivery_minutes,
    };
  },
};
