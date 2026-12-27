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
  const latestInterimRef = useRef<string>('');
  const flushRef = useRef<() => void>(() => {});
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
    // Never prematurely commit a half-utterance while the user is still actively speaking.
    if (latestInterimRef.current.trim().length > 0) {
      const retryMs = Math.max(400, optionsRef.current.silenceMs ?? 950);
      silenceTimerRef.current = setTimeout(() => {
        if (activeRef.current) {
          flushRef.current();
        }
      }, retryMs);
      return;
    }
    const confidence = lastConfidenceRef.current;
    pendingFinalRef.current = '';
    latestInterimRef.current = '';
    lastConfidenceRef.current = undefined;
    setInterimTranscript('');
    optionsRef.current.onFinalTranscript({ transcript: text, confidence });
  }, [clearSilenceTimer]);

  useEffect(() => {
    flushRef.current = flushPendingFinal;
  }, [flushPendingFinal]);

  const stop = useCallback(() => {
    activeRef.current = false;
    clearSilenceTimer();
    pendingFinalRef.current = '';
    latestInterimRef.current = '';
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
          const seg = alt.transcript.trim();
          // Merge consecutive final chunks belonging to one utterance while suppressing duplicates.
          if (seg && !pendingFinalRef.current.toLowerCase().endsWith(seg.toLowerCase())) {
            pendingFinalRef.current = `${pendingFinalRef.current} ${seg}`.trim();
          }
          if (typeof alt.confidence === 'number' && alt.confidence > 0) {
            lastConfidenceRef.current = alt.confidence;
          }
        } else {
          interim = `${interim} ${alt.transcript}`.trim();
        }
      }

      latestInterimRef.current = interim;
      setInterimTranscript(interim);
      optionsRef.current.onInterimTranscript?.(interim);

      if (interim.length > 0 && pendingFinalRef.current.trim().length > 0) {
        // User resumed speaking after a pause — reset silence timer instead of flushing early.
        clearSilenceTimer();
      } else if (sawFinal) {
        clearSilenceTimer();
        // Measured pause window (950ms default) to merge multi-segment utterances without sluggish delay.
        const waitMs = optionsRef.current.silenceMs ?? 950;
        silenceTimerRef.current = setTimeout(() => {
          if (activeRef.current) {
            flushPendingFinal();
          }
        }, waitMs);
      }
    };

    rec.onspeechend = () => {
      if (!activeRef.current) return;
      // Only schedule a short flush if no silence timer is already coalescing segments.
      if (pendingFinalRef.current.trim() && !silenceTimerRef.current) {
        silenceTimerRef.current = setTimeout(() => {
          if (activeRef.current) {
            flushPendingFinal();
          }
        }, 450);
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
