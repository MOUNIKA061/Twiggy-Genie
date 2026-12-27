/**
 * Opt-in, privacy-safe browser voice diagnostics. Enable on a device with
 * `?voiceDebug=1`; development builds log automatically. Never pass transcripts,
 * tokens, URLs, or request bodies to this helper.
 */
function isEnabled() {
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
  if (!isEnabled()) return;
  // Keep this payload deliberately metadata-only: no speech content or credentials.
  console.info('[Twiggy Voice]', { event, at: new Date().toISOString(), ...detail });
}
