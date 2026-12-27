import { AlertCircle, Loader2, Mic, MicOff, Volume2 } from 'lucide-react';
import type { VoiceSessionState } from '../../lib/voiceFormat.js';

interface VoiceOrbProps {
  state: VoiceSessionState;
  /** Measured microphone amplitude when Web Audio is available; zero is a truthful fallback. */
  audioLevel?: number;
  variant?: 'compact' | 'immersive';
}

const STATE_LABELS: Record<VoiceSessionState, string> = {
  idle: 'Ready',
  welcoming: 'Getting ready to speak',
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
export function VoiceOrb({ state, audioLevel = 0, variant = 'compact' }: VoiceOrbProps) {
  const isListening = state === 'listening';
  const isBusy = state === 'thinking' || state === 'executing' || state === 'transcribing';
  const isSpeaking = state === 'speaking';
  const isError = state === 'error';

  const immersive = variant === 'immersive';
  const scale = 1 + (isListening ? audioLevel * 0.16 : 0);

  return (
    <div className={`flex flex-col items-center gap-3 py-3 sm:py-4 ${immersive ? 'mt-3' : ''}`}>
      <div
        className={`relative flex items-center justify-center ${immersive ? 'h-52 w-52 sm:h-64 sm:w-64' : 'h-24 w-24'}`}
      >
        {immersive ? (
          <>
            <span
              aria-hidden="true"
              className={`absolute inset-0 rounded-full border border-amber-200/20 ${isListening || isSpeaking ? 'motion-safe:animate-[spin_12s_linear_infinite]' : ''}`}
            />
            <span
              aria-hidden="true"
              className="absolute inset-4 rounded-full border border-brand-300/20"
            />
          </>
        ) : null}
        {isListening || isSpeaking ? (
          <span
            aria-hidden="true"
            className={`absolute rounded-full motion-safe:animate-ping ${immersive ? 'inset-5' : 'inset-0'} ${
              isListening ? 'bg-brand-400/30' : 'bg-emerald-400/30'
            }`}
          />
        ) : null}
        <div
          style={{ transform: `scale(${scale})` }}
          className={`relative flex items-center justify-center rounded-full shadow-lg transition-[transform,colors] duration-150 ${immersive ? 'h-36 w-36 bg-gradient-to-br from-amber-300 via-brand-500 to-brand-800 shadow-[0_0_60px_rgba(249,115,22,.45)] sm:h-44 sm:w-44' : 'h-20 w-20'} ${
            isError
              ? 'bg-rose-500 text-white'
              : isSpeaking
                ? immersive
                  ? 'from-amber-200 via-amber-400 to-brand-700 text-white'
                  : 'bg-emerald-500 text-white'
                : isListening
                  ? immersive
                    ? 'text-white'
                    : 'bg-brand-600 text-white'
                  : isBusy
                    ? immersive
                      ? 'from-amber-300 via-brand-500 to-brand-800 text-white'
                      : 'bg-amber-500 text-white'
                    : immersive
                      ? 'from-stone-700 via-stone-800 to-stone-950 text-amber-100'
                      : 'bg-stone-300 text-stone-700'
          }`}
        >
          {isBusy ? (
            <Loader2
              className={`${immersive ? 'h-12 w-12' : 'h-8 w-8'} motion-safe:animate-spin`}
              aria-hidden="true"
            />
          ) : isSpeaking ? (
            <Volume2 className={immersive ? 'h-12 w-12' : 'h-8 w-8'} aria-hidden="true" />
          ) : isError ? (
            <AlertCircle className={immersive ? 'h-12 w-12' : 'h-8 w-8'} aria-hidden="true" />
          ) : state === 'paused' ? (
            <MicOff className={immersive ? 'h-12 w-12' : 'h-8 w-8'} aria-hidden="true" />
          ) : (
            <Mic className={immersive ? 'h-12 w-12' : 'h-8 w-8'} aria-hidden="true" />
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

      <p
        className={`text-sm font-semibold ${immersive ? 'text-amber-50' : 'text-stone-900'}`}
        role="status"
        aria-live="polite"
      >
        {STATE_LABELS[state]}
      </p>
    </div>
  );
}
