import {
  API_PATHS,
  HealthResponseSchema,
  ReadyResponseSchema,
  StatusResponseSchema,
  type HealthResponse,
  type ReadyResponse,
  type StatusResponse,
} from '@twiggy/shared';
import { frontendEnv } from './env.js';

export class ApiClientError extends Error {
  public readonly statusCode: number | undefined;
  public readonly code: string;

  constructor(message: string, code: string, statusCode?: number) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface EnvelopeShape {
  success?: boolean;
  data?: unknown;
  error?: {
    code?: string;
    message?: string;
  };
}

async function requestJson(
  path: string,
  options: { allowStatuses?: ReadonlyArray<number>; timeoutMs?: number; baseUrl?: string } = {},
): Promise<{ status: number; payload: EnvelopeShape }> {
  const baseUrl = (options.baseUrl ?? frontendEnv.apiBaseUrl).replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000);

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    const isAllowed = options.allowStatuses?.includes(response.status) ?? false;
    let payload: EnvelopeShape;
    try {
      payload = (await response.json()) as EnvelopeShape;
    } catch {
      throw new ApiClientError(
        `Server returned non-JSON response (HTTP ${response.status})`,
        'INVALID_RESPONSE',
        response.status,
      );
    }

    if (!response.ok && !isAllowed) {
      throw new ApiClientError(
        payload.error?.message ?? `Request failed with HTTP ${response.status}`,
        payload.error?.code ?? 'HTTP_ERROR',
        response.status,
      );
    }

    return { status: response.status, payload };
  } catch (error) {
    if (error instanceof ApiClientError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiClientError('Backend request timed out', 'TIMEOUT');
    }
    throw new ApiClientError(
      'Could not reach the Twiggy backend server. Make sure it is running.',
      'NETWORK_ERROR',
    );
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchHealth(baseUrl?: string): Promise<HealthResponse> {
  const { payload } = await requestJson(API_PATHS.health, baseUrl ? { baseUrl } : {});
  return HealthResponseSchema.parse(payload.data);
}

export async function fetchReadiness(
  baseUrl?: string,
): Promise<{ httpStatus: number; data: ReadyResponse }> {
  const { status, payload } = await requestJson(API_PATHS.ready, {
    allowStatuses: [503],
    ...(baseUrl ? { baseUrl } : {}),
  });
  return {
    httpStatus: status,
    data: ReadyResponseSchema.parse(payload.data),
  };
}

export async function fetchStatus(baseUrl?: string): Promise<StatusResponse> {
  const { payload } = await requestJson(API_PATHS.status, baseUrl ? { baseUrl } : {});
  return StatusResponseSchema.parse(payload.data);
}
