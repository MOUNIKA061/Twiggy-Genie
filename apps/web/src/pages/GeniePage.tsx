import type { GenieRecommendationItem } from '@twiggy/shared';
import { History, MessageSquare, ShoppingBag, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CartPanel } from '../components/cart/CartPanel.js';
import { ChatComposer } from '../components/genie/ChatComposer.js';
import { ChatSidebar } from '../components/genie/ChatSidebar.js';
import { MessageList } from '../components/genie/MessageList.js';
import { Badge } from '../components/ui/Badge.js';
import { Alert } from '../components/ui/Field.js';
import { useCart } from '../hooks/useCart.js';
import { useGenieChat } from '../hooks/useGenieChat.js';

export function GeniePage() {
  const { chatId } = useParams();
  // Remount GeniePage content cleanly when switching URL chatId directly.
  return <GeniePageContent key={chatId ?? 'new'} initialChatId={chatId} />;
}

function GeniePageContent({ initialChatId }: { initialChatId?: string | undefined }) {
  const navigate = useNavigate();
  const cartState = useCart();
  const genie = useGenieChat(initialChatId);
  const [mobileTab, setMobileTab] = useState<'chat' | 'history' | 'cart'>('chat');

  const handleSelectConversation = (id: string) => {
    genie.selectConversation(id);
    navigate(`/genie/${id}`);
    setMobileTab('chat');
  };

  const handleNewChat = () => {
    genie.startNewChat();
    navigate('/genie');
    setMobileTab('chat');
  };

  const handleAddRecommendation = (item: GenieRecommendationItem) => {
    // Route through validated Genie turn so MCP safety rules stay authoritative.
    void genie.sendMessage(
      `Add ${item.dish_name} (dish_id ${item.dish_id}) from ${item.restaurant_name} to my cart.`,
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-brand-600" aria-hidden="true" />
          <h1 className="text-xl font-bold tracking-tight text-stone-900">Twiggy Genie</h1>
          <Badge variant="brand">MCP-powered</Badge>
        </div>
        <div className="flex gap-1 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileTab('history')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium ${
              mobileTab === 'history' ? 'bg-brand-50 text-brand-700' : 'bg-white text-stone-600'
            }`}
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            Chats
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('chat')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium ${
              mobileTab === 'chat' ? 'bg-brand-50 text-brand-700' : 'bg-white text-stone-600'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            Genie
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('cart')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium ${
              mobileTab === 'cart' ? 'bg-brand-50 text-brand-700' : 'bg-white text-stone-600'
            }`}
          >
            <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
            Cart ({cartState.cart?.item_count ?? 0})
          </button>
        </div>
      </div>

      {genie.error ? (
        <Alert variant="error">
          <strong>{genie.error.code ? `${genie.error.code}: ` : ''}</strong>
          {genie.error.message}
        </Alert>
      ) : null}

      <div className="grid min-h-[70vh] gap-4 lg:grid-cols-[240px_1fr_320px]">
        <div className={`${mobileTab === 'history' ? 'block' : 'hidden'} lg:block`}>
          <ChatSidebar
            conversations={genie.conversations}
            activeConversationId={genie.activeConversationId}
            isLoading={genie.isLoadingConversations}
            onNewChat={handleNewChat}
            onSelectConversation={handleSelectConversation}
            onDeleteConversation={(id) => void genie.deleteConversation(id)}
          />
        </div>

        <section
          className={`${mobileTab === 'chat' ? 'flex' : 'hidden'} flex-col overflow-hidden rounded-xl border border-stone-200 bg-stone-50 lg:flex`}
        >
          <MessageList
            messages={genie.messages}
            pendingApproval={genie.pendingApproval}
            isStreaming={genie.isStreaming}
            isApproving={genie.isApproving}
            onSelectStarter={(prompt) => void genie.sendMessage(prompt)}
            onAddRecommendation={handleAddRecommendation}
            onApprovalAction={(confId, action) => void genie.submitApproval(confId, action)}
          />
          <div className="border-t border-stone-200 bg-white p-3">
            <ChatComposer
              isStreaming={genie.isStreaming}
              onSend={(text) => void genie.sendMessage(text)}
              onStop={genie.stopGeneration}
            />
          </div>
        </section>

        <div className={`${mobileTab === 'cart' ? 'block' : 'hidden'} lg:block`}>
          <CartPanel cartState={cartState} />
        </div>
      </div>
    </div>
  );
}
