import { UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';

export function SignupPage() {
  const { status, profile, profileLoading, signUp } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmationSent, setConfirmationSent] = useState(false);

  if (status === 'authenticated' && !profileLoading) {
    return <Navigate to={profile?.is_complete ? '/genie' : '/onboarding'} replace />;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setConfirmationSent(false);

    if (password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    const result = await signUp(email, password);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    if (result.requiresEmailConfirmation) {
      setConfirmationSent(true);
    }
  };

  return (
    <Card className="mx-auto max-w-md">
      <CardHeader>
        <div className="flex items-center gap-2.5">
          <UserPlus className="h-5 w-5 text-brand-600" aria-hidden="true" />
          <h1 className="text-xl font-semibold text-stone-900">Create your account</h1>
        </div>
        <p className="mt-1 text-sm text-stone-600">
          Set up your Twiggy Genie account to configure dietary safety rules and allergies.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {status === 'unconfigured' ? (
          <Alert variant="warning">
            Supabase authentication is not configured yet. Add <code>VITE_SUPABASE_URL</code> and{' '}
            <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> to <code>apps/web/.env</code>.
          </Alert>
        ) : null}

        {error ? <Alert variant="error">{error}</Alert> : null}

        {confirmationSent ? (
          <Alert variant="success">
            Account created! Please check your email inbox and click the confirmation link before
            signing in.
          </Alert>
        ) : null}

        <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="signup-email">Email</Label>
            <Input
              id="signup-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signup-password">Password</Label>
            <Input
              id="signup-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 6 characters"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signup-confirm-password">Confirm password</Label>
            <Input
              id="signup-confirm-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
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

        <p className="text-center text-sm text-stone-600">
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
