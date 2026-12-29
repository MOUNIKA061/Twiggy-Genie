import type { ApprovalAction, GenieApprovalPreview, OrderDto } from '@twiggy/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildConciseSpokenDiscoverySummary,
  buildSpokenApprovalPreview,
  buildSpokenOrderSummary,
  classifyVoiceApprovalUtterance,
  formatTextForSpeech,
  isUncertainApprovalHedge,
  type VoiceLanguageOption,
  type VoiceSessionState,
} from '../lib/voiceFormat.js';
import type { GenieSendResult } from './useGenieChat.js';
import { useSpeechRecognition } from './useSpeechRecognition.js';
import { useSpeechSynthesis } from './useSpeechSynthesis.js';
import { voiceDiagnostic } from '../lib/voiceDiagnostics.js';

export interface UseVoiceSessionOptions {
  conversationId?: string | undefined;
  pendingApproval: GenieApprovalPreview | null;
  defaultLanguage?: VoiceLanguageOption | undefined;
  voiceOutputEnabled?: boolean | undefined;
  sendMessage: (text: string, opts?: { turnId?: string }) => Promise<GenieSendResult | null>;
  submitApproval: (
    confirmationId: string,
    action: ApprovalAction,
  ) => Promise<{ order?: OrderDto; error?: string }>;
  stopGeneration: () => void;
}

export interface VoiceSessionStartOptions {
  /** Locally generated greeting for a genuinely new voice session. */
  welcomeText?: string;
  /** Typed prompts and restored conversations take precedence over a greeting. */
  greet?: boolean;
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
  const [language, setLanguage] = useState<VoiceLanguageOption>(options.defaultLanguage ?? 'en-IN');
  const [lastUserTranscript, setLastUserTranscript] = useState('');
  const [lastSpokenReply, setLastSpokenReply] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [needsUserResume, setNeedsUserResume] = useState(false);
  const audioLevel = 0;

  const sessionEpochRef = useRef(0);
  const userActiveRef = useRef(false);
  const mutedRef = useRef(false);
  const processingTurnRef = useRef(false);
  const lastTurnTextRef = useRef<{ text: string; atMs: number } | null>(null);
  const optionsRef = useRef(options);
  const languageRef = useRef(language);
  const recStopRef = useRef<() => void>(() => {});
  const startListeningRef = useRef<() => void>(() => {});
  const backgroundPausedRef = useRef(false);
  const greetedSessionRef = useRef(false);

  useEffect(() => {
    optionsRef.current = options;
    languageRef.current = language;
    mutedRef.current = isMicMuted;
  });

  useEffect(() => {
    voiceDiagnostic('voice_state_transition', { state });
  }, [state]);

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
        if (optionsRef.current.voiceOutputEnabled === false) {
          processingTurnRef.current = false;
          if (!mutedRef.current) {
            startListeningRef.current();
          } else {
            setState('paused');
          }
          return;
        }
        // Do not show Speaking until the browser's SpeechSynthesis.onstart fires.
        setState('thinking');
        synth.speak(
          formatted,
          languageRef.current,
          () => {
            if (sessionEpochRef.current !== turnEpoch || !userActiveRef.current) return;
            processingTurnRef.current = false;
            if (backgroundPausedRef.current) {
              setNeedsUserResume(true);
              setState('paused');
              return;
            }
            if (!mutedRef.current) {
              startListeningRef.current();
            } else {
              setState('paused');
            }
          },
          () => setState('speaking'),
        );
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
        // Only pure hedging or low-confidence yes prompts for clarification.
        // Edits and questions ("no, make it two", "add a naan", "how much is delivery?")
        // fall through to the agent so the cart updates and revokes stale previews cleanly.
        if (isUncertainApprovalHedge(clean, confidence)) {
          speakAndResume(
            `Just to be sure, should I place your order for ${pending.total_inr} rupees? Please say yes confirm my order, or tell me what you want to change.`,
          );
          return;
        }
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

