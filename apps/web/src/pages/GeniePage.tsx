import type { GenieRecommendationItem } from '@twiggy/shared';
import { History, MessageSquare, ShoppingBag, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CartPanel } from '../components/cart/CartPanel.js';
import { ChatComposer } from '../components/genie/ChatComposer.js';
import { ChatSidebar } from '../components/genie/ChatSidebar.js';
import { MessageList } from '../components/genie/MessageList.js';
import { VoiceMode } from '../components/genie/VoiceMode.js';
import { Badge } from '../components/ui/Badge.js';
import { Alert } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { useCart } from '../hooks/useCart.js';
import { useGenieChat } from '../hooks/useGenieChat.js';
import { useVoiceSession } from '../hooks/useVoiceSession.js';

export function GeniePage() {
  const { user } = useAuth();
  const { chatId } = useParams();
  // Key strictly by authenticated userId so creating the first conversation and updating
  // the URL via replace:true NEVER unmounts an active streaming/voice session.
  return <GeniePageContent key={user?.id ?? 'anon'} routeChatId={chatId} />;
}

function GeniePageContent({ routeChatId }: { routeChatId?: string | undefined }) {
  const navigate = useNavigate();
  const cartState = useCart();
  const genie = useGenieChat(routeChatId, {
    onConversationCreated: (newId) => {
      navigate(`/genie/${newId}`, { replace: true });
    },
  });
  const voice = useVoiceSession({
    conversationId: genie.activeConversationId,
    pendingApproval: genie.pendingApproval,
    sendMessage: genie.sendMessage,
    submitApproval: genie.submitApproval,
    stopGeneration: genie.stopGeneration,
  });

  const [mobileTab, setMobileTab] = useState<'chat' | 'history' | 'cart'>('chat');
  const [cartExpanded, setCartExpanded] = useState(false);
  const hasCartItems = (cartState.cart?.item_count ?? 0) > 0;
  const showDesktopCart = hasCartItems || cartExpanded || Boolean(genie.pendingApproval);

  const handleSelectConversation = (id: string) => {
    if (voice.isOpen) voice.endSession();
    genie.selectConversation(id);
    navigate(`/genie/${id}`);
    setMobileTab('chat');
  };

  const handleNewChat = () => {
    if (voice.isOpen) voice.endSession();
    genie.startNewChat();
    navigate('/genie');
    setMobileTab('chat');
  };

  const handleAddRecommendation = (item: GenieRecommendationItem) => {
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
          {voice.isOpen ? <Badge variant="success">Live Voice</Badge> : null}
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

      <div
        className={`grid min-h-[70vh] gap-4 ${
          showDesktopCart ? 'lg:grid-cols-[240px_1fr_320px]' : 'lg:grid-cols-[240px_1fr]'
        }`}
      >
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
          <div className="hidden items-center justify-end border-b border-stone-200 bg-white px-3 py-1.5 lg:flex">
            {!showDesktopCart ? (
              <button
                type="button"
                onClick={() => setCartExpanded(true)}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900"
              >
                <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
                Cart (0)
              </button>
            ) : !hasCartItems ? (
              <button
                type="button"
                onClick={() => setCartExpanded(false)}
                className="text-xs text-stone-500 hover:text-stone-800"
              >
                Hide empty cart
              </button>
            ) : null}
          </div>

          {voice.isOpen ? (
            <VoiceMode
              state={voice.state}
              language={voice.language}
              isMicMuted={voice.isMicMuted}
              isSpeakerMuted={voice.isSpeakerMuted}
              interimTranscript={voice.interimTranscript}
              lastUserTranscript={voice.lastUserTranscript}
              lastSpokenReply={voice.lastSpokenReply}
              progressText={genie.progressText}
              errorMessage={voice.errorMessage}
              speechSupported={voice.speechSupported}
              synthesisSupported={voice.synthesisSupported}
              pendingApproval={genie.pendingApproval}
              isApproving={genie.isApproving}
              onLanguageChange={voice.setLanguage}
              onToggleMic={voice.toggleMicMute}
              onToggleSpeaker={voice.toggleSpeakerMute}
              onInterrupt={voice.interrupt}
              onEnd={voice.endSession}
              onApprovalAction={(confId, action) => void genie.submitApproval(confId, action)}
            />
          ) : null}

          {genie.isLoadingMessages ? (
            <div className="flex flex-1 items-center justify-center p-6 text-xs text-stone-500">
              Loading conversation…
            </div>
          ) : (
            <MessageList
              messages={genie.messages}
              pendingApproval={voice.isOpen ? null : genie.pendingApproval}
              progressText={genie.progressText}
              isStreaming={genie.isStreaming}
              isApproving={genie.isApproving}
              onSelectStarter={(prompt) => void genie.sendMessage(prompt)}
              onAddRecommendation={handleAddRecommendation}
              onApprovalAction={(confId, action) => void genie.submitApproval(confId, action)}
            />
          )}

          <div className="border-t border-stone-200 bg-white p-3">
            <ChatComposer
              isStreaming={genie.isStreaming}
              isVoiceLiveOpen={voice.isOpen}
              onSend={(text) => void genie.sendMessage(text)}
              onStop={genie.stopGeneration}
              onStartVoiceLive={() => void voice.startSession()}
            />
          </div>
        </section>

        <div
          className={`${mobileTab === 'cart' ? 'block' : 'hidden'} ${
            showDesktopCart ? 'lg:block' : 'lg:hidden'
          }`}
        >
          <CartPanel cartState={cartState} />
        </div>
      </div>
    </div>
  );
}
