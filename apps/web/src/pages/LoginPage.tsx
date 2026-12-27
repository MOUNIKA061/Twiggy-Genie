import { Eye, EyeOff, RefreshCw } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { AuthShell } from '../components/auth/AuthShell.js';
import { Button } from '../components/ui/Button.js';
import { Alert, Input, Label } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { useCooldown } from '../hooks/useCooldown.js';
import { parseAuthLinkError, RESEND_COOLDOWN_SECONDS } from '../lib/authErrors.js';

function safePath(value: string | null) {
  return value && value.startsWith('/') && !value.startsWith('//') ? value : null;
}
export function LoginPage() {
  const { status, profile, profileLoading, signIn, resendConfirmationEmail } = useAuth();
  const [params] = useSearchParams();
  const location = useLocation();
  const cooldown = useCooldown(RESEND_COOLDOWN_SECONDS);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [showResend, setShowResend] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (status === 'authenticated' && !profileLoading)
    return (
      <Navigate
        to={profile?.is_complete ? (safePath(params.get('next')) ?? '/genie') : '/onboarding'}
        replace
      />
    );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    setNotice(null);
    setShowResend(false);
    setSubmitting(true);
    const result = await signIn(email, password);
    setSubmitting(false);
    if (result.error) {
      setError(result.error);
      setShowResend(Boolean(result.emailUnconfirmed));
    }
  };
  const resend = async () => {
    if (!email.trim() || resending || cooldown.isCoolingDown) return;
    setResending(true);
    const result = await resendConfirmationEmail(email);
    setResending(false);
    if (result.error) setError(result.error);
    else {
      setNotice(
        'If this account is awaiting confirmation, a fresh verification email has been sent.',
      );
      cooldown.start();
    }
  };
  return (
    <AuthShell title="Welcome back" description="Sign in to continue ordering with Twiggy Genie.">
      <div className="space-y-4">
        {status === 'unconfigured' ? (
          <Alert variant="warning">Sign-in is not configured in this environment.</Alert>
        ) : null}
        {parseAuthLinkError(location.search, location.hash) ? (
          <Alert variant="warning">{parseAuthLinkError(location.search, location.hash)}</Alert>
        ) : null}
        {error ? <Alert variant="error">{error}</Alert> : null}
        {notice ? <Alert variant="success">{notice}</Alert> : null}
        {showResend ? (
          <Button
            variant="secondary"
            className="w-full"
            disabled={resending || cooldown.isCoolingDown}
            onClick={() => void resend()}
          >
            <RefreshCw className={`h-4 w-4 ${resending ? 'animate-spin' : ''}`} />
            {resending
              ? 'Sending…'
              : cooldown.isCoolingDown
                ? `Resend in ${cooldown.secondsLeft}s`
                : 'Resend confirmation email'}
          </Button>
        ) : null}
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <div className="space-y-1.5">
            <Label htmlFor="login-email">Email address</Label>
            <Input
              id="login-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="login-password">Password</Label>
              <Link
                to="/forgot-password"
                className="text-xs font-semibold text-brand-700 hover:underline"
              >
                Forgot password?
              </Link>
            </div>
            <div className="relative">
              <Input
                id="login-password"
                type={visible ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Enter your password"
                className="pr-11"
              />
              <button
                type="button"
                aria-label={visible ? 'Hide password' : 'Show password'}
                onClick={() => setVisible((value) => !value)}
                className="absolute inset-y-0 right-0 grid w-10 place-items-center text-stone-400 hover:text-stone-700"
              >
                {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          <Button
            type="submit"
            className="w-full"
            disabled={submitting || status === 'unconfigured'}
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
        <p className="pt-1 text-center text-sm text-stone-600">
          New to Twiggy Genie?{' '}
          <Link to="/signup" className="font-semibold text-brand-700 hover:underline">
            Create an account
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
