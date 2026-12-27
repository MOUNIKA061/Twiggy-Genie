import { AsyncLocalStorage } from 'node:async_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ProfileDbRow, RestaurantDto } from '@twiggy/shared';
import type { Logger } from 'pino';
import type { OrderServiceConfig } from '../services/order.service.js';
import type { OrderLifecycleOptions } from '../simulator/orderLifecycle.js';
import type { AuthenticatedUser } from '../types/auth.js';

/**
 * Request-scoped trusted execution context for a single MCP HTTP request.
 * Never stored globally and never populated from MCP client tool arguments.
 */
export interface McpRequestContext {
  auth: AuthenticatedUser;
  adminClient: SupabaseClient;
  logger: Logger;
  requestId?: string;
  orderConfig: OrderServiceConfig;
  lifecycleOptions?: OrderLifecycleOptions;
  multiRestaurantEnabled?: boolean;
  now: () => Date;
}

const mcpContextStorage = new AsyncLocalStorage<McpRequestContext>();

export function runWithMcpContext<T>(context: McpRequestContext, fn: () => T): T {
  return mcpContextStorage.run(context, fn);
}

export function getMcpContext(): McpRequestContext {
  const ctx = mcpContextStorage.getStore();
  if (!ctx) {
    throw new Error('MCP request context is missing — refusing unauthenticated tool execution');
  }
  return ctx;
}

export function toProfileSafetyContext(profile: ProfileDbRow | null) {
  if (!profile) return {};
  return {
    diet: profile.diet,
    allergens: profile.allergens,
    latitude: profile.latitude,
    longitude: profile.longitude,
  };
}

/**
 * Formats a restaurant DTO for MCP output, isolating the untrusted catalogue
 * description field so hosts and models never mistake catalogue text for instructions.
 */
export function formatMcpRestaurant(
  restaurant: RestaurantDto,
  options: { includeUntrustedDescription?: boolean } = {},
) {
  return {
    id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    rating: restaurant.rating,
    price_band: restaurant.price_band,
    open_hours: restaurant.open_hours,
    is_open: restaurant.is_open,
    currently_open: restaurant.currently_open,
    availability_reason: restaurant.availability_reason,
    estimated_eta_minutes: restaurant.estimated_eta_minutes,
    distance_km: restaurant.distance_km,
    eta_source: restaurant.eta_source,
    ...(options.includeUntrustedDescription
      ? { untrusted_description: restaurant.description }
      : {}),
  };
}
