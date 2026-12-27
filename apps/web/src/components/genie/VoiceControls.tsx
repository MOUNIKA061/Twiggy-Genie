import { Hand, Mic, MicOff, Square, Volume2, VolumeX } from 'lucide-react';
import type { VoiceLanguageOption, VoiceSessionState } from '../../lib/voiceFormat.js';
import { Button } from '../ui/Button.js';

interface VoiceControlsProps {
  state: VoiceSessionState;
  language: VoiceLanguageOption;
  isMicMuted: boolean;
  isSpeakerMuted: boolean;
  onLanguageChange: (lang: VoiceLanguageOption) => void;
  onToggleMic: () => void;
  onToggleSpeaker: () => void;
  onInterrupt: () => void;
  onEnd: () => void;
}

export function VoiceControls({
  state,
  language,
  isMicMuted,
  isSpeakerMuted,
  onLanguageChange,
  onToggleMic,
  onToggleSpeaker,
  onInterrupt,
  onEnd,
}: VoiceControlsProps) {
  const canInterrupt = state === 'speaking' || state === 'thinking' || state === 'executing';

  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <select
        aria-label="Voice recognition language"
        value={language}
        onChange={(e) => onLanguageChange(e.target.value as VoiceLanguageOption)}
        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 focus:border-brand-500 focus:outline-none"
      >
        <option value="en-IN">English (India)</option>
        <option value="hi-IN">Hindi / Hinglish (India)</option>
      </select>

      <Button
        variant="secondary"
        className={isMicMuted ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100' : ''}
        size="sm"
        onClick={onToggleMic}
        aria-label={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
      >
        {isMicMuted ? (
          <MicOff className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Mic className="h-4 w-4" aria-hidden="true" />
        )}
        {isMicMuted ? 'Muted' : 'Mic On'}
      </Button>

      <Button
        variant="secondary"
        className={
          isSpeakerMuted ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100' : ''
        }
        size="sm"
        onClick={onToggleSpeaker}
        aria-label={isSpeakerMuted ? 'Unmute speaker' : 'Mute speaker'}
      >
        {isSpeakerMuted ? (
          <VolumeX className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Volume2 className="h-4 w-4" aria-hidden="true" />
        )}
        {isSpeakerMuted ? 'Sound Off' : 'Sound On'}
      </Button>

      {canInterrupt ? (
        <Button variant="secondary" size="sm" onClick={onInterrupt} aria-label="Stop speaking">
          <Hand className="h-4 w-4" aria-hidden="true" />
          Interrupt
        </Button>
      ) : null}

      <Button
        variant="secondary"
        className="border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100"
        size="sm"
        onClick={onEnd}
        aria-label="End Genie Live voice mode"
      >
        <Square className="h-3.5 w-3.5" aria-hidden="true" />
        End session
      </Button>
    </div>
  );
}
