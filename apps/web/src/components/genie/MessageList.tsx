import type { ApprovalAction, GenieApprovalPreview, GenieRecommendationItem } from '@twiggy/shared';
import { Loader2, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { GenieChatItem } from '../../hooks/useGenieChat.js';
import { ApprovalCard } from './ApprovalCard.js';
import { RecommendationList } from './RecommendationList.js';
import { ToolCallTrace } from './ToolCallTrace.js';

const STARTER_PROMPTS = [
  'Show me vegetarian food under ₹300',
  'Find spicy dishes with no peanuts',
  'Check my current cart',
  'Where is my latest order?',
];

interface MessageListProps {
  messages: GenieChatItem[];
  pendingApproval: GenieApprovalPreview | null;
  isStreaming: boolean;
  isApproving: boolean;
  onSelectStarter: (prompt: string) => void;
  onAddRecommendation: (item: GenieRecommendationItem) => void;
  onApprovalAction: (confirmationId: string, action: ApprovalAction) => void;
}

export function MessageList({
  messages,
  pendingApproval,
  isStreaming,
  isApproving,
  onSelectStarter,
  onAddRecommendation,
  onApprovalAction,
}: MessageListProps) {
  if (messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-100 text-brand-700">
          <Sparkles className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-stone-900">Ask Genie what to order</h2>
        <p className="mt-1 max-w-md text-sm text-stone-600">
          I search real Twiggy restaurants via MCP, respect your diet and allergies, and always wait
          for your explicit approval before placing an order.
        </p>
        <div className="mt-5 grid w-full max-w-lg gap-2 sm:grid-cols-2">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onSelectStarter(prompt)}
              className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-left text-xs font-medium text-stone-700 transition hover:border-brand-300 hover:bg-brand-50 hover:text-brand-800"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-4 overflow-y-auto p-4">
      {messages.map((msg) => (
        <div
          key={msg.id}
          className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
        >
          <div
            className={`max-w-[90%] rounded-2xl px-4 py-3 text-sm sm:max-w-[82%] ${
              msg.role === 'user'
                ? 'bg-brand-600 text-white'
                : 'border border-stone-200 bg-white text-stone-900'
            }`}
          >
            {msg.role === 'assistant' && msg.toolTrace && msg.toolTrace.length > 0 ? (
              <ToolCallTrace items={msg.toolTrace} />
            ) : null}

            <div className="whitespace-pre-wrap leading-relaxed">
              {msg.content}
              {msg.isStreaming ? (
                <Loader2
                  className="ml-1.5 inline h-3.5 w-3.5 animate-spin text-brand-600"
                  aria-label="Streaming"
                />
              ) : null}
            </div>

            {msg.role === 'assistant' && msg.recommendations && msg.recommendations.length > 0 ? (
              <RecommendationList
                items={msg.recommendations}
                onAddItem={onAddRecommendation}
                disabled={isStreaming}
              />
            ) : null}

            {msg.order ? (
              <Link
                to={`/orders/${msg.order.id}`}
                className="mt-2 inline-block text-xs font-semibold text-brand-700 underline"
              >
                Track order #{msg.order.id.slice(0, 8)} →
              </Link>
            ) : null}

            {msg.role === 'assistant' && msg.metrics ? (
              <p className="mt-2 text-[10px] tabular-nums text-stone-400">
                {Math.round(msg.metrics.total_ms)} ms · {msg.metrics.tool_call_count} tool call
                {msg.metrics.tool_call_count === 1 ? '' : 's'}
                {msg.metrics.input_tokens !== null && msg.metrics.output_tokens !== null
                  ? ` · ${msg.metrics.input_tokens}/${msg.metrics.output_tokens} tok`
                  : ''}
                {msg.metrics.estimated_cost_usd !== null
                  ? ` · ~$${msg.metrics.estimated_cost_usd.toFixed(5)}`
                  : ''}
              </p>
            ) : null}
          </div>
        </div>
      ))}

      {pendingApproval ? (
        <ApprovalCard
          preview={pendingApproval}
          isSubmitting={isApproving}
          onAction={onApprovalAction}
        />
      ) : null}
    </div>
  );
}
