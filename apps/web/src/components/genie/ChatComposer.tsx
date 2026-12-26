import { Send, Square } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { Button } from '../ui/Button.js';

interface ChatComposerProps {
  isStreaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}

export function ChatComposer({ isStreaming, onSend, onStop }: ChatComposerProps) {
  const [text, setText] = useState('');

  const handleSubmit = () => {
    const trimmed = text.trim();
    if (!trimmed || isStreaming) return;
    setText('');
    onSend(trimmed);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div className="flex items-end gap-2 rounded-xl border border-stone-300 bg-white p-2 focus-within:border-brand-500 focus-within:ring-1 focus-within:ring-brand-500">
      <textarea
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Ask Genie to find dishes, update your cart, or preview an order…"
        className="max-h-32 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none"
        aria-label="Message Genie"
      />
      {isStreaming ? (
        <Button variant="secondary" size="sm" onClick={onStop} aria-label="Stop generation">
          <Square className="h-3.5 w-3.5" aria-hidden="true" />
          Stop
        </Button>
      ) : (
        <Button size="sm" disabled={!text.trim()} onClick={handleSubmit} aria-label="Send message">
          <Send className="h-3.5 w-3.5" aria-hidden="true" />
          Send
        </Button>
      )}
    </div>
  );
}
