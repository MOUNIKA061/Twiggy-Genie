import type {
  GenieApprovalPreview,
  GenieRecommendationItem,
  OrderDto,
  ProfileResponse,
} from '@twiggy/shared';
import {
  History,
  MessageSquareText,
  Mic,
  MicOff,
  ShoppingBag,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CartHookState } from '../cart/CartPanel.js';
import { CartPanel } from '../cart/CartPanel.js';
import type { GenieChatItem } from '../../hooks/useGenieChat.js';
import type { VoiceLanguageOption, VoiceSessionState } from '../../lib/voiceFormat.js';
import {
  isVoiceDiagnosticsEnabled,
  subscribeVoiceDiagnostics,
  type VoiceDiagnosticEntry,
} from '../../lib/voiceDiagnostics.js';
import { Button } from '../ui/Button.js';
import { ApprovalCard } from './ApprovalCard.js';
import { ChatSidebar } from './ChatSidebar.js';
import { LiveOrderCard } from './LiveOrderCard.js';
import { RecommendationList } from './RecommendationList.js';
import { VoiceOrb } from './VoiceOrb.js';

interface GenieLiveExperienceProps {
  profile: ProfileResponse | null;
  cartState: CartHookState;
  conversations: Array<{ id: string; title: string; created_at: string; updated_at: string }>;
  activeConversationId: string | undefined;
  isLoadingConversations: boolean;
  messages: GenieChatItem[];
  state: VoiceSessionState;
  audioLevel: number;
  needsUserResume: boolean;
  language: VoiceLanguageOption;
  isOpen: boolean;
  isMicMuted: boolean;
  isSpeakerMuted: boolean;
  interimTranscript: string;
  lastUserTranscript: string;
  lastSpokenReply: string;
  progressText?: string | null;
  errorMessage?: string | null | undefined;
  speechSupported: boolean;
  pendingApproval: GenieApprovalPreview | null;
  isApproving: boolean;
  welcomeText: string;
  showWelcome: boolean;
  onStart: () => void;
  onResume: () => void;
  onEnd: () => void;
  onInterrupt: () => void;
  onToggleMic: () => void;
  onToggleSpeaker: () => void;
  onLanguageChange: (language: VoiceLanguageOption) => void;
  onSwitchToChat: () => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onAddRecommendation: (item: GenieRecommendationItem) => void;
  onApprovalAction: (
    confirmationId: string,
    action: 'approve_high_value' | 'confirm_order' | 'decline_order',
  ) => void;
}

function latestRecommendations(messages: GenieChatItem[]) {
  const source = [...messages]
    .reverse()
    .find((message) => (message.recommendations?.length ?? 0) > 0)?.recommendations;
  return (source ?? [])
    .slice()
    .sort(
      (a, b) =>
        Number(Boolean(b.is_best_pick)) - Number(Boolean(a.is_best_pick)) || a.rank - b.rank,
    )
    .slice(0, 2);
}

function latestOrders(messages: GenieChatItem[]): OrderDto[] {
  return [...messages].reverse().find((message) => (message.orders?.length ?? 0) > 0)?.orders ?? [];
}

function latestPreferenceAlert(messages: GenieChatItem[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    return m.preferenceAlert ?? null;
  }
  return null;
}

