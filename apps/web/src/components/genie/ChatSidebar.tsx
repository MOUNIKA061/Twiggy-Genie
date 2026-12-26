import type { ConversationSummary } from '@twiggy/shared';
import { MessageSquare, Package, Plus, Trash2, User } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../ui/Button.js';

interface ChatSidebarProps {
  conversations: ConversationSummary[];
  activeConversationId?: string | undefined;
  isLoading: boolean;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
}

export function ChatSidebar({
  conversations,
  activeConversationId,
  isLoading,
  onNewChat,
  onSelectConversation,
  onDeleteConversation,
}: ChatSidebarProps) {
  return (
    <aside className="flex h-full flex-col rounded-xl border border-stone-200 bg-white p-3">
      <Button className="w-full" size="sm" onClick={onNewChat}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        New chat
      </Button>

      <div className="mt-4 flex-1 overflow-y-auto">
        <p className="px-2 text-[11px] font-semibold uppercase tracking-wide text-stone-500">
          Conversations
        </p>
        {isLoading ? (
          <div className="mt-2 space-y-2 px-2">
            <div className="h-7 animate-pulse rounded bg-stone-100" />
            <div className="h-7 animate-pulse rounded bg-stone-100" />
          </div>
        ) : conversations.length === 0 ? (
          <p className="mt-2 px-2 text-xs text-stone-500">No conversations yet.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {conversations.map((conv) => {
              const active = conv.id === activeConversationId;
              return (
                <li
                  key={conv.id}
                  className={`group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-xs ${
                    active
                      ? 'bg-brand-50 font-medium text-brand-800'
                      : 'text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    onClick={() => onSelectConversation(conv.id)}
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    <span className="truncate">{conv.title}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete conversation ${conv.title}`}
                    onClick={() => onDeleteConversation(conv.id)}
                    className="rounded p-1 text-stone-400 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mt-4 space-y-1 border-t border-stone-200 pt-3 text-xs">
        <Link
          to="/orders"
          className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-stone-700 hover:bg-stone-100"
        >
          <Package className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />
          Orders
        </Link>
        <Link
          to="/profile"
          className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-stone-700 hover:bg-stone-100"
        >
          <User className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />
          Profile &amp; preferences
        </Link>
      </div>
    </aside>
  );
}
