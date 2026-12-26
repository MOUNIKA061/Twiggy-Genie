import type { ApprovalAction, GenieApprovalPreview, GenieRecommendationItem } from '@twiggy/shared';
import { Loader2, Package, Sparkles } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { Link } from 'react-router-dom';
import type { GenieChatItem } from '../../hooks/useGenieChat.js';
import { Badge } from '../ui/Badge.js';
import { ApprovalCard } from './ApprovalCard.js';
import { RecommendationList } from './RecommendationList.js';
import { ToolCallTrace } from './ToolCallTrace.js';

const STARTER_PROMPTS = [
  'Suggest vegetarian food under ₹300',
  'Find the highest-rated spicy dish under ₹350',
  'Where is my order?',
  'Check my current cart',
];

interface MessageListProps {
  messages: GenieChatItem[];
  pendingApproval: GenieApprovalPreview | null;
  progressText?: string | null | undefined;
  isStreaming: boolean;
  isApproving: boolean;
  onSelectStarter: (prompt: string) => void;
  onAddRecommendation: (item: GenieRecommendationItem) => void;
  onApprovalAction: (confirmationId: string, action: ApprovalAction) => void;
}

export function MessageList({
  messages,
  pendingApproval,
  progressText,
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
          I search real Twiggy restaurants across multiple menus via MCP, respect your diet and
          allergies, track orders live, and always wait for your explicit approval before checkout.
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
            className={`max-w-[92%] rounded-2xl px-4 py-3 text-sm sm:max-w-[85%] ${
              msg.role === 'user'
                ? 'bg-brand-600 text-white'
                : 'border border-stone-200 bg-white text-stone-900'
            }`}
          >
            {msg.role === 'assistant' && msg.toolTrace && msg.toolTrace.length > 0 ? (
              <ToolCallTrace items={msg.toolTrace} />
            ) : null}

            {msg.role === 'assistant' && msg.fallbackNotice ? (
              <div className="mb-2">
                <Badge variant="warning">{msg.fallbackNotice}</Badge>
              </div>
            ) : null}

            {msg.role === 'assistant' ? (
              <div className="space-y-1.5 leading-relaxed">
                <ReactMarkdown
                  skipHtml
                  components={{
                    h1: ({ children }) => (
                      <h3 className="mt-2 text-sm font-semibold text-stone-900">{children}</h3>
                    ),
                    h2: ({ children }) => (
                      <h3 className="mt-2 text-sm font-semibold text-stone-900">{children}</h3>
                    ),
                    h3: ({ children }) => (
                      <h4 className="mt-2 text-sm font-semibold text-stone-900">{children}</h4>
                    ),
                    p: ({ children }) => <p className="my-1 leading-relaxed">{children}</p>,
                    ul: ({ children }) => (
                      <ul className="my-1 list-disc space-y-0.5 pl-5">{children}</ul>
                    ),
                    ol: ({ children }) => (
                      <ol className="my-1 list-decimal space-y-0.5 pl-5">{children}</ol>
                    ),
                    li: ({ children }) => <li className="leading-relaxed">{children}</li>,
                    strong: ({ children }) => (
                      <strong className="font-semibold text-stone-900">{children}</strong>
                    ),
                    code: ({ children }) => (
                      <code className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[12px] text-stone-800">
                        {children}
                      </code>
                    ),
                  }}
                >
                  {msg.content}
                </ReactMarkdown>
                {msg.isStreaming && !msg.content ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-stone-500">
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-brand-600"
                      aria-hidden="true"
                    />
                    {progressText ?? 'Thinking…'}
                  </span>
                ) : msg.isStreaming ? (
                  <Loader2
                    className="ml-1.5 inline h-3.5 w-3.5 animate-spin text-brand-600"
                    aria-label="Streaming"
                  />
                ) : null}
              </div>
            ) : (
              <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>
            )}

            {msg.role === 'assistant' && msg.recommendations && msg.recommendations.length > 0 ? (
              <RecommendationList
                items={msg.recommendations}
                onAddItem={onAddRecommendation}
                disabled={isStreaming}
              />
            ) : null}

            {msg.role === 'assistant' && msg.orders && msg.orders.length > 0 ? (
              <div className="mt-3 space-y-2">
                {msg.orders.map((ord) => (
                  <Link
                    key={ord.id}
                    to={`/orders/${ord.id}`}
                    className="flex items-center justify-between gap-3 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs transition hover:border-brand-300 hover:bg-brand-50/40"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Package className="h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-stone-900">
                          {ord.restaurant_name ?? ord.restaurant_id}
                        </p>
                        <p className="truncate text-stone-500">
                          ₹{ord.total_inr} · #{ord.id.slice(0, 8)} · Est. ~
                          {ord.estimated_delivery_minutes}m
                        </p>
                      </div>
                    </div>
                    <Badge
                      variant={
                        ord.status === 'DELIVERED'
                          ? 'success'
                          : ord.status === 'CANCELLED'
                            ? 'danger'
                            : 'brand'
                      }
                    >
                      {ord.status}
                    </Badge>
                  </Link>
                ))}
              </div>
            ) : null}

            {msg.order ? (
              <Link
                to={`/orders/${msg.order.id}`}
                className="mt-2 inline-block text-xs font-semibold text-brand-700 underline"
              >
                Track order #{msg.order.id.slice(0, 8)} live →
              </Link>
            ) : null}

            {msg.role === 'assistant' && msg.metrics ? (
              <p className="mt-2 text-[10px] tabular-nums text-stone-400">
                {Math.round(msg.metrics.total_ms)} ms · {msg.metrics.tool_call_count} tool call
                {msg.metrics.tool_call_count === 1 ? '' : 's'}
                {msg.metrics.provider ? ` · ${msg.metrics.provider}` : ''}
                {msg.metrics.fallback_used ? ' (fallback)' : ''}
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
