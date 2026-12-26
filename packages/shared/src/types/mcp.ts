import type { z } from 'zod';
import type {
  McpAddToCartInputSchema,
  McpCancelOrderInputSchema,
  McpGetMenuInputSchema,
  McpPlaceOrderInputSchema,
  McpPreviewOrderInputSchema,
  McpSearchRestaurantsInputSchema,
  McpTrackOrderInputSchema,
  McpViewCartInputSchema,
} from '../schemas/mcp.js';

export type McpSearchRestaurantsInput = z.infer<typeof McpSearchRestaurantsInputSchema>;
export type McpGetMenuInput = z.infer<typeof McpGetMenuInputSchema>;
export type McpAddToCartInput = z.infer<typeof McpAddToCartInputSchema>;
export type McpViewCartInput = z.infer<typeof McpViewCartInputSchema>;
export type McpPreviewOrderInput = z.infer<typeof McpPreviewOrderInputSchema>;
export type McpPlaceOrderInput = z.infer<typeof McpPlaceOrderInputSchema>;
export type McpTrackOrderInput = z.infer<typeof McpTrackOrderInputSchema>;
export type McpCancelOrderInput = z.infer<typeof McpCancelOrderInputSchema>;

export interface McpToolErrorPayload {
  code: string;
  message: string;
  request_id?: string;
  details?: unknown;
}
