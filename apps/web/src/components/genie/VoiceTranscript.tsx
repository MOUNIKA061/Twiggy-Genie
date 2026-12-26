interface VoiceTranscriptProps {
  interimTranscript: string;
  lastUserTranscript: string;
  lastSpokenReply: string;
  progressText?: string | null | undefined;
}

export function VoiceTranscript({
  interimTranscript,
  lastUserTranscript,
  lastSpokenReply,
  progressText,
}: VoiceTranscriptProps) {
  return (
    <div className="mx-auto w-full max-w-lg space-y-2 text-center">
      {interimTranscript ? (
        <p className="text-sm italic text-stone-500">“{interimTranscript}”</p>
      ) : lastUserTranscript ? (
        <p className="text-sm font-medium text-stone-800">You: “{lastUserTranscript}”</p>
      ) : (
        <p className="text-xs text-stone-500">
          Try saying: “Find vegetarian food under 300 rupees” or “Where is my order?”
        </p>
      )}

      {progressText ? <p className="text-xs text-brand-700">{progressText}</p> : null}

      {lastSpokenReply ? (
        <p className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs text-stone-700">
          {lastSpokenReply}
        </p>
      ) : null}
    </div>
  );
}