      voiceDiagnostic('backend_request_submission', {
        characters: clean.length,
        hasConversation: Boolean(optionsRef.current.conversationId),
      });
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
        speakAndResume(buildSpokenApprovalPreview(result.pendingApproval));
        return;
      }

      if (result.recommendations.length > 0) {
        speakAndResume(
          buildConciseSpokenDiscoverySummary(result.recommendations, {
            preferenceAlert: result.preferenceAlert ?? null,
          }),
        );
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
    onListeningChange: (listening) => {
      if (!userActiveRef.current || mutedRef.current || processingTurnRef.current) return;
      if (listening) {
        setNeedsUserResume(false);
        setState('listening');
      } else {
        setState('paused');
      }
    },
    onError: (code, message) => {
      if (!userActiveRef.current) return;
      setErrorMessage(message);
      const needsTap =
        code === 'not-allowed' ||
        code === 'service-not-allowed' ||
        code === 'start_failed' ||
        code === 'restart_failed';
      setNeedsUserResume(needsTap);
      setState(
        code === 'unsupported' || code === 'not-allowed' || code === 'service-not-allowed'
          ? 'error'
          : 'paused',
      );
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
    if (ok) {
      // Recognition onstart is the sole authority for the visible Listening state.
      setState('requesting_permission');
    } else {
      setNeedsUserResume(true);
      setState('error');
    }
  }, [rec]);

  useEffect(() => {
    startListeningRef.current = startListening;
  });

  const startSession = useCallback(
    (startOptions: VoiceSessionStartOptions = {}) => {
      sessionEpochRef.current += 1;
      userActiveRef.current = true;
      processingTurnRef.current = false;
      setIsOpen(true);
      setErrorMessage(null);
      setIsMicMuted(false);
      mutedRef.current = false;
      setLastUserTranscript('');
      setLastSpokenReply('');
      setNeedsUserResume(false);
      backgroundPausedRef.current = false;
      setState('requesting_permission');

      voiceDiagnostic('voice_session_start_requested', {
        secureContext: typeof window !== 'undefined' && window.isSecureContext,
        recognitionSupported: rec.supported,
        synthesisSupported: synth.supported,
      });

      if (!rec.supported) {
        setErrorMessage(
          'Voice recognition is not supported in this browser. Try Chrome or Edge, or use text chat.',
        );
        setState('error');
        return;
      }
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        userActiveRef.current = false;
        setErrorMessage(
          'Voice requires a secure HTTPS connection. Open Twiggy Genie over HTTPS and try again.',
        );
        setState('error');
        return;
      }

      // Both calls run in the direct Start Talking tap. Do not await getUserMedia here:
      // awaiting a permission probe loses mobile user activation before recognition.start().
      synth.prime();
      // Ask for microphone access while still in the trusted tap. The transient
      // stream is stopped immediately; SpeechRecognition remains the sole live
      // input and is started after Genie has finished the welcome.
      if (navigator.mediaDevices?.getUserMedia) {
        void navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then((stream) => {
            stream.getTracks().forEach((track) => track.stop());
            voiceDiagnostic('microphone_permission', { state: 'granted' });
          })
          .catch((error: unknown) => {
            voiceDiagnostic('microphone_permission', {
              state: 'denied_or_unavailable',
              name: error instanceof Error ? error.name : 'unknown',
            });
          });
      }
      if (navigator.permissions?.query) {
        void navigator.permissions
          .query({ name: 'microphone' as PermissionName })
          .then((permission) =>
            voiceDiagnostic('microphone_permission', { state: permission.state }),
          )
          .catch(() => voiceDiagnostic('microphone_permission', { state: 'unavailable' }));
      }
      const welcome =
        startOptions.greet && !greetedSessionRef.current
          ? startOptions.welcomeText?.trim()
          : undefined;
      if (welcome && synth.supported && !mutedRef.current) {
        greetedSessionRef.current = true;
        setLastSpokenReply(welcome);
        setState('welcoming');
        // Keep half-duplex turn taking: microphone activation begins only after
        // the local greeting ends (or synthesis reports an error).
        synth.speak(
          welcome,
          languageRef.current,
          () => {
            if (!userActiveRef.current) return;
            startListeningRef.current();
          },
          () => setState('speaking'),
        );
        return;
      }
      startListening();
    },
    [rec.supported, startListening, synth],
  );

  const endSession = useCallback(() => {
    sessionEpochRef.current += 1;
    userActiveRef.current = false;
    greetedSessionRef.current = false;
    processingTurnRef.current = false;
    rec.stop();
    synth.cancel();
    optionsRef.current.stopGeneration();
    setIsOpen(false);
    setState('ended');
  }, [rec, synth]);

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

  const resumeSession = useCallback(() => {
    if (!userActiveRef.current) return;
    backgroundPausedRef.current = false;
    setErrorMessage(null);
    setNeedsUserResume(false);
    startListening();
  }, [startListening]);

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
    const onVisibilityChange = () => {
      if (!userActiveRef.current || document.visibilityState !== 'hidden') return;
      backgroundPausedRef.current = true;
      rec.stop();
      synth.cancel();
      processingTurnRef.current = false;
      setNeedsUserResume(true);
      setState('paused');
      voiceDiagnostic('voice_session_backgrounded');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [rec, synth]);

  useEffect(() => {
    unmountCleanupRef.current = () => {
      sessionEpochRef.current += 1;
      userActiveRef.current = false;
      rec.stop();
      synth.cancel();
    };
  }, [rec, synth]);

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
    needsUserResume,
    speechSupported: rec.supported,
    synthesisSupported: synth.supported,
    startSession,
    endSession,
    interrupt,
    resumeSession,
    toggleMicMute,
    toggleSpeakerMute: synth.toggleMute,
  };
}
