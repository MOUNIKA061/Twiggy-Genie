import {
  GENIE_API_PATHS,
  type ApprovalAction,
  type ConversationDetailResponse,
  type ConversationSummary,
  type GenieApprovalState,
  type GenieStreamEvent,
  type OrderDto,
} from '@twiggy/shared';
import { ApiClientError } from './api.js';
import { frontendEnv } from './env.js';

interface Envelope<T> {
  success?: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

async function genieJsonRequest<T>(
  path: string,
  accessToken: string,
  options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };
  const init: RequestInit = { method: options.method ?? 'GET', headers };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  const res = await fetch(`${frontendEnv.apiBaseUrl}${path}`, init);
  const payload = (await res.json()) as Envelope<T>;

  if (!res.ok || payload.success === false || payload.data === undefined) {
    throw new ApiClientError(
      payload.error?.message ?? `Request failed with HTTP ${res.status}`,
      payload.error?.code ?? 'HTTP_ERROR',
      res.status,
    );
  }
  return payload.data;
}

export async function fetchConversations(
  accessToken: string,
): Promise<{ conversations: ConversationSummary[] }> {
  return genieJsonRequest(GENIE_API_PATHS.conversations, accessToken);
}

export async function fetchConversationDetail(
  accessToken: string,
  conversationId: string,
): Promise<ConversationDetailResponse> {
  return genieJsonRequest(`${GENIE_API_PATHS.conversations}/${conversationId}`, accessToken);
}

export async function deleteConversationApi(
  accessToken: string,
  conversationId: string,
): Promise<{ id: string; deleted: true }> {
  return genieJsonRequest(`${GENIE_API_PATHS.conversations}/${conversationId}`, accessToken, {
    method: 'DELETE',
  });
}

export async function approveConversationOrderApi(
  accessToken: string,
  conversationId: string,
  input: { confirmation_id: string; action: ApprovalAction },
): Promise<{
  state: GenieApprovalState;
  order?: OrderDto;
  confirmation_id: string;
  high_value_approved?: boolean;
}> {
  return genieJsonRequest(
    `${GENIE_API_PATHS.conversations}/${conversationId}/approve`,
    accessToken,
    {
      method: 'POST',
      body: input,
    },
  );
}

/**
 * Streams typed SSE GenieStreamEvents from POST /api/chat.
 */
export async function streamGenieChat(options: {
  accessToken: string;
  message: string;
  conversationId?: string;
  turnId: string;
  signal: AbortSignal;
  onEvent: (event: GenieStreamEvent) => void;
}): Promise<void> {
  const res = await fetch(`${frontendEnv.apiBaseUrl}${GENIE_API_PATHS.chat}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      message: options.message,
      turn_id: options.turnId,
      ...(options.conversationId ? { conversation_id: options.conversationId } : {}),
    }),
    signal: options.signal,
  });

  if (!res.ok) {
    let code = 'HTTP_ERROR';
    let message = `Chat request failed with HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as Envelope<never>;
      code = errBody.error?.code ?? code;
      message = errBody.error?.message ?? message;
    } catch {
      // Fallback to default message.
    }
    throw new ApiClientError(message, code, res.status);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new ApiClientError('Streaming response body unavailable', 'STREAM_UNAVAILABLE', 502);
  }

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const dataLine = block
        .split('\n')
        .find((line) => line.startsWith('data:'))
        ?.slice(5)
        .trim();
      if (!dataLine) continue;
      try {
        const event = JSON.parse(dataLine) as GenieStreamEvent;
        options.onEvent(event);
      } catch {
        // Ignore malformed frame without crashing active stream.
      }
    }
  }
}
