import type { ApprovalAction, GenieApprovalPreview, OrderDto } from '@twiggy/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildConciseSpokenDiscoverySummary,
  buildSpokenOrderSummary,
  classifyVoiceApprovalUtterance,
  formatTextForSpeech,
  type VoiceLanguageOption,
  type VoiceSessionState,
} from '../lib/voiceFormat.js';
import type { GenieSendResult } from './useGenieChat.js';
import { useSpeechRecognition } from './useSpeechRecognition.js';
import { useSpeechSynthesis } from './useSpeechSynthesis.js';

export interface UseVoiceSessionOptions {
  conversationId?: string | undefined;
  pendingApproval: GenieApprovalPreview | null;
  sendMessage: (text: string, opts?: { turnId?: string }) => Promise<GenieSendResult | null>;
  submitApproval: (
    confirmationId: string,
    action: ApprovalAction,
  ) => Promise<{ order?: OrderDto; error?: string }>;
  stopGeneration: () => void;
}

/**
 * Reliable half-duplex JARVIS-like conversational voice state machine:
 * idle -> requesting_permission -> listening -> transcribing -> thinking/executing -> speaking -> listening
 *
 * Safety invariants:
 * - Pauses microphone strictly while thinking, executing, or speaking (never hears itself).
 * - Deduplicates finalized transcripts via turn IDs and monotonic session epoch.
 * - Requires clear confirmation for checkout preview (never approves high-value > ₹2,000 by voice alone).
 * - Complete cleanup on exit, conversation switch, logout, or unmount.
 */
