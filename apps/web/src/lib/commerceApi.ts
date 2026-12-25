import {
  COMMERCE_API_PATHS,
  type CartDto,
  type DishDto,
  type OrderDto,
  type OrderPreviewDto,
  type RestaurantDto,
} from '@twiggy/shared';
import { ApiClientError } from './api.js';
import { frontendEnv } from './env.js';

interface Envelope<T> {
  success?: boolean;
  data?: T;
  error?: { code?: string; message?: string; details?: unknown };
}

async function commerceRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    accessToken?: string | null;
    body?: unknown;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.accessToken) headers.Authorization = `Bearer ${options.accessToken}`;
  const init: RequestInit = { method: options.method ?? 'GET', headers };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  const response = await fetch(`${frontendEnv.apiBaseUrl}${path}`, init);
  const payload = (await response.json()) as Envelope<T>;

  if (!response.ok || payload.success === false || payload.data === undefined) {
    throw new ApiClientError(
      payload.error?.message ?? `Request failed with HTTP ${response.status}`,
      payload.error?.code ?? 'HTTP_ERROR',
      response.status,
    );
  }

  return payload.data;
}

export async function fetchRestaurants(
  params: Record<string, string | undefined>,
  accessToken?: string | null,
): Promise<{
  restaurants: RestaurantDto[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v && v.trim()) qs.set(k, v.trim());
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return commerceRequest(`${COMMERCE_API_PATHS.restaurants}${suffix}`, {
    accessToken: accessToken ?? null,
  });
}

export async function fetchRestaurantMenu(
  restaurantId: string,
  params: Record<string, string | undefined>,
  accessToken?: string | null,
): Promise<{ restaurant: RestaurantDto; dishes: DishDto[] }> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v && v.trim()) qs.set(k, v.trim());
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return commerceRequest(`${COMMERCE_API_PATHS.restaurants}/${restaurantId}/menu${suffix}`, {
    accessToken: accessToken ?? null,
  });
}

export async function fetchCart(accessToken: string): Promise<CartDto> {
  return commerceRequest(COMMERCE_API_PATHS.cart, { accessToken });
}

export async function addCartItemApi(
  accessToken: string,
  input: { dish_id: string; quantity: number; replace_cart?: boolean },
): Promise<CartDto> {
  return commerceRequest(COMMERCE_API_PATHS.cartItems, {
    method: 'POST',
    accessToken,
    body: input,
  });
}

export async function updateCartItemApi(
  accessToken: string,
  dishId: string,
  quantity: number,
): Promise<CartDto> {
  return commerceRequest(`${COMMERCE_API_PATHS.cartItems}/${dishId}`, {
    method: 'PATCH',
    accessToken,
    body: { quantity },
  });
}

export async function removeCartItemApi(accessToken: string, dishId: string): Promise<CartDto> {
  return commerceRequest(`${COMMERCE_API_PATHS.cartItems}/${dishId}`, {
    method: 'DELETE',
    accessToken,
  });
}

export async function clearCartApi(accessToken: string): Promise<CartDto> {
  return commerceRequest(COMMERCE_API_PATHS.cart, { method: 'DELETE', accessToken });
}

export async function previewOrderApi(
  accessToken: string,
  input: { max_budget_inr?: number },
): Promise<OrderPreviewDto> {
  return commerceRequest(COMMERCE_API_PATHS.orderPreview, {
    method: 'POST',
    accessToken,
    body: input,
  });
}

export async function approveHighValueApi(
  accessToken: string,
  confirmationId: string,
  challenge: string,
): Promise<{ confirmation_id: string; high_value_approved: true }> {
  return commerceRequest(
    `${COMMERCE_API_PATHS.approveHighValue}/${confirmationId}/approve-high-value`,
    {
      method: 'POST',
      accessToken,
      body: { challenge },
    },
  );
}

export async function placeOrderApi(
  accessToken: string,
  confirmationId: string,
): Promise<OrderDto> {
  return commerceRequest(COMMERCE_API_PATHS.orders, {
    method: 'POST',
    accessToken,
    body: { confirmation_id: confirmationId },
  });
}

export async function fetchOrders(accessToken: string): Promise<{ orders: OrderDto[] }> {
  return commerceRequest(COMMERCE_API_PATHS.orders, { accessToken });
}

export async function fetchOrderById(accessToken: string, orderId: string): Promise<OrderDto> {
  return commerceRequest(`${COMMERCE_API_PATHS.orders}/${orderId}`, { accessToken });
}

export async function cancelOrderApi(
  accessToken: string,
  orderId: string,
  reason?: string,
): Promise<OrderDto> {
  return commerceRequest(`${COMMERCE_API_PATHS.orders}/${orderId}/cancel`, {
    method: 'POST',
    accessToken,
    body: reason ? { reason } : {},
  });
}
