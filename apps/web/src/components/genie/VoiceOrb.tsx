import { Mic, MicOff, Loader2, Volume2, AlertCircle } from 'lucide-react';
import type { VoiceSessionState } from '../../lib/voiceFormat.js';

interface VoiceOrbProps {
  state: VoiceSessionState;
}

const STATE_LABELS: Record<VoiceSessionState, string> = {
  idle: 'Ready',
  requesting_permission: 'Requesting microphone…',
  listening: 'Listening…',
  transcribing: 'Heard you…',
  thinking: 'Thinking…',
  executing: 'Updating order…',
  speaking: 'Speaking…',
  paused: 'Paused',
  error: 'Voice unavailable',
  ended: 'Session ended',
};

/**
 * State-driven animated orb (respects prefers-reduced-motion).
 * Explicitly driven by real voice-session state rather than simulated amplitude.
 */
export function VoiceOrb({ state }: VoiceOrbProps) {
  const isListening = state === 'listening';
  const isBusy = state === 'thinking' || state === 'executing' || state === 'transcribing';
  const isSpeaking = state === 'speaking';
  const isError = state === 'error';

  return (
    <div className="flex flex-col items-center gap-3 py-4">
      <div className="relative flex h-24 w-24 items-center justify-center">
        {isListening || isSpeaking ? (
          <span
            aria-hidden="true"
            className={`absolute inset-0 rounded-full motion-safe:animate-ping ${
              isListening ? 'bg-brand-400/35' : 'bg-emerald-400/35'
            }`}
          />
        ) : null}
        <div
          className={`relative flex h-20 w-20 items-center justify-center rounded-full shadow-lg transition-colors ${
            isError
              ? 'bg-rose-500 text-white'
              : isSpeaking
                ? 'bg-emerald-500 text-white'
                : isListening
                  ? 'bg-brand-500 text-white'
                  : isBusy
                    ? 'bg-amber-500 text-white'
                    : 'bg-stone-300 text-stone-700'
          }`}
        >
          {isBusy ? (
            <Loader2 className="h-8 w-8 motion-safe:animate-spin" aria-hidden="true" />
          ) : isSpeaking ? (
            <Volume2 className="h-8 w-8" aria-hidden="true" />
          ) : isError ? (
            <AlertCircle className="h-8 w-8" aria-hidden="true" />
          ) : state === 'paused' ? (
            <MicOff className="h-8 w-8" aria-hidden="true" />
          ) : (
            <Mic className="h-8 w-8" aria-hidden="true" />
          )}
        </div>
      </div>
      <p className="text-sm font-semibold text-stone-900" role="status" aria-live="polite">
        {STATE_LABELS[state]}
      </p>
    </div>
  );
}
