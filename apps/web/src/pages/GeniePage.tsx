import type { GenieRecommendationItem } from '@twiggy/shared';
import { History, MessageSquare, ShoppingBag, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CartPanel } from '../components/cart/CartPanel.js';
import { ChatComposer } from '../components/genie/ChatComposer.js';
import { ChatSidebar } from '../components/genie/ChatSidebar.js';
import { GenieLiveExperience } from '../components/genie/GenieLiveExperience.js';
import { MessageList } from '../components/genie/MessageList.js';
import { Badge } from '../components/ui/Badge.js';
import { Alert } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { useCart } from '../hooks/useCart.js';
import { useGenieChat } from '../hooks/useGenieChat.js';
import { useVoiceSession } from '../hooks/useVoiceSession.js';
import { buildLocalVoiceWelcome } from '../lib/voiceFormat.js';

export function GeniePage() {
  const { user } = useAuth();
  const { chatId } = useParams();
  // Key strictly by authenticated userId so creating the first conversation and updating
  // the URL via replace:true NEVER unmounts an active streaming/voice session.
  return <GeniePageContent key={user?.id ?? 'anon'} routeChatId={chatId} />;
}

function GeniePageContent({ routeChatId }: { routeChatId?: string | undefined }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { profile } = useAuth();
  const [searchParams] = useSearchParams();
  const isLiveRoute = location.pathname.startsWith('/genie/live');
  const cartState = useCart();
  const genie = useGenieChat(routeChatId, {
    onConversationCreated: (newId) => {
      navigate(isLiveRoute ? `/genie/live/${newId}` : `/genie/${newId}`, { replace: true });
    },
  });
  const voice = useVoiceSession({
    conversationId: genie.activeConversationId,
    pendingApproval: genie.pendingApproval,
    defaultLanguage: profile?.preferences?.language,
    voiceOutputEnabled: profile?.preferences?.voice_output,
    sendMessage: genie.sendMessage,
    submitApproval: genie.submitApproval,
    stopGeneration: genie.stopGeneration,
  });

  const [mobileTab, setMobileTab] = useState<'chat' | 'history' | 'cart'>('chat');
  const [cartExpanded, setCartExpanded] = useState(false);
  const sentPromptRef = useRef<string | null>(null);
  const queuedPrompt = searchParams.get('prompt')?.trim() ?? '';
  const hasRestoredConversation = Boolean(routeChatId) || genie.messages.length > 0;
  const localWelcome = buildLocalVoiceWelcome(profile?.display_name, {
    returning: hasRestoredConversation,
  });
  const hasCartItems = (cartState.cart?.item_count ?? 0) > 0;
  const showDesktopCart = hasCartItems || cartExpanded || Boolean(genie.pendingApproval);

  useEffect(() => {
    const prompt = searchParams.get('prompt')?.trim();
    if (!prompt || sentPromptRef.current === prompt || genie.isStreaming) return;
    sentPromptRef.current = prompt;
    void genie.sendMessage(prompt);
  }, [searchParams, genie]);

  const handleSelectConversation = (id: string) => {
    if (voice.isOpen) voice.endSession();
    genie.selectConversation(id);
    navigate(isLiveRoute ? `/genie/live/${id}` : `/genie/${id}`);
    setMobileTab('chat');
  };

  const handleNewChat = () => {
    if (voice.isOpen) voice.endSession();
    genie.startNewChat();
    navigate(isLiveRoute ? '/genie/live' : '/genie');
    setMobileTab('chat');
  };

  const handleAddRecommendation = (item: GenieRecommendationItem) => {
    void genie.sendMessage(
      `Add ${item.dish_name} (dish_id ${item.dish_id}) from ${item.restaurant_name} to my cart.`,
    );
  };

  const switchToChat = () => {
    if (voice.isOpen) voice.endSession();
    navigate(genie.activeConversationId ? `/genie/${genie.activeConversationId}` : '/genie');
  };

  if (isLiveRoute) {
    return (
      <GenieLiveExperience
        profile={profile}
        cartState={cartState}
        conversations={genie.conversations}
        activeConversationId={genie.activeConversationId}
        isLoadingConversations={genie.isLoadingConversations}
        messages={genie.messages}
        state={voice.state}
        audioLevel={voice.audioLevel}
        needsUserResume={voice.needsUserResume}
        language={voice.language}
        isOpen={voice.isOpen}
        isMicMuted={voice.isMicMuted}
        isSpeakerMuted={voice.isSpeakerMuted}
        interimTranscript={voice.interimTranscript}
        lastUserTranscript={voice.lastUserTranscript}
        lastSpokenReply={voice.lastSpokenReply}
        progressText={genie.progressText}
        errorMessage={voice.errorMessage ?? genie.error?.message}
        speechSupported={voice.speechSupported}
        pendingApproval={genie.pendingApproval}
        isApproving={genie.isApproving}
        welcomeText={localWelcome}
        showWelcome={!queuedPrompt && !hasRestoredConversation}
        onStart={() =>
          void voice.startSession({
            welcomeText: localWelcome,
            greet: !queuedPrompt && !hasRestoredConversation,
          })
        }
        onResume={voice.resumeSession}
        onEnd={voice.endSession}
        onInterrupt={voice.interrupt}
        onToggleMic={voice.toggleMicMute}
        onToggleSpeaker={voice.toggleSpeakerMute}
        onLanguageChange={voice.setLanguage}
        onSwitchToChat={switchToChat}
        onNewChat={handleNewChat}
        onSelectConversation={handleSelectConversation}
        onDeleteConversation={(id) => void genie.deleteConversation(id)}
        onAddRecommendation={handleAddRecommendation}
        onApprovalAction={(confirmationId, action) =>
          void genie.submitApproval(confirmationId, action)
        }
      />
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-brand-600" aria-hidden="true" />
          <div>
            <h1 className="text-xl font-bold tracking-tight text-stone-900">Twiggy Genie</h1>
            <p className="text-xs text-stone-500">Your food-finding companion</p>
          </div>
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
          className={`${mobileTab === 'chat' ? 'flex' : 'hidden'} min-h-[66vh] flex-col overflow-hidden rounded-2xl border border-stone-200 bg-stone-50 surface-shadow lg:flex`}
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

          {genie.isLoadingMessages ? (
            <div className="flex flex-1 items-center justify-center p-6 text-xs text-stone-500">
              Loading conversation…
            </div>
          ) : (
            <MessageList
              messages={genie.messages}
              pendingApproval={genie.pendingApproval}
              progressText={genie.progressText}
              isStreaming={genie.isStreaming}
              isApproving={genie.isApproving}
              onSelectStarter={(prompt) => void genie.sendMessage(prompt)}
              onAddRecommendation={handleAddRecommendation}
              onApprovalAction={(confId, action) => void genie.submitApproval(confId, action)}
            />
          )}

          <div className="border-t border-stone-200 bg-white p-3 sm:p-4">
            <ChatComposer
              isStreaming={genie.isStreaming}
              isVoiceLiveOpen={voice.isOpen}
              onSend={(text) => void genie.sendMessage(text)}
              onStop={genie.stopGeneration}
              onStartVoiceLive={() =>
                navigate(
                  genie.activeConversationId
                    ? `/genie/live/${genie.activeConversationId}`
                    : '/genie/live',
                )
              }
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
