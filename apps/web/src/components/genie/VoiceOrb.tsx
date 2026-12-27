import { AlertCircle, Loader2, Mic, MicOff, Volume2 } from 'lucide-react';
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

const WAVE_BAR_HEIGHTS = ['h-3', 'h-5', 'h-7', 'h-5', 'h-3'];

/**
 * State-driven animated orb and subtle indicator bars (respects prefers-reduced-motion).
 * Driven purely by real voice-session state rather than fabricated audio amplitude.
 */
export function VoiceOrb({ state }: VoiceOrbProps) {
  const isListening = state === 'listening';
  const isBusy = state === 'thinking' || state === 'executing' || state === 'transcribing';
  const isSpeaking = state === 'speaking';
  const isError = state === 'error';

  return (
    <div className="flex flex-col items-center gap-3 py-3 sm:py-4">
      <div className="relative flex h-24 w-24 items-center justify-center">
        {isListening || isSpeaking ? (
          <span
            aria-hidden="true"
            className={`absolute inset-0 rounded-full motion-safe:animate-ping ${
              isListening ? 'bg-brand-400/30' : 'bg-emerald-400/30'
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
                  ? 'bg-brand-600 text-white'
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

      {isListening || isSpeaking ? (
        <div className="flex h-7 items-center gap-1.5" aria-hidden="true">
          {WAVE_BAR_HEIGHTS.map((height, idx) => (
            <span
              key={idx}
              style={{ animationDelay: `${idx * 120}ms` }}
              className={`w-1 rounded-full motion-safe:animate-pulse ${height} ${
                isSpeaking ? 'bg-emerald-500' : 'bg-brand-500'
              }`}
            />
          ))}
        </div>
      ) : null}

      <p className="text-sm font-semibold text-stone-900" role="status" aria-live="polite">
        {STATE_LABELS[state]}
      </p>
    </div>
  );
}
