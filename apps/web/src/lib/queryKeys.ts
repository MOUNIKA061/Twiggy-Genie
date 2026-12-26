/**
 * Centralized TanStack Query key factory.
 *
 * Security rule: All private/authenticated keys MUST live under ['user', userId, ...]
 * so switching accounts or signing out never leaks cached data across users.
 * Public catalogue keys live under ['catalog', ...] and are safe to share & cache longer.
 */
export const queryKeys = {
  userRoot: ['user'] as const,
  catalogRoot: ['catalog'] as const,

  restaurants: (filters: Record<string, string | undefined>, userId?: string | null) =>
    ['catalog', 'restaurants', userId ?? 'anon', filters] as const,

  menu: (restaurantId: string, q: string, userId?: string | null) =>
    ['catalog', 'menu', restaurantId, userId ?? 'anon', q] as const,

  profile: (userId: string) => ['user', userId, 'profile'] as const,
  cart: (userId: string) => ['user', userId, 'cart'] as const,
  orders: (userId: string) => ['user', userId, 'orders'] as const,
  order: (userId: string, orderId: string) => ['user', userId, 'orders', orderId] as const,
  mcpTokens: (userId: string) => ['user', userId, 'mcpTokens'] as const,
  conversations: (userId: string) => ['user', userId, 'conversations'] as const,
  conversation: (userId: string, conversationId: string) =>
    ['user', userId, 'conversations', conversationId] as const,
} as const;

export const CATALOG_STALE_TIME_MS = 120_000;
export const CART_STALE_TIME_MS = 15_000;
export const ORDERS_STALE_TIME_MS = 10_000;
export const MCP_TOKENS_STALE_TIME_MS = 30_000;
