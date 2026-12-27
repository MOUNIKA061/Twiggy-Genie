import { useCallback, useEffect, useRef, useState } from 'react';
import { isSpeechSynthesisSupported } from '../types/speech.d.js';
import { voiceDiagnostic } from '../lib/voiceDiagnostics.js';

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
  const [voiceCount, setVoiceCount] = useState(0);
  const epochRef = useRef(0);
  const mutedRef = useRef(false);

  useEffect(() => {
    mutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    if (!isSpeechSynthesisSupported()) return;
    const refreshVoices = () => {
      const count = window.speechSynthesis.getVoices().length;
      setVoiceCount(count);
      voiceDiagnostic('synthesis_voices', { count });
    };
    refreshVoices();
    window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', refreshVoices);
  }, []);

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
    (text: string, lang: string, onComplete?: () => void, onStart?: () => void) => {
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

        voiceDiagnostic('synthesis_requested', {
          characters: clean.length,
          hasPreferredVoice: Boolean(voice),
          voiceCount,
        });

        utterance.onstart = () => {
          if (epochRef.current !== myEpoch) return;
          setIsSpeaking(true);
          voiceDiagnostic('synthesis_started');
          onStart?.();
        };

        utterance.onend = () => {
          if (epochRef.current !== myEpoch) return;
          setIsSpeaking(false);
          voiceDiagnostic('synthesis_ended');
          onComplete?.();
        };

        utterance.onerror = (event) => {
          if (epochRef.current !== myEpoch) return;
          setIsSpeaking(false);
          voiceDiagnostic('synthesis_error', { error: event.error || 'unknown' });
          onComplete?.();
        };

        window.speechSynthesis.speak(utterance);
      } catch (error) {
        setIsSpeaking(false);
        voiceDiagnostic('synthesis_exception', {
          name: error instanceof Error ? error.name : 'unknown',
        });
        onComplete?.();
      }
    },
    [cancel, voiceCount],
  );

  /** Primes iOS/Android audio while still inside the explicit Start Talking tap. */
  const prime = useCallback(() => {
    if (!isSpeechSynthesisSupported()) return;
    try {
      const utterance = new SpeechSynthesisUtterance('\u00a0');
      utterance.volume = 0;
      window.speechSynthesis.speak(utterance);
      voiceDiagnostic('synthesis_primed');
    } catch (error) {
      voiceDiagnostic('synthesis_prime_error', {
        name: error instanceof Error ? error.name : 'unknown',
      });
    }
  }, []);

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
    prime,
    cancel,
    toggleMute,
  };
}
