import { MailCheck, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AuthShell } from '../components/auth/AuthShell.js';
import { Button } from '../components/ui/Button.js';
import { Alert } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { parseAuthLinkError } from '../lib/authErrors.js';
import { isSupabaseUserEmailVerified } from '../lib/authRedirect.js';
import { getSupabaseBrowserClient } from '../lib/supabase.js';

type CallbackState = 'verifying' | 'verified' | 'needs_login' | 'error';

/**
 * Handles Supabase email verification and PKCE / token-hash callbacks safely on
 * desktop and mobile, including links opened in a different browser.
 */
export function AuthCallbackPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { status, profile, profileLoading, refreshProfile } = useAuth();
  const processedRef = useRef(false);
  const [cbState, setCbState] = useState<CallbackState>('verifying');
  const [message, setMessage] = useState<string>('Verifying your email address…');

  useEffect(() => {
    if (processedRef.current) return;
    processedRef.current = true;

    const run = async () => {
      const linkError = parseAuthLinkError(location.search, location.hash);
      if (linkError) {
        setCbState('error');
        setMessage(linkError);
        return;
      }

      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        setCbState('error');
        setMessage('Authentication is not configured in this environment.');
        return;
      }

      const params = new URLSearchParams(location.search);
      const tokenHash = params.get('token_hash');
      const otpType = params.get('type');
      const code = params.get('code');

      try {
        if (tokenHash && otpType) {
          const validType =
            otpType === 'recovery'
              ? 'recovery'
              : otpType === 'email_change'
                ? 'email_change'
                : 'email';
          const { data, error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: validType,
          });
          if (error) {
            setCbState('error');
            setMessage(
              error.message.toLowerCase().includes('expired')
                ? 'This verification link has expired. Please request a new email.'
                : 'This verification link is invalid or has already been used.',
            );
            return;
          }
          if (validType === 'recovery') {
            navigate('/reset-password', { replace: true });
            return;
          }
          if (data.session && isSupabaseUserEmailVerified(data.session.user)) {
            await refreshProfile();
            setCbState('verified');
            setMessage('Email verified! Redirecting you to Twiggy Genie…');
            return;
          }
        } else if (code) {
          // Check whether Supabase's detectSessionInUrl already exchanged this PKCE code
          // so we never double-exchange the same single-use code.
          const existing = await supabase.auth.getSession();
          if (existing.data.session && isSupabaseUserEmailVerified(existing.data.session.user)) {
            await refreshProfile();
            setCbState('verified');
            setMessage('Email verified! Redirecting you to Twiggy Genie…');
            return;
          }

          const { data, error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) {
            // Re-check once in case an in-flight automatic exchange just completed.
            const recheck = await supabase.auth.getSession();
            if (recheck.data.session && isSupabaseUserEmailVerified(recheck.data.session.user)) {
              await refreshProfile();
              setCbState('verified');
              setMessage('Email verified! Redirecting you to Twiggy Genie…');
              return;
            }
            // PKCE links opened in a different browser lack the local code verifier even
            // when Supabase already confirmed the email server-side.
            setCbState('needs_login');
            setMessage(
              'If you opened this verification link in a different browser or app, please sign in with your email and password to continue.',
            );
            return;
          }
          if (data.session && isSupabaseUserEmailVerified(data.session.user)) {
            await refreshProfile();
            setCbState('verified');
            setMessage('Email verified! Redirecting you to Twiggy Genie…');
            return;
          }
        } else {
          // Check implicit hash session processed automatically by detectSessionInUrl.
          const { data } = await supabase.auth.getSession();
          if (data.session && isSupabaseUserEmailVerified(data.session.user)) {
            await refreshProfile();
            setCbState('verified');
            setMessage('Email verified! Redirecting you to Twiggy Genie…');
            return;
          }
          setCbState('needs_login');
          setMessage('Your verification link was opened. Please sign in to continue.');
          return;
        }

        setCbState('needs_login');
        setMessage('Please sign in with your email and password to continue.');
      } catch {
        setCbState('error');
        setMessage(
          'We could not complete email verification. Please try signing in or resend the email.',
        );
      }
    };

    void run();
  }, [location.hash, location.search, navigate, refreshProfile]);

  useEffect(() => {
    if (cbState === 'verified' && status === 'authenticated' && !profileLoading) {
      navigate(profile?.is_complete ? '/genie/live' : '/onboarding', { replace: true });
    }
  }, [cbState, navigate, profile?.is_complete, profileLoading, status]);

  if (cbState === 'verifying') {
    return (
      <AuthShell
        title="Verifying your email"
        description="Please wait a moment while we confirm your account."
      >
        <p className="text-sm text-stone-600">{message}</p>
      </AuthShell>
    );
  }

  if (cbState === 'error') {
    return (
      <AuthShell
        title="Verification link issue"
        description="We couldn’t verify your email using this link."
      >
        <div className="space-y-4">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-amber-50 text-amber-700">
            <ShieldAlert className="h-5 w-5" />
          </span>
          <Alert variant="error">{message}</Alert>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Link to="/login" className="flex-1">
              <Button className="w-full">Back to login</Button>
            </Link>
            <Link to="/signup" className="flex-1">
              <Button variant="secondary" className="w-full">
                Create account
              </Button>
            </Link>
          </div>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={cbState === 'verified' ? 'Email verified' : 'Almost there'}
      description="Your account verification step has completed."
    >
      <div className="space-y-4">
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
          <MailCheck className="h-5 w-5" />
        </span>
        <Alert variant="success">{message}</Alert>
        <Link to="/login" className="block">
          <Button className="w-full">Sign in to continue</Button>
        </Link>
      </div>
    </AuthShell>
  );
}
