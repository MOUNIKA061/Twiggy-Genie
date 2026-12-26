import type { GenieToolTraceItem } from '@twiggy/shared';
import { CheckCircle2, ChevronDown, ChevronRight, Loader2, XCircle } from 'lucide-react';
import { useState } from 'react';

interface ToolCallTraceProps {
  items: GenieToolTraceItem[];
}

export function ToolCallTrace({ items }: ToolCallTraceProps) {
  const [expanded, setExpanded] = useState(false);

  if (items.length === 0) return null;

  return (
    <div className="mb-2 rounded-lg border border-stone-200 bg-stone-50/80 text-xs text-stone-700">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between px-3 py-2 text-left font-medium hover:bg-stone-100/80"
        aria-expanded={expanded}
      >
        <span className="flex items-center gap-2">
          {items.some((i) => i.status === 'running') ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-600" aria-hidden="true" />
          ) : items.some((i) => i.status === 'failed') ? (
            <XCircle className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
          )}
          <span>
            {items.length} tool step{items.length === 1 ? '' : 's'}
            {items[items.length - 1]?.summary ? ` · ${items[items.length - 1]?.summary}` : ''}
          </span>
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />
        )}
      </button>

      {expanded ? (
        <ul className="divide-y divide-stone-200 border-t border-stone-200">
          {items.map((item) => (
            <li key={item.call_id} className="space-y-1 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-stone-800">
                  {item.label}{' '}
                  <code className="rounded bg-stone-200/70 px-1 py-0.5 text-[10px] text-stone-700">
                    {item.tool_name}
                  </code>
                </span>
                <span className="shrink-0 tabular-nums text-[11px] text-stone-500">
                  {item.status === 'running'
                    ? 'running…'
                    : item.duration_ms !== undefined
                      ? `${Math.round(item.duration_ms)} ms`
                      : item.status}
                </span>
              </div>
              {item.summary ? (
                <p className={item.status === 'failed' ? 'text-rose-700' : 'text-stone-600'}>
                  {item.summary}
                </p>
              ) : null}
              {item.args_preview && Object.keys(item.args_preview).length > 0 ? (
                <pre className="overflow-x-auto rounded bg-stone-100 p-1.5 text-[10px] text-stone-700">
                  {JSON.stringify(item.args_preview)}
                </pre>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
