import { performance } from 'node:perf_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { GenieStreamEvent, GenieTurnMetrics } from '@twiggy/shared';
import { stepCountIs, streamText, type LanguageModel } from 'ai';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { findProfileByUserId } from '../repositories/profile.repository.js';
import { getCart } from '../services/cart.service.js';
import {
  appendConversationMessage,
  getOrCreateConversation,
  getOwnedConversation,
} from '../services/conversation.service.js';
import { loadActivePendingApproval } from './approvalController.js';
import {
  buildBoundedModelHistory,
  extractLastRecommendations,
  extractLatestConfirmationId,
  formatRecommendationsSummary,
} from './conversationState.js';
import { classifyAiProviderError } from './errors.js';
import { createGenieMcpSession, type GenieMcpSession } from './mcpClient.js';
import { createGeminiModel, estimateModelCostUsd } from './model.js';
import { buildGenieSystemPrompt } from './systemPrompt.js';
import { buildGenieTools, type ToolAdapterResultState } from './toolAdapter.js';

export interface RunGenieTurnOptions {
  env: EnvConfig;
  adminClient: SupabaseClient;
  userId: string;
  conversationId?: string;
  userMessage: string;
  logger: Logger;
  emit: (event: GenieStreamEvent) => void;
  abortSignal?: AbortSignal;
  /** Optional dependency injections for deterministic CI tests (no paid API key required). */
  modelOverride?: LanguageModel;
  modelNameOverride?: string;
  mcpEndpointUrl?: string;
  createMcpSession?: () => Promise<GenieMcpSession>;
  now?: () => Date;
}

function extractTokenCount(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw && typeof raw === 'object' && 'total' in raw) {
    const total = (raw as { total?: unknown }).total;
    if (typeof total === 'number' && Number.isFinite(total)) return total;
  }
  return null;
}

/**
 * Executes a single authenticated Genie conversation turn:
 * 1. Resolves model (fails cleanly with AI_NOT_CONFIGURED if key/model missing).
 * 2. Loads/creates owned conversation & authoritative profile/cart/pending approval.
 * 3. Persists the user message.
 * 4. Opens an ephemeral, user-scoped MCP session against Twiggy's real /mcp endpoint.
 * 5. Discovers tools via MCP, strips unrestricted place_order, and runs bounded streamText loop.
 * 6. Streams incremental text, tool traces, recommendations, cart updates, and approval cards.
 * 7. Persists assistant reply + sanitized metadata and revokes ephemeral MCP token in finally.
 */
