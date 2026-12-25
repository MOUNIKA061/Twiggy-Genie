import { LogIn } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';

function getSafeNextPath(raw: string | null): string | null {
  if (!raw) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  return raw;
}

export function LoginPage() {
  const { status, profile, profileLoading, signIn } = useAuth();
  const [searchParams] = useSearchParams();
  const nextPath = getSafeNextPath(searchParams.get('next'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === 'authenticated' && !profileLoading) {
    if (profile && !profile.is_complete) {
      return <Navigate to="/onboarding" replace />;
    }
    return <Navigate to={nextPath ?? '/genie'} replace />;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    const result = await signIn(email, password);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
    }
  };

  return (
    <Card className="mx-auto max-w-md">
      <CardHeader>
        <div className="flex items-center gap-2.5">
          <LogIn className="h-5 w-5 text-brand-600" aria-hidden="true" />
          <h1 className="text-xl font-semibold text-stone-900">Sign in to Twiggy Genie</h1>
        </div>
        <p className="mt-1 text-sm text-stone-600">
          Access your dietary profile, orders, Genie assistant, and developer MCP tokens.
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

        <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="login-email">Email</Label>
            <Input
              id="login-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="login-password">Password</Label>
              <Link
                to="/forgot-password"
                className="text-xs font-medium text-brand-700 hover:underline"
              >
                Forgot password?
              </Link>
            </div>
            <Input
              id="login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
            />
          </div>

          <Button
            type="submit"
            className="w-full"
            disabled={submitting || status === 'unconfigured'}
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>

        <p className="text-center text-sm text-stone-600">
          New to Twiggy Genie?{' '}
          <Link to="/signup" className="font-medium text-brand-700 hover:underline">
            Create an account
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
