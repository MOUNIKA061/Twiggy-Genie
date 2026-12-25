import { ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { parseAuthLinkError } from '../lib/authErrors.js';

export function ResetPasswordPage() {
  const { status, updatePassword } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const linkError = parseAuthLinkError(location.search, location.hash);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || done) return;
    setError(null);

    if (password.length < 6) {
      setError('New password must be at least 6 characters long.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    const result = await updatePassword(password);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    setDone(true);
    setTimeout(() => navigate('/login', { replace: true }), 1500);
  };

  return (
    <Card className="mx-auto max-w-md">
      <CardHeader>
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-5 w-5 text-brand-600" aria-hidden="true" />
          <h1 className="text-xl font-semibold text-stone-900">Choose a new password</h1>
        </div>
        <p className="mt-1 text-sm text-stone-600">
          Open this page using the recovery link sent to your email to set a new password.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {linkError ? (
          <Alert variant="error">
            {linkError}{' '}
            <Link to="/forgot-password" className="font-medium underline">
              Request a new reset link
            </Link>
            .
          </Alert>
        ) : status !== 'authenticated' && status !== 'loading' ? (
          <Alert variant="warning">
            No active recovery session detected. Please request a fresh link from{' '}
            <Link to="/forgot-password" className="font-medium underline">
              Forgot password
            </Link>
            .
          </Alert>
        ) : null}

        {error ? <Alert variant="error">{error}</Alert> : null}
        {done ? (
          <Alert variant="success">Password updated! Redirecting you to sign in…</Alert>
        ) : null}

        <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="reset-password">New password</Label>
            <Input
              id="reset-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="reset-confirm-password">Confirm new password</Label>
            <Input
              id="reset-confirm-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>

          <Button
            type="submit"
            className="w-full"
            disabled={submitting || status !== 'authenticated' || done}
          >
            {submitting ? 'Updating…' : 'Update password'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
