import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, ShieldAlert, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label, Select } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { createMcpTokenApi, listMcpTokensApi, revokeMcpTokenApi } from '../lib/api.js';
import { frontendEnv } from '../lib/env.js';
import { MCP_TOKENS_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

export function DevelopersPage() {
  const { user, accessToken } = useAuth();
  const userId = user?.id ?? '';
  const queryClient = useQueryClient();

  const [label, setLabel] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('30');
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const tokensQuery = useQuery({
    queryKey: queryKeys.mcpTokens(userId),
    queryFn: () => listMcpTokensApi(accessToken ?? ''),
    enabled: Boolean(accessToken && userId),
    staleTime: MCP_TOKENS_STALE_TIME_MS,
  });

  const createMutation = useMutation({
    mutationFn: (input: { label: string; expires_in_days: number }) =>
      createMcpTokenApi(accessToken ?? '', input),
    onSuccess: (data) => {
      setRevealedToken(data.token);
      setCopied(false);
      setLabel('');
      setFormError(null);
      if (userId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens(userId) });
      }
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Failed to create token.');
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (tokenId: string) => revokeMcpTokenApi(accessToken ?? '', tokenId),
    onSuccess: () => {
      if (userId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens(userId) });
      }
    },
  });

  const handleCreate = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = label.trim();
    if (!trimmed) {
      setFormError('Please provide a descriptive name for this token.');
      return;
    }
    createMutation.mutate({
      label: trimmed,
      expires_in_days: Number(expiresInDays),
    });
  };

  const handleCopy = async () => {
    if (!revealedToken) return;
    await navigator.clipboard.writeText(revealedToken);
    setCopied(true);
  };

  const statusVariant = (status: 'active' | 'expired' | 'revoked') => {
    if (status === 'active') return 'success';
    if (status === 'expired') return 'warning';
    return 'danger';
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="space-y-2">
        <Badge variant="brand">Phase 3 · MCP Token Infrastructure</Badge>
        <h1 className="text-2xl font-bold tracking-tight text-stone-900">
          Developers &amp; MCP Tokens
        </h1>
        <p className="text-sm text-stone-600">
          Generate personal bearer tokens for the upcoming remote MCP server (<code>/mcp</code>,
          Phase 5). Only SHA-256 hashes are stored in PostgreSQL — raw tokens are displayed once.
        </p>
      </div>

      <Alert variant="warning">
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            <strong>Keep tokens private:</strong> Anyone holding an active MCP token can act on
            behalf of your Twiggy Genie account. Never commit tokens to Git or share them publicly.
          </span>
        </div>
      </Alert>

      <Card>
        <CardHeader>
          <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900">
            <KeyRound className="h-4 w-4 text-brand-600" aria-hidden="true" />
            Generate a new MCP token
          </h2>
        </CardHeader>
        <CardContent className="space-y-4">
          {formError ? <Alert variant="error">{formError}</Alert> : null}

          {revealedToken ? (
            <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-sm font-medium text-emerald-900">
                Copy this token now — it will not be shown again:
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <code className="flex-1 overflow-x-auto rounded border border-emerald-200 bg-white px-3 py-2 text-xs text-stone-900">
                  {revealedToken}
                </code>
                <Button variant="secondary" size="sm" onClick={() => void handleCopy()}>
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
            </div>
          ) : null}

          <form
            className="grid gap-4 sm:grid-cols-[1fr_180px_auto] sm:items-end"
            onSubmit={handleCreate}
          >
            <div className="space-y-1.5">
              <Label htmlFor="token-label">Token name</Label>
              <Input
                id="token-label"
                required
                maxLength={80}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Claude Desktop (Laptop)"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="token-expiry">Expiration</Label>
              <Select
                id="token-expiry"
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(e.target.value)}
              >
                <option value="7">7 days</option>
                <option value="30">30 days</option>
                <option value="90">90 days</option>
                <option value="365">1 year</option>
              </Select>
            </div>
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending ? 'Creating…' : 'Generate token'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold text-stone-900">Your MCP tokens</h2>
        </CardHeader>
        <CardContent>
          {tokensQuery.isPending ? (
            <p className="text-sm text-stone-600">Loading tokens…</p>
          ) : tokensQuery.isError ? (
            <Alert variant="error">
              {tokensQuery.error instanceof Error
                ? tokensQuery.error.message
                : 'Failed to load tokens.'}
            </Alert>
          ) : tokensQuery.data.tokens.length === 0 ? (
            <p className="text-sm text-stone-600">No MCP tokens created yet.</p>
          ) : (
            <ul className="divide-y divide-stone-100">
              {tokensQuery.data.tokens.map((tok) => (
                <li
                  key={tok.id}
                  className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-stone-900">{tok.label}</span>
                      <Badge variant={statusVariant(tok.status)}>{tok.status}</Badge>
                    </div>
                    <p className="text-xs text-stone-500">
                      Prefix: <code className="text-stone-700">{tok.token_prefix}…</code> · Created{' '}
                      {new Date(tok.created_at).toLocaleDateString()}
                      {tok.expires_at
                        ? ` · Expires ${new Date(tok.expires_at).toLocaleDateString()}`
                        : ''}
                    </p>
                  </div>
                  {tok.status === 'active' ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(tok.id)}
                      className="text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      Revoke
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold text-stone-900">
            Competition Evaluation Token Endpoint
          </h2>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-stone-600">
          <p>
            Automated evaluators provision isolated users with{' '}
            <code>POST {frontendEnv.apiBaseUrl}/api/eval/token</code>:
          </p>
          <pre className="overflow-x-auto rounded-lg bg-stone-900 p-3 text-xs text-stone-100">
            {`curl -X POST ${frontendEnv.apiBaseUrl}/api/eval/token \\
  -H "Content-Type: application/json" \\
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Hyderabad","budget":500}'`}
          </pre>
        </CardContent>
      </Card>
    </div>
  );
}
