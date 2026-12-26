import type { ApprovalAction, GenieApprovalPreview } from '@twiggy/shared';
import type { VoiceLanguageOption, VoiceSessionState } from '../../lib/voiceFormat.js';
import { Alert } from '../ui/Field.js';
import { ApprovalCard } from './ApprovalCard.js';
import { VoiceControls } from './VoiceControls.js';
import { VoiceOrb } from './VoiceOrb.js';
import { VoiceTranscript } from './VoiceTranscript.js';

interface VoiceModeProps {
  state: VoiceSessionState;
  language: VoiceLanguageOption;
  isMicMuted: boolean;
  isSpeakerMuted: boolean;
  interimTranscript: string;
  lastUserTranscript: string;
  lastSpokenReply: string;
  progressText?: string | null | undefined;
  errorMessage: string | null;
  speechSupported: boolean;
  synthesisSupported: boolean;
  pendingApproval: GenieApprovalPreview | null;
  isApproving: boolean;
  onLanguageChange: (lang: VoiceLanguageOption) => void;
  onToggleMic: () => void;
  onToggleSpeaker: () => void;
  onInterrupt: () => void;
  onEnd: () => void;
  onApprovalAction: (confirmationId: string, action: ApprovalAction) => void;
}

export function VoiceMode({
  state,
  language,
  isMicMuted,
  isSpeakerMuted,
  interimTranscript,
  lastUserTranscript,
  lastSpokenReply,
  progressText,
  errorMessage,
  speechSupported,
  synthesisSupported,
  pendingApproval,
  isApproving,
  onLanguageChange,
  onToggleMic,
  onToggleSpeaker,
  onInterrupt,
  onEnd,
  onApprovalAction,
}: VoiceModeProps) {
  return (
    <div className="space-y-3 border-b border-brand-200 bg-brand-50/60 px-4 py-4">
      <div className="flex items-center justify-between text-[11px] font-medium text-brand-800">
        <span>Genie Live — Hands-free half-duplex voice mode</span>
        <span>
          {speechSupported ? 'Mic API ready' : 'Mic unsupported'} ·{' '}
          {synthesisSupported ? 'Speech ready' : 'Audio unavailable'}
        </span>
      </div>

      <VoiceOrb state={state} />

      <VoiceTranscript
        interimTranscript={interimTranscript}
        lastUserTranscript={lastUserTranscript}
        lastSpokenReply={lastSpokenReply}
        progressText={progressText}
      />

      {errorMessage ? <Alert variant="error">{errorMessage}</Alert> : null}

      <VoiceControls
        state={state}
        language={language}
        isMicMuted={isMicMuted}
        isSpeakerMuted={isSpeakerMuted}
        onLanguageChange={onLanguageChange}
        onToggleMic={onToggleMic}
        onToggleSpeaker={onToggleSpeaker}
        onInterrupt={onInterrupt}
        onEnd={onEnd}
      />

      <p className="text-center text-[10px] text-stone-500">
        Browser speech recognition may use your browser vendor’s remote service. Raw audio is never
        stored or sent to Gemini/Groq. Orders above ₹2,000 require visual approval.
      </p>

      {pendingApproval ? (
        <div className="mx-auto max-w-lg">
          <ApprovalCard
            preview={pendingApproval}
            isSubmitting={isApproving}
            onAction={onApprovalAction}
          />
        </div>
      ) : null}
    </div>
  );
}
