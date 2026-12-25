import {
  API_PATHS,
  CreateMcpTokenResponseSchema,
  HealthResponseSchema,
  McpTokenListResponseSchema,
  ProfileResponseSchema,
  ReadyResponseSchema,
  RevokeMcpTokenResponseSchema,
  StatusResponseSchema,
  type CreateMcpTokenRequest,
  type CreateMcpTokenResponse,
  type HealthResponse,
  type McpTokenListResponse,
  type ProfileResponse,
  type ReadyResponse,
  type RevokeMcpTokenResponse,
  type StatusResponse,
  type UpdateProfileRequest,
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

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  accessToken?: string;
  allowStatuses?: ReadonlyArray<number>;
  timeoutMs?: number;
  baseUrl?: string;
}

async function requestJson(
  path: string,
  options: RequestOptions = {},
): Promise<{ status: number; payload: EnvelopeShape }> {
  const baseUrl = (options.baseUrl ?? frontendEnv.apiBaseUrl).replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }

  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      ...(body !== undefined ? { body } : {}),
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

export async function fetchOwnProfile(accessToken: string): Promise<ProfileResponse> {
  const { payload } = await requestJson(API_PATHS.profile, { accessToken });
  return ProfileResponseSchema.parse(payload.data);
}

export async function patchOwnProfile(
  accessToken: string,
  updates: UpdateProfileRequest,
): Promise<ProfileResponse> {
  const { payload } = await requestJson(API_PATHS.profile, {
    method: 'PATCH',
    accessToken,
    body: updates,
  });
  return ProfileResponseSchema.parse(payload.data);
}

export async function createMcpTokenApi(
  accessToken: string,
  input: CreateMcpTokenRequest,
): Promise<CreateMcpTokenResponse> {
  const { payload } = await requestJson(API_PATHS.mcpToken, {
    method: 'POST',
    accessToken,
    body: input,
  });
  return CreateMcpTokenResponseSchema.parse(payload.data);
}

export async function listMcpTokensApi(accessToken: string): Promise<McpTokenListResponse> {
  const { payload } = await requestJson(API_PATHS.mcpTokens, { accessToken });
  return McpTokenListResponseSchema.parse(payload.data);
}

export async function revokeMcpTokenApi(
  accessToken: string,
  tokenId: string,
): Promise<RevokeMcpTokenResponse> {
  const { payload } = await requestJson(`${API_PATHS.mcpToken}/${encodeURIComponent(tokenId)}`, {
    method: 'DELETE',
    accessToken,
  });
  return RevokeMcpTokenResponseSchema.parse(payload.data);
}
