/**
 * Opt-in, privacy-safe browser voice diagnostics. Enable on a device with
 * `?voiceDebug=1`; development builds log automatically. Never pass transcripts,
 * tokens, URLs, or request bodies to this helper.
 */
export interface VoiceDiagnosticEntry {
  event: string;
  at: string;
  detail: Record<string, unknown>;
}

const history: VoiceDiagnosticEntry[] = [];
const listeners = new Set<(entries: ReadonlyArray<VoiceDiagnosticEntry>) => void>();

export function isVoiceDiagnosticsEnabled() {
  if (import.meta.env.DEV) return true;
  if (typeof window === 'undefined') return false;
  try {
    const enabled = new URLSearchParams(window.location.search).get('voiceDebug') === '1';
    if (enabled) window.sessionStorage.setItem('twiggy_voice_debug', '1');
    return enabled || window.sessionStorage.getItem('twiggy_voice_debug') === '1';
  } catch {
    return false;
  }
}

export function voiceDiagnostic(event: string, detail: Record<string, unknown> = {}) {
  if (!isVoiceDiagnosticsEnabled()) return;
  // Keep this payload deliberately metadata-only: no speech content or credentials.
  const entry: VoiceDiagnosticEntry = { event, at: new Date().toISOString(), detail };
  history.push(entry);
  if (history.length > 40) history.splice(0, history.length - 40);
  listeners.forEach((listener) => listener(history));
  console.info('[Twiggy Voice]', { event, at: entry.at, ...detail });
}

export function subscribeVoiceDiagnostics(
  listener: (entries: ReadonlyArray<VoiceDiagnosticEntry>) => void,
) {
  if (!isVoiceDiagnosticsEnabled()) return () => {};
  listener(history);
  listeners.add(listener);
  return () => listeners.delete(listener);
}