export async function runGenieTurn(options: RunGenieTurnOptions): Promise<void> {
  const { env, adminClient, userId, userMessage, logger, emit } = options;
  const nowFn = options.now ?? (() => new Date());
  const turnStart = performance.now();

  const { model, modelName } = options.modelOverride
    ? { model: options.modelOverride, modelName: options.modelNameOverride ?? 'mock-model' }
    : createGeminiModel(env);

  // Resolve/create conversation owned by authenticated user.
  const conversation = await getOrCreateConversation(
    adminClient,
    userId,
    options.conversationId,
    userMessage,
  );
  emit({ type: 'conversation', conversationId: conversation.id, title: conversation.title });

  // Load bounded history, authoritative profile, and live cart in parallel.
  const [detail, profile, activeCart] = await Promise.all([
    getOwnedConversation(adminClient, userId, conversation.id),
    findProfileByUserId(adminClient, userId),
    getCart(adminClient, userId, nowFn()),
  ]);

  const lastRecommendations = extractLastRecommendations(detail.messages);
  const latestConfId = extractLatestConfirmationId(detail.messages);
  const pendingApproval = await loadActivePendingApproval(
    adminClient,
    userId,
    conversation.id,
    latestConfId,
    env.HIGH_VALUE_ORDER_THRESHOLD,
    nowFn(),
  );

  // Persist incoming user message.
  await appendConversationMessage(
    adminClient,
    userId,
    conversation.id,
    { role: 'user', content: userMessage },
    nowFn(),
  );

  const activeCartSummary =
    activeCart.items.length === 0
      ? 'empty'
      : `${activeCart.restaurant?.name ?? 'Unknown'} (${activeCart.items.map((i) => `${i.name} [${i.dish_id}] x${i.quantity}`).join(', ')}), total=₹${activeCart.total_inr}, ETA=${activeCart.estimated_delivery_minutes ?? 'unknown'}m`;

  const pendingApprovalSummary = pendingApproval
    ? `confirmation_id=${pendingApproval.confirmation_id}, state=${pendingApproval.state}, total=₹${pendingApproval.total_inr}, expires_at=${pendingApproval.expires_at}`
    : 'none';

  const systemPrompt = buildGenieSystemPrompt({
    profile,
    activeCartSummary,
    lastRecommendationsSummary: formatRecommendationsSummary(lastRecommendations),
    pendingApprovalSummary,
  });

  const modelMessages = [
    ...buildBoundedModelHistory(detail.messages),
    { role: 'user' as const, content: userMessage },
  ];

  const toolState: ToolAdapterResultState = {
    recommendations: [],
    lastCart: null,
    pendingApproval: null,
    toolTrace: [],
    toolCallCount: 0,
    totalToolDurationMs: 0,
  };

  const timeoutController = new AbortController();
  const timeoutHandle = setTimeout(() => timeoutController.abort(), env.GENIE_REQUEST_TIMEOUT_MS);
  const combinedSignal = options.abortSignal
    ? AbortSignal.any([options.abortSignal, timeoutController.signal])
    : timeoutController.signal;

  let mcpSession: GenieMcpSession | null = null;
  let capturedProviderError: unknown = null;
  let assistantText = '';
  let ttftMs: number | null = null;
  const modelStart = performance.now();

  try {
    mcpSession = options.createMcpSession
      ? await options.createMcpSession()
      : await createGenieMcpSession({
          env,
          adminClient,
          userId,
          ...(options.mcpEndpointUrl ? { mcpEndpointUrl: options.mcpEndpointUrl } : {}),
          now: nowFn(),
        });

    const tools = await buildGenieTools({
      mcpSession,
      adminClient,
      userId,
      conversationId: conversation.id,
      emit,
      state: toolState,
      now: nowFn,
    });

    const result = streamText({
      model,
      system: systemPrompt,
      messages: modelMessages,
      tools,
      maxOutputTokens: env.GENIE_MAX_OUTPUT_TOKENS,
      stopWhen: stepCountIs(env.GENIE_MAX_STEPS),
      abortSignal: combinedSignal,
      onError: ({ error }) => {
        capturedProviderError = error;
      },
    });

    for await (const delta of result.textStream) {
      if (ttftMs === null) {
        ttftMs = Math.round((performance.now() - turnStart) * 100) / 100;
      }
      assistantText += delta;
      emit({ type: 'text_delta', delta });
    }

    const [steps, usage] = await Promise.all([result.steps, result.totalUsage]);
    const stepCount = Array.isArray(steps) ? steps.length : 1;
    const inputTokens = extractTokenCount(usage?.inputTokens);
    const outputTokens = extractTokenCount(usage?.outputTokens);

    if (!assistantText.trim()) {
      assistantText = toolState.pendingApproval
        ? 'I prepared your order preview below. Please review the details and click Confirm to place the order.'
        : 'Done! Let me know what you would like to do next.';
      emit({ type: 'text_delta', delta: assistantText });
    }

    const totalMs = Math.round((performance.now() - turnStart) * 100) / 100;
    const modelDurationMs = Math.max(
      0,
      Math.round((performance.now() - modelStart - toolState.totalToolDurationMs) * 100) / 100,
    );
    const { costUsd, pricingNote } = estimateModelCostUsd(modelName, inputTokens, outputTokens);

    const metrics: GenieTurnMetrics = {
      ttft_ms: ttftMs,
      total_ms: totalMs,
      model_duration_ms: modelDurationMs,
      tool_duration_ms: Math.round(toolState.totalToolDurationMs * 100) / 100,
      tool_call_count: toolState.toolCallCount,
      step_count: stepCount,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      estimated_cost_usd: costUsd,
      model: modelName,
      pricing_note: pricingNote,
    };

    const savedAssistant = await appendConversationMessage(
      adminClient,
      userId,
      conversation.id,
      {
        role: 'assistant',
        content: assistantText,
        metadata: {
          tool_trace: toolState.toolTrace,
          ...(toolState.recommendations.length > 0
            ? { recommendations: toolState.recommendations }
            : {}),
          ...(toolState.pendingApproval
            ? { confirmation_id: toolState.pendingApproval.confirmation_id }
            : {}),
          metrics,
        },
      },
      nowFn(),
    );

    logger.info(
      {
        userId,
        conversationId: conversation.id,
        model: modelName,
        ttftMs,
        totalMs,
        toolCallCount: toolState.toolCallCount,
        stepCount,
        inputTokens,
        outputTokens,
      },
      'Genie turn completed',
    );

    emit({
      type: 'done',
      conversationId: conversation.id,
      messageId: savedAssistant.id,
      metrics,
    });
  } catch (err) {
    const classified = classifyAiProviderError(capturedProviderError ?? err);
    logger.warn(
      {
        userId,
        conversationId: conversation.id,
        errorCode: classified.code,
        toolCallCount: toolState.toolCallCount,
      },
      'Genie turn failed',
    );
    emit({
      type: 'error',
      code: classified.code,
      message: classified.message,
      recoverable: classified.recoverable,
    });
  } finally {
    clearTimeout(timeoutHandle);
    if (mcpSession) {
      await mcpSession.close();
    }
  }
}