export function GenieLiveExperience({
  profile,
  cartState,
  conversations,
  activeConversationId,
  isLoadingConversations,
  messages,
  state,
  audioLevel,
  needsUserResume,
  language,
  isOpen,
  isMicMuted,
  isSpeakerMuted,
  interimTranscript,
  lastUserTranscript,
  lastSpokenReply,
  progressText,
  errorMessage,
  speechSupported,
  pendingApproval,
  isApproving,
  welcomeText,
  showWelcome,
  onStart,
  onResume,
  onEnd,
  onInterrupt,
  onToggleMic,
  onToggleSpeaker,
  onLanguageChange,
  onSwitchToChat,
  onNewChat,
  onSelectConversation,
  onDeleteConversation,
  onAddRecommendation,
  onApprovalAction,
}: GenieLiveExperienceProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState<ReadonlyArray<VoiceDiagnosticEntry>>([]);
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false);
  const diagnosticsEnabled = isVoiceDiagnosticsEnabled();
  const firstName = profile?.display_name?.trim().split(/\s+/)[0] ?? 'there';
  const recommendations = latestRecommendations(messages);
  const preferenceAlert = latestPreferenceAlert(messages);
  const orders = latestOrders(messages);
  const canInterrupt =
    state === 'welcoming' || state === 'speaking' || state === 'thinking' || state === 'executing';
  const transcript = interimTranscript || lastUserTranscript;

  useEffect(() => subscribeVoiceDiagnostics(setDiagnostics), []);

  const copyDiagnostics = async () => {
    const report = JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        note: 'Twiggy Genie voice lifecycle metadata. No transcripts, credentials, tokens, or request bodies are included.',
        events: diagnostics,
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(report);
      setDiagnosticsCopied(true);
      window.setTimeout(() => setDiagnosticsCopied(false), 1800);
    } catch {
      setDiagnosticsCopied(false);
    }
  };

  return (
    <div className="genie-live-shell relative -mx-4 -my-6 min-h-[calc(100vh-4rem)] overflow-hidden px-4 py-4 sm:-mx-6 sm:-my-9 sm:px-6 sm:py-6 lg:-mx-8 lg:px-8">
      <div className="genie-live-glow genie-live-glow-one" aria-hidden="true" />
      <div className="genie-live-glow genie-live-glow-two" aria-hidden="true" />
      <div className="relative mx-auto grid min-h-[calc(100vh-5.5rem)] max-w-7xl gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section className="flex min-h-[680px] flex-col overflow-hidden rounded-[2rem] border border-white/10 bg-stone-950/55 shadow-2xl backdrop-blur-sm">
          <header className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-4 sm:px-6">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-200/80">
                Genie Live
              </p>
              <h1 className="mt-1 break-words text-lg font-semibold tracking-tight text-white sm:text-xl">
                Good to have you here, {firstName}.
              </h1>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="genie-live-icon-button"
                aria-label="Open conversation history"
              >
                <History className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setCartOpen(true)}
                className="genie-live-icon-button xl:hidden"
                aria-label={`Open cart, ${cartState.cart?.item_count ?? 0} items`}
              >
                <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                <span className="text-xs font-semibold">{cartState.cart?.item_count ?? 0}</span>
              </button>
              <button
                type="button"
                onClick={onSwitchToChat}
                aria-label="Switch to text chat"
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/15 px-3 text-xs font-semibold text-amber-50 transition hover:border-amber-300/60 hover:bg-white/10"
              >
                <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Switch to chat</span>
              </button>
            </div>
          </header>

          <div className="flex flex-1 flex-col items-center px-4 pb-7 pt-7 text-center sm:px-8 sm:pt-10">
            <p className="max-w-md text-sm leading-relaxed text-stone-300">
              {isOpen
                ? 'Tell me what sounds good. I’ll search real menus and keep your preferences in mind.'
                : 'Start a hands-free food conversation, or switch to chat whenever you prefer typing.'}
            </p>

            {showWelcome ? (
              <div
                className="mt-4 w-full max-w-xl rounded-2xl border border-amber-200/15 bg-amber-100/[0.06] px-4 py-3 text-left text-sm leading-relaxed text-amber-50"
                aria-live="polite"
              >
                <span className="font-semibold text-amber-200">Genie:</span> {welcomeText}
              </div>
            ) : null}

            <VoiceOrb state={state} audioLevel={audioLevel} variant="immersive" />

            <p
              className="mt-3 min-h-6 max-w-xl text-sm font-medium text-amber-50"
              role="status"
              aria-live="polite"
            >
              {progressText ??
                (interimTranscript
                  ? `“${interimTranscript}”`
                  : state === 'listening'
                    ? 'I’m listening…'
                    : 'Ready when you are')}
            </p>

            {!speechSupported ? (
              <p className="mt-3 max-w-md rounded-xl border border-amber-200/20 bg-amber-100/10 px-4 py-3 text-xs leading-relaxed text-amber-50">
                Voice recognition is not supported in this browser. You can still use Genie in text
                chat.
              </p>
            ) : null}
            {errorMessage ? (
              <p className="mt-3 max-w-md rounded-xl border border-rose-300/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-100">
                {errorMessage}
              </p>
            ) : null}

            <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
              {!isOpen || state === 'ended' || state === 'error' || needsUserResume ? (
                <Button
                  onClick={needsUserResume ? onResume : onStart}
                  className="h-12 rounded-2xl bg-brand-500 px-6 text-sm shadow-[0_0_32px_rgba(249,115,22,.35)] hover:bg-brand-400"
                >
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  {needsUserResume ? 'Continue talking' : 'Start talking'}
                </Button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onToggleMic}
                    className="genie-live-control"
                    aria-label={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
                  >
                    {isMicMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}{' '}
                    {isMicMuted ? 'Mic muted' : 'Mute'}
                  </button>
                  <button
                    type="button"
                    onClick={onToggleSpeaker}
                    className="genie-live-control"
                    aria-label={isSpeakerMuted ? 'Unmute Genie' : 'Mute Genie'}
                  >
                    {isSpeakerMuted ? (
                      <VolumeX className="h-4 w-4" />
                    ) : (
                      <Volume2 className="h-4 w-4" />
                    )}{' '}
                    {isSpeakerMuted ? 'Sound off' : 'Sound on'}
                  </button>
                  {canInterrupt ? (
                    <button type="button" onClick={onInterrupt} className="genie-live-control">
                      Interrupt
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={onEnd}
                    className="genie-live-control border-rose-300/40 text-rose-100 hover:bg-rose-500/15"
                    aria-label="End conversation"
                  >
                    <X className="h-4 w-4" aria-hidden="true" /> End conversation
                  </button>
                </>
              )}
              <select
                aria-label="Voice language"
                value={language}
                onChange={(event) => onLanguageChange(event.target.value as VoiceLanguageOption)}
                className="h-10 rounded-xl border border-white/15 bg-white/10 px-3 text-xs font-medium text-amber-50 outline-none"
              >
                <option value="en-IN" className="text-stone-900">
                  English (India)
                </option>
                <option value="hi-IN" className="text-stone-900">
                  Hindi / Hinglish
                </option>
              </select>
            </div>

            <details className="mt-7 w-full max-w-2xl rounded-2xl border border-white/10 bg-white/[0.05] text-left">
              <summary className="cursor-pointer list-none px-4 py-3 text-xs font-semibold text-amber-100">
                Live transcript
              </summary>
              <div className="border-t border-white/10 px-4 py-3 text-sm leading-relaxed text-stone-200">
                {transcript ? (
                  <p>
                    <span className="font-semibold text-amber-200">You:</span> “{transcript}”
                  </p>
                ) : (
                  <p className="text-stone-400">
                    Say “find something spicy under 300 rupees” to begin.
                  </p>
                )}
                {lastSpokenReply ? (
                  <p className="mt-3">
                    <span className="font-semibold text-amber-200">Genie:</span> {lastSpokenReply}
                  </p>
                ) : null}
              </div>
            </details>

            {diagnosticsEnabled ? (
              <details className="mt-3 w-full max-w-2xl rounded-2xl border border-amber-200/20 bg-amber-100/[0.06] text-left">
                <summary className="cursor-pointer list-none px-4 py-3 text-xs font-semibold text-amber-100">
                  Voice diagnostics (sanitized)
                </summary>
                <div className="border-t border-amber-200/15 px-4 py-3">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-xs text-amber-50/80">
                      Lifecycle events only — speech content is never recorded here.
                    </p>
                    <button
                      type="button"
                      onClick={() => void copyDiagnostics()}
                      className="shrink-0 rounded-lg border border-amber-200/30 px-2 py-1 text-xs font-semibold text-amber-100 hover:bg-amber-100/10"
                    >
                      {diagnosticsCopied ? 'Copied' : 'Copy report'}
                    </button>
                  </div>
                  <ol className="max-h-36 space-y-1 overflow-y-auto font-mono text-[11px] text-stone-300">
                    {diagnostics.length ? (
                      diagnostics.map((entry, index) => (
                        <li key={`${entry.at}-${index}`}>
                          {entry.at.slice(11, 19)} · {entry.event}
                          {Object.keys(entry.detail).length
                            ? ` ${JSON.stringify(entry.detail)}`
                            : ''}
                        </li>
                      ))
                    ) : (
                      <li>Waiting for voice activity…</li>
                    )}
                  </ol>
                </div>
              </details>
            ) : null}

            {pendingApproval ? (
              <div className="mt-6 w-full max-w-xl text-left">
                <ApprovalCard
                  preview={pendingApproval}
                  isSubmitting={isApproving}
                  onAction={onApprovalAction}
                />
              </div>
            ) : null}

            {preferenceAlert ? (
              <div
                className="mt-6 w-full max-w-3xl rounded-2xl border border-amber-300/40 bg-amber-400/15 px-4 py-3 text-left text-sm text-amber-50"
                role="alert"
              >
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-amber-200">
                  Preference alert
                </p>
                <p className="mt-1 leading-relaxed">{preferenceAlert}</p>
              </div>
            ) : null}

            {recommendations.length > 0 ? (
              <section
                className="mt-8 w-full max-w-3xl text-left"
                aria-label="Genie’s food recommendations"
              >
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-amber-200/80">
                  Genie’s picks
                </p>
                <h2 className="mt-1 text-lg font-semibold text-white">
                  Tap a dish, or tell me which one sounds best.
                </h2>
                <RecommendationList items={recommendations} onAddItem={onAddRecommendation} />
              </section>
            ) : null}

            {orders.length > 0 ? (
              <section className="mt-7 w-full max-w-2xl text-left" aria-label="Live order tracking">
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-amber-200/80">
                  Your delivery
                </p>
                <div className="mt-2 space-y-2">
                  {orders.map((order) => (
                    <LiveOrderCard key={order.id} order={order} />
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </section>

        <aside
          className="hidden overflow-y-auto rounded-[2rem] border border-white/10 bg-[#fff9f3] p-4 shadow-2xl xl:block"
          aria-label="Live cart"
        >
          <div className="mb-3 flex items-center gap-2 px-1">
            <ShoppingBag className="h-4 w-4 text-brand-700" />
            <div>
              <h2 className="text-sm font-semibold text-stone-900">Your live cart</h2>
              <p className="text-xs text-stone-500">Updates as you talk</p>
            </div>
          </div>
          <CartPanel cartState={cartState} embedded />
        </aside>
      </div>

      {historyOpen ? (
        <div className="fixed inset-0 z-50 bg-stone-950/70 p-4 backdrop-blur-sm">
          <aside
            className="ml-auto flex h-full w-full max-w-sm flex-col rounded-3xl bg-[#fff9f3] p-4 shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-label="Conversation history"
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold text-stone-900">Your conversations</h2>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="genie-live-light-icon"
                aria-label="Close conversation history"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <ChatSidebar
              conversations={conversations}
              activeConversationId={activeConversationId}
              isLoading={isLoadingConversations}
              onNewChat={() => {
                onNewChat();
                setHistoryOpen(false);
              }}
              onSelectConversation={(id) => {
                onSelectConversation(id);
                setHistoryOpen(false);
              }}
              onDeleteConversation={onDeleteConversation}
            />
          </aside>
        </div>
      ) : null}
      {cartOpen ? (
        <div className="fixed inset-0 z-50 flex items-end bg-stone-950/70 p-3 backdrop-blur-sm xl:hidden">
          <aside
            className="max-h-[82vh] w-full overflow-y-auto rounded-t-3xl bg-[#fff9f3] p-4 shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-label="Live cart"
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold text-stone-900">Your live cart</h2>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="genie-live-light-icon"
                aria-label="Close cart"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <CartPanel cartState={cartState} embedded onOrderPlaced={() => setCartOpen(false)} />
          </aside>
        </div>
      ) : null}
    </div>
  );
}
