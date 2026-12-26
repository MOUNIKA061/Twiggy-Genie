import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getSpeechRecognitionConstructor,
  type SpeechRecognitionErrorEventLike,
  type SpeechRecognitionEventLike,
  type SpeechRecognitionLike,
} from '../types/speech.d.js';

export interface FinalTranscriptPayload {
  transcript: string;
  confidence?: number | undefined;
}

export interface UseSpeechRecognitionOptions {
  lang: string;
  onFinalTranscript: (payload: FinalTranscriptPayload) => void;
  onInterimTranscript?: (transcript: string) => void;
  onError?: (code: string, message: string) => void;
  silenceMs?: number;
}

function mapSpeechError(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Please allow microphone access in your browser settings.';
    case 'audio-capture':
      return 'No microphone was detected on this device.';
    case 'network':
      return 'Speech recognition network error. Check your internet connection or switch to text mode.';
    case 'no-speech':
      return 'No speech detected.';
    case 'aborted':
      return 'Listening stopped.';
    default:
      return `Speech recognition error (${code}).`;
  }
}

export function useSpeechRecognition(options: UseSpeechRecognitionOptions) {
  const supported = getSpeechRecognitionConstructor() !== null;
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const activeRef = useRef(false);
  const pendingFinalRef = useRef<string>('');
  const lastConfidenceRef = useRef<number | undefined>(undefined);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transientRetriesRef = useRef(0);
  const optionsRef = useRef(options);

  useEffect(() => {
    optionsRef.current = options;
  });

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const flushPendingFinal = useCallback(() => {
    clearSilenceTimer();
    const text = pendingFinalRef.current.trim();
    if (!text) return;
    const confidence = lastConfidenceRef.current;
    pendingFinalRef.current = '';
    lastConfidenceRef.current = undefined;
    setInterimTranscript('');
    optionsRef.current.onFinalTranscript({ transcript: text, confidence });
  }, [clearSilenceTimer]);

  const stop = useCallback(() => {
    activeRef.current = false;
    clearSilenceTimer();
    pendingFinalRef.current = '';
    lastConfidenceRef.current = undefined;
    const rec = recRef.current;
    recRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onend = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onspeechend = null;
      try {
        rec.abort();
      } catch {
        // Ignore if already stopped
      }
    }
    setIsListening(false);
    setInterimTranscript('');
  }, [clearSilenceTimer]);

  const start = useCallback(() => {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      optionsRef.current.onError?.(
        'unsupported',
        'Voice recognition is not supported in this browser. Please use Chrome, Edge, or text mode.',
      );
      return false;
    }

    // Prevent multiple concurrent SpeechRecognition instances.
    stop();
    activeRef.current = true;
    transientRetriesRef.current = 0;

    const rec = new Ctor();
    rec.lang = optionsRef.current.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    recRef.current = rec;

    rec.onstart = () => {
      if (!activeRef.current) return;
      setIsListening(true);
    };

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      if (!activeRef.current) return;
      transientRetriesRef.current = 0;
      let interim = '';
      let sawFinal = false;

      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const alt = res?.[0];
        if (!res || !alt) continue;
        if (res.isFinal) {
          sawFinal = true;
          pendingFinalRef.current = `${pendingFinalRef.current} ${alt.transcript}`.trim();
          if (typeof alt.confidence === 'number' && alt.confidence > 0) {
            lastConfidenceRef.current = alt.confidence;
          }
        } else {
          interim = `${interim} ${alt.transcript}`.trim();
        }
      }

      setInterimTranscript(interim);
      optionsRef.current.onInterimTranscript?.(interim);

      if (sawFinal) {
        clearSilenceTimer();
        // Wait briefly for natural mid-sentence pauses before committing finalized utterance.
        const waitMs = optionsRef.current.silenceMs ?? 700;
        silenceTimerRef.current = setTimeout(() => {
          if (activeRef.current) {
            flushPendingFinal();
          }
        }, waitMs);
      }
    };

    rec.onspeechend = () => {
      if (!activeRef.current) return;
      if (pendingFinalRef.current.trim()) {
        flushPendingFinal();
      }
    };

    rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (!activeRef.current) return;
      const code = event.error || 'unknown';
      if (code === 'no-speech' || code === 'aborted') {
        return;
      }
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        activeRef.current = false;
        setIsListening(false);
        optionsRef.current.onError?.(code, mapSpeechError(code));
        return;
      }
      transientRetriesRef.current += 1;
      if (transientRetriesRef.current >= 3) {
        activeRef.current = false;
        setIsListening(false);
        optionsRef.current.onError?.(code, mapSpeechError(code));
      }
    };

    rec.onend = () => {
      setIsListening(false);
      // Do not loop indefinitely if stopped or fatal error occurred.
      if (!activeRef.current) return;
      if (pendingFinalRef.current.trim()) {
        flushPendingFinal();
        return;
      }
      if (transientRetriesRef.current < 2) {
        try {
          rec.start();
        } catch {
          activeRef.current = false;
        }
      } else {
        activeRef.current = false;
      }
    };

    try {
      rec.start();
      return true;
    } catch (err) {
      activeRef.current = false;
      setIsListening(false);
      optionsRef.current.onError?.(
        'start_failed',
        err instanceof Error ? err.message : 'Could not start microphone recognition.',
      );
      return false;
    }
  }, [clearSilenceTimer, flushPendingFinal, stop]);

  useEffect(() => {
    return () => {
      stop();
    };
  }, [stop]);

  return {
    supported,
    isListening,
    interimTranscript,
    start,
    stop,
  };
}
