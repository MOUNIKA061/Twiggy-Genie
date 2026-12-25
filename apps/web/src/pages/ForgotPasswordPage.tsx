import { KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { useCooldown } from '../hooks/useCooldown.js';
import { RESEND_COOLDOWN_SECONDS } from '../lib/authErrors.js';

export function ForgotPasswordPage() {
  const { status, requestPasswordReset } = useAuth();
  const cooldown = useCooldown(RESEND_COOLDOWN_SECONDS);

  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || cooldown.isCoolingDown) return;
    setError(null);
    setSent(false);
    setSubmitting(true);

    const result = await requestPasswordReset(email);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    setSent(true);
    cooldown.start();
  };

  return (
    <Card className="mx-auto max-w-md">
      <CardHeader>
        <div className="flex items-center gap-2.5">
          <KeyRound className="h-5 w-5 text-brand-600" aria-hidden="true" />
          <h1 className="text-xl font-semibold text-stone-900">Reset your password</h1>
        </div>
        <p className="mt-1 text-sm text-stone-600">
          Enter your email address and we&apos;ll send you a password recovery link.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? <Alert variant="error">{error}</Alert> : null}
        {sent ? (
          <Alert variant="success">
            If an account exists for that email, a password reset link has been sent. Please check
            your inbox and spam folder.
          </Alert>
        ) : null}

        <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="forgot-email">Email</Label>
            <Input
              id="forgot-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <Button
            type="submit"
            className="w-full"
            disabled={submitting || cooldown.isCoolingDown || status === 'unconfigured'}
          >
            {submitting
              ? 'Sending link…'
              : cooldown.isCoolingDown
                ? `Send again in ${cooldown.secondsLeft}s`
                : 'Send reset link'}
          </Button>
        </form>

        <p className="text-center text-sm text-stone-600">
          <Link to="/login" className="font-medium text-brand-700 hover:underline">
            Back to sign in
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
