import { Eye, EyeOff, MailCheck, RefreshCw } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { AuthShell } from '../components/auth/AuthShell.js';
import { Button } from '../components/ui/Button.js';
import { Alert, Input, Label } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { useCooldown } from '../hooks/useCooldown.js';
import { RESEND_COOLDOWN_SECONDS } from '../lib/authErrors.js';
import { maskEmailAddress } from '../lib/authRedirect.js';

export function SignupPage() {
  const { status, profile, profileLoading, signUp, resendConfirmationEmail } = useAuth();
  const cooldown = useCooldown(RESEND_COOLDOWN_SECONDS);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  if (status === 'authenticated' && !profileLoading)
    return <Navigate to={profile?.is_complete ? '/genie' : '/onboarding'} replace />;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    if (password.length < 6) return setError('Use at least 6 characters for your password.');
    if (password !== confirmPassword) return setError('The passwords do not match.');
    setSubmitting(true);
    const result = await signUp(email, password);
    setSubmitting(false);
    if (result.error) return setError(result.error);
    if (result.requiresEmailConfirmation) {
      setPendingEmail(email.trim());
      cooldown.start();
    }
  };
  const resend = async () => {
    if (!pendingEmail || resending || cooldown.isCoolingDown) return;
    setResending(true);
    const result = await resendConfirmationEmail(pendingEmail);
    setResending(false);
    if (result.error) setError(result.error);
    else {
      setNotice(
        'If this account is awaiting confirmation, a fresh verification email has been sent.',
      );
      cooldown.start();
    }
  };
  if (pendingEmail)
    return (
      <AuthShell
        title="Check your inbox"
        description={`We've sent a verification link to ${maskEmailAddress(pendingEmail)}. Verify your email to start using Genie.`}
      >
        <div className="space-y-4">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-brand-50 text-brand-700">
            <MailCheck className="h-5 w-5" />
          </span>
          {error ? <Alert variant="error">{error}</Alert> : null}
          {notice ? <Alert variant="success">{notice}</Alert> : null}
          <p className="text-sm text-stone-600">
            Check your inbox and spam or junk folder. It can take a moment for a verification email
            to arrive. You will not be able to use Genie, your cart, or checkout until verified.
          </p>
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
                : 'Resend verification email'}
          </Button>
          <div className="flex justify-between text-sm">
            <button
              type="button"
              className="text-stone-600 hover:underline"
              onClick={() => {
                setPendingEmail(null);
                setError(null);
                setNotice(null);
              }}
            >
              Use another email
            </button>
            <Link to="/login" className="font-semibold text-brand-700 hover:underline">
              Sign in
            </Link>
          </div>
        </div>
      </AuthShell>
    );
  return (
    <AuthShell
      title="Create your account"
      description="Start simply. You can add food preferences after you’re verified."
    >
      <div className="space-y-4">
        {status === 'unconfigured' ? (
          <Alert variant="warning">Sign-up is not configured in this environment.</Alert>
        ) : null}
        {error ? <Alert variant="error">{error}</Alert> : null}
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <div className="space-y-1.5">
            <Label htmlFor="signup-email">Email address</Label>
            <Input
              id="signup-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="signup-password">Password</Label>
            <div className="relative">
              <Input
                id="signup-password"
                type={visible ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={6}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least 6 characters"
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
            <p className="text-xs text-stone-500">Use at least 6 characters.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="signup-confirm-password">Confirm password</Label>
            <Input
              id="signup-confirm-password"
              type={visible ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="Re-enter your password"
            />
          </div>
          <Button
            type="submit"
            className="w-full"
            disabled={submitting || status === 'unconfigured'}
          >
            {submitting ? 'Creating account…' : 'Create account'}
          </Button>
        </form>
        <p className="pt-1 text-center text-sm text-stone-600">
          Already have an account?{' '}
          <Link to="/login" className="font-semibold text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