export function useVoiceSession(options: UseVoiceSessionOptions) {
  const [state, setState] = useState<VoiceSessionState>('idle');
  const [isOpen, setIsOpen] = useState(false);
  const [language, setLanguage] = useState<VoiceLanguageOption>('en-IN');
  const [lastUserTranscript, setLastUserTranscript] = useState('');
  const [lastSpokenReply, setLastSpokenReply] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);

  const sessionEpochRef = useRef(0);
  const userActiveRef = useRef(false);
  const mutedRef = useRef(false);
  const processingTurnRef = useRef(false);
  const lastTurnTextRef = useRef<{ text: string; atMs: number } | null>(null);
  const optionsRef = useRef(options);
  const languageRef = useRef(language);
  const recStopRef = useRef<() => void>(() => {});
  const startListeningRef = useRef<() => void>(() => {});
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioFrameRef = useRef<number | null>(null);

  const stopAudioMeter = useCallback(() => {
    if (audioFrameRef.current !== null) {
      cancelAnimationFrame(audioFrameRef.current);
      audioFrameRef.current = null;
    }
    audioStreamRef.current?.getTracks().forEach((track) => track.stop());
    audioStreamRef.current = null;
    void audioContextRef.current?.close().catch(() => undefined);
    audioContextRef.current = null;
    setAudioLevel(0);
  }, []);

  const startAudioMeter = useCallback((stream: MediaStream) => {
    audioStreamRef.current = stream;
    const AudioContextCtor = window.AudioContext;
    if (!AudioContextCtor) return;
    try {
      const context = new AudioContextCtor();
      const analyser = context.createAnalyser();
      analyser.fftSize = 64;
      context.createMediaStreamSource(stream).connect(analyser);
      audioContextRef.current = context;
      const samples = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(samples);
        const mean =
          samples.reduce((total, value) => total + Math.abs(value - 128), 0) / samples.length;
        setAudioLevel(Math.min(1, mean / 40));
        audioFrameRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // Voice recognition remains available when an analyser is unsupported.
    }
  }, []);

  useEffect(() => {
    optionsRef.current = options;
    languageRef.current = language;
    mutedRef.current = isMicMuted;
  });

  const synth = useSpeechSynthesis();
  const unmountCleanupRef = useRef<() => void>(() => {});

  const handleFinalTranscript = useCallback(
    async ({ transcript, confidence }: { transcript: string; confidence?: number | undefined }) => {
      const clean = transcript.trim();
      if (!clean || !userActiveRef.current || processingTurnRef.current) return;

      const nowMs = Date.now();
      if (
        lastTurnTextRef.current &&
        lastTurnTextRef.current.text === clean.toLowerCase() &&
        nowMs - lastTurnTextRef.current.atMs < 1500
      ) {
        return;
      }
      lastTurnTextRef.current = { text: clean.toLowerCase(), atMs: nowMs };

      const turnEpoch = sessionEpochRef.current;
      processingTurnRef.current = true;
      setLastUserTranscript(clean);
      setErrorMessage(null);
      setState('transcribing');

      // Pause microphone immediately so Genie never transcribes its own audio or double-submits.
      recStopRef.current();

      const speakAndResume = (spoken: string) => {
        if (sessionEpochRef.current !== turnEpoch || !userActiveRef.current) return;
        const formatted = formatTextForSpeech(spoken);
        setLastSpokenReply(formatted);
        setState('speaking');
        synth.speak(formatted, languageRef.current, () => {
          if (sessionEpochRef.current !== turnEpoch || !userActiveRef.current) return;
          processingTurnRef.current = false;
          if (!mutedRef.current) {
            startListeningRef.current();
          } else {
            setState('paused');
          }
        });
      };

      // Safe voice checkout confirmation interceptor when a preview is actively awaiting approval.
      const pending = optionsRef.current.pendingApproval;
      if (pending) {
        const decision = classifyVoiceApprovalUtterance(clean, confidence);
        if (decision === 'confirm') {
          if (pending.requires_high_value_approval && !pending.high_value_approved) {
            speakAndResume(
              `This order is above ${pending.high_value_threshold_inr} rupees. For your safety, please click Approve High-Value Order on screen first.`,
            );
            return;
          }
          setState('executing');
          const res = await optionsRef.current.submitApproval(
            pending.confirmation_id,
            'confirm_order',
          );
          if (sessionEpochRef.current !== turnEpoch || !userActiveRef.current) return;
          if (res.order) {
            speakAndResume(
              `Order placed for ${res.order.total_inr} rupees from ${res.order.restaurant_name ?? 'the restaurant'}. Estimated delivery is about ${res.order.estimated_delivery_minutes} minutes.`,
            );
          } else {
            speakAndResume(res.error ?? 'Could not place the order.');
          }
          return;
        }
        if (decision === 'decline') {
          setState('executing');
          await optionsRef.current.submitApproval(pending.confirmation_id, 'decline_order');
          speakAndResume('Okay, I cancelled that order preview. Your cart is unchanged.');
          return;
        }
        // Ambiguous utterance during pending approval MUST NOT silently confirm or discard.
        speakAndResume(
          `Just to be sure, should I place your order for ${pending.total_inr} rupees? Please say yes confirm my order, or use the Confirm button on screen.`,
        );
        return;
      }

      setState('thinking');
      // Truthful instant local acknowledgement (0 LLM tokens, never claims tool success early).
      const lowerClean = clean.toLowerCase();
      const quickAck = /\b(dessert|desserts|sweet|mithai|brownie|rasmalai|gulab jamun)\b/.test(
        lowerClean,
      )
        ? 'Sure, let me look for desserts for you.'
        : /\b(drink|drinks|beverage|chai|coffee|lassi|juice)\b/.test(lowerClean)
          ? 'Sure, let me check drinks for you.'
          : /\bpizza\b/.test(lowerClean)
            ? 'Sure, let me check for pizza.'
            : null;
      if (quickAck && !mutedRef.current) {
        setLastSpokenReply(quickAck);
        synth.speak(quickAck, languageRef.current);
      }

      const result = await optionsRef.current.sendMessage(clean, {
        turnId: `voice-${crypto.randomUUID()}`,
      });
      if (sessionEpochRef.current !== turnEpoch || !userActiveRef.current) return;

      if (!result) {
        processingTurnRef.current = false;
        if (!mutedRef.current) startListeningRef.current();
        return;
      }

      if (result.error) {
        setErrorMessage(result.error.message);
        speakAndResume(result.error.message);
        return;
      }

      if (result.pendingApproval) {
        const p = result.pendingApproval;
        speakAndResume(
          p.requires_high_value_approval && !p.high_value_approved
            ? `Your order preview from ${p.restaurant_name} totals ${p.total_inr} rupees and arrives in about ${p.estimated_delivery_minutes} minutes. Because this is above ${p.high_value_threshold_inr} rupees, please approve it on screen first.`
            : `Your order preview from ${p.restaurant_name} totals ${p.total_inr} rupees and arrives in about ${p.estimated_delivery_minutes} minutes. Say yes confirm my order to place it, or decline.`,
        );
        return;
      }

      if (result.recommendations.length > 0) {
        speakAndResume(buildConciseSpokenDiscoverySummary(result.recommendations));
        return;
      }

      if (result.orders.length > 0) {
        speakAndResume(buildSpokenOrderSummary(result.orders[0]!));
        return;
      }

      speakAndResume(result.assistantText || 'Done. What would you like next?');
    },
    [synth],
  );

  const rec = useSpeechRecognition({
    lang: language,
    onFinalTranscript: (p) => void handleFinalTranscript(p),
    onError: (code, message) => {
      if (!userActiveRef.current) return;
      setErrorMessage(message);
      setState(code === 'unsupported' ? 'error' : 'paused');
    },
  });

  useEffect(() => {
    recStopRef.current = rec.stop;
  }, [rec.stop]);

  const startListening = useCallback(() => {
    if (!userActiveRef.current || mutedRef.current) return;
    if (!rec.supported) {
      setErrorMessage(
        'Browser speech recognition is unavailable. Use Chrome/Edge or continue in text mode.',
      );
      setState('error');
      return;
    }
    const ok = rec.start();
    setState(ok ? 'listening' : 'error');
  }, [rec]);

  useEffect(() => {
    startListeningRef.current = startListening;
  });

  const startSession = useCallback(async () => {
    sessionEpochRef.current += 1;
    userActiveRef.current = true;
    processingTurnRef.current = false;
    setIsOpen(true);
    setErrorMessage(null);
    setIsMicMuted(false);
    mutedRef.current = false;
    setLastUserTranscript('');
    setLastSpokenReply('');
    setState('requesting_permission');

    if (!rec.supported) {
      setErrorMessage(
        'Voice recognition is not supported in this browser. Try Chrome or Edge, or use text chat.',
      );
      setState('error');
      return;
    }

    // Request explicit microphone permission once via getUserMedia before opening Web Speech API.
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        startAudioMeter(stream);
      } catch {
        userActiveRef.current = false;
        setErrorMessage(
          'Microphone permission denied. Enable microphone access to use Genie Live.',
        );
        setState('error');
        return;
      }
    }

    if (!userActiveRef.current) return;
    startListening();
  }, [rec.supported, startAudioMeter, startListening]);

  const endSession = useCallback(() => {
    sessionEpochRef.current += 1;
    userActiveRef.current = false;
    processingTurnRef.current = false;
    rec.stop();
    stopAudioMeter();
    synth.cancel();
    optionsRef.current.stopGeneration();
    setIsOpen(false);
    setState('ended');
  }, [rec, stopAudioMeter, synth]);

  const interrupt = useCallback(() => {
    sessionEpochRef.current += 1;
    synth.cancel();
    optionsRef.current.stopGeneration();
    processingTurnRef.current = false;
    if (userActiveRef.current && !mutedRef.current) {
      startListening();
    } else {
      setState('paused');
    }
  }, [synth, startListening]);

  const toggleMicMute = useCallback(() => {
    setIsMicMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      if (next) {
        rec.stop();
        if (userActiveRef.current && !synth.isSpeaking && !processingTurnRef.current) {
          setState('paused');
        }
      } else if (userActiveRef.current && !synth.isSpeaking && !processingTurnRef.current) {
        startListening();
      }
      return next;
    });
  }, [rec, synth.isSpeaking, startListening]);

  // Clean up immediately when user switches conversations or component unmounts.
  const prevConvRef = useRef(options.conversationId);
  useEffect(() => {
    if (
      prevConvRef.current &&
      options.conversationId &&
      prevConvRef.current !== options.conversationId
    ) {
      if (userActiveRef.current) {
        endSession();
      }
    }
    prevConvRef.current = options.conversationId;
  }, [options.conversationId, endSession]);

  useEffect(() => {
    unmountCleanupRef.current = () => {
      sessionEpochRef.current += 1;
      userActiveRef.current = false;
      rec.stop();
      synth.cancel();
      stopAudioMeter();
    };
  }, [rec, stopAudioMeter, synth]);

  useEffect(() => {
    return () => unmountCleanupRef.current();
  }, []);

  return {
    isOpen,
    state,
    language,
    setLanguage,
    isMicMuted,
    isSpeakerMuted: synth.isMuted,
    interimTranscript: rec.interimTranscript,
    lastUserTranscript,
    lastSpokenReply,
    errorMessage,
    audioLevel,
    speechSupported: rec.supported,
    synthesisSupported: synth.supported,
    startSession,
    endSession,
    interrupt,
    toggleMicMute,
    toggleSpeakerMute: synth.toggleMute,
  };
}
