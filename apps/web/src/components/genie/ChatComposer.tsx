import { AudioLines, Mic, MicOff, Send, Square } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { useSpeechRecognition } from '../../hooks/useSpeechRecognition.js';
import { Button } from '../ui/Button.js';

interface ChatComposerProps {
  isStreaming: boolean;
  isVoiceLiveOpen?: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  onStartVoiceLive?: () => void;
}

export function ChatComposer({
  isStreaming,
  isVoiceLiveOpen,
  onSend,
  onStop,
  onStartVoiceLive,
}: ChatComposerProps) {
  const [text, setText] = useState('');
  const [dictationError, setDictationError] = useState<string | null>(null);

  // Optional dictation mic button — inserts finalized transcript into the input for editing.
  const dictation = useSpeechRecognition({
    lang: 'en-IN',
    onFinalTranscript: ({ transcript }) => {
      setDictationError(null);
      setText((prev) => (prev ? `${prev} ${transcript}` : transcript));
    },
    onError: (_code, message) => {
      setDictationError(message);
    },
    silenceMs: 400,
  });

  const handleSubmit = () => {
    const trimmed = text.trim();
    if (!trimmed || isStreaming) return;
    dictation.stop();
    setText('');
    onSend(trimmed);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const toggleDictation = () => {
    setDictationError(null);
    if (dictation.isListening) {
      dictation.stop();
    } else {
      dictation.start();
    }
  };

  return (
    <div className="space-y-1">
      {dictationError ? <p className="px-1 text-[11px] text-rose-600">{dictationError}</p> : null}
      <div className="flex items-end gap-2 rounded-xl border border-stone-300 bg-white p-2 focus-within:border-brand-500 focus-within:ring-1 focus-within:ring-brand-500">
        <textarea
          rows={1}
          value={
            dictation.interimTranscript
              ? `${text}${text ? ' ' : ''}${dictation.interimTranscript}`
              : text
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask Genie to find dishes, update your cart, or preview an order…"
          className="max-h-32 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none"
          aria-label="Message Genie"
        />
        {dictation.supported && !isVoiceLiveOpen ? (
          <Button
            variant={dictation.isListening ? 'secondary' : 'ghost'}
            className={
              dictation.isListening
                ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100'
                : ''
            }
            size="sm"
            onClick={toggleDictation}
            disabled={isStreaming}
            aria-label={dictation.isListening ? 'Stop dictation' : 'Dictate message'}
            title="Voice dictation"
          >
            {dictation.isListening ? (
              <MicOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
        ) : null}
        {onStartVoiceLive && !isVoiceLiveOpen ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onStartVoiceLive}
            disabled={isStreaming}
            aria-label="Start Genie Live voice mode"
          >
            <AudioLines className="h-4 w-4 text-brand-600" aria-hidden="true" />
            <span className="hidden sm:inline">Genie Live</span>
          </Button>
        ) : null}
        {isStreaming ? (
          <Button variant="secondary" size="sm" onClick={onStop} aria-label="Stop generation">
            <Square className="h-3.5 w-3.5" aria-hidden="true" />
            Stop
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!text.trim()}
            onClick={handleSubmit}
            aria-label="Send message"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Send
          </Button>
        )}
      </div>
    </div>
  );
}
