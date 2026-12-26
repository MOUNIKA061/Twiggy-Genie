import { useCallback, useEffect, useRef, useState } from 'react';
import { isSpeechSynthesisSupported } from '../types/speech.d.js';

function pickPreferredVoice(lang: string): SpeechSynthesisVoice | null {
  if (!isSpeechSynthesisSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;

  const exact = voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase());
  if (exact) return exact;

  const prefix = lang.split('-')[0]?.toLowerCase() ?? 'en';
  const sameLang = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
  if (sameLang) return sameLang;

  const indianEnglish = voices.find((v) => v.lang.toLowerCase() === 'en-in');
  return indianEnglish ?? voices[0] ?? null;
}

export function useSpeechSynthesis() {
  const supported = isSpeechSynthesisSupported();
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const epochRef = useRef(0);
  const mutedRef = useRef(false);

  useEffect(() => {
    mutedRef.current = isMuted;
  }, [isMuted]);

  const cancel = useCallback(() => {
    epochRef.current += 1;
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser synthesis cancel quirks
      }
    }
    setIsSpeaking(false);
  }, []);

  const speak = useCallback(
    (text: string, lang: string, onComplete?: () => void) => {
      const clean = text.trim();
      if (!clean || mutedRef.current || !isSpeechSynthesisSupported()) {
        onComplete?.();
        return;
      }

      cancel();
      const myEpoch = epochRef.current;

      try {
        const utterance = new SpeechSynthesisUtterance(clean);
        utterance.lang = lang;
        utterance.rate = 1.03;
        utterance.pitch = 1;
        const voice = pickPreferredVoice(lang);
        if (voice) utterance.voice = voice;

        utterance.onstart = () => {
          if (epochRef.current !== myEpoch) return;
          setIsSpeaking(true);
        };

        utterance.onend = () => {
          if (epochRef.current !== myEpoch) return;
          setIsSpeaking(false);
          onComplete?.();
        };

        utterance.onerror = () => {
          if (epochRef.current !== myEpoch) return;
          setIsSpeaking(false);
          onComplete?.();
        };

        window.speechSynthesis.speak(utterance);
      } catch {
        setIsSpeaking(false);
        onComplete?.();
      }
    },
    [cancel],
  );

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      if (next) cancel();
      return next;
    });
  }, [cancel]);

  useEffect(() => {
    return () => {
      cancel();
    };
  }, [cancel]);

  return {
    supported,
    isSpeaking,
    isMuted,
    speak,
    cancel,
    toggleMute,
  };
}
