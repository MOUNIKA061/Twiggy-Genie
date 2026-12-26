import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MCP_ENDPOINT_PATH, MCP_TOOL_NAMES } from '@twiggy/shared';
import { Copy, KeyRound, ShieldAlert, Terminal, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { Alert, Input, Label, Select } from '../components/ui/Field.js';
import { useAuth } from '../context/AuthContext.js';
import { createMcpTokenApi, listMcpTokensApi, revokeMcpTokenApi } from '../lib/api.js';
import { frontendEnv } from '../lib/env.js';
import { MCP_TOKENS_STALE_TIME_MS, queryKeys } from '../lib/queryKeys.js';

const TOOL_SUMMARIES: Record<(typeof MCP_TOOL_NAMES)[number], string> = {
  search_restaurants: 'Read-only · Search restaurants by city, cuisine, diet, price, rating, ETA',
  get_menu: 'Read-only · View safe restaurant dishes (preserves saved diet/allergens)',
  add_to_cart:
    'State-changing · Add a dish while enforcing dietary, allergen and availability checks',
  view_cart: 'Read-only · View authoritative cart totals, ETA & budget warnings',
  preview_order: 'Creates confirmation · Preview totals & expiry (never places order)',
  place_order: 'Consequential · Atomic checkout (requires valid confirmation_id)',
  track_order: 'Read-only · Track restart-safe order lifecycle status & ETA',
  cancel_order: 'Consequential · Cancel eligible order (PLACED or ACCEPTED only)',
};

export function DevelopersPage() {
  const { user, accessToken } = useAuth();
  const userId = user?.id ?? '';
  const queryClient = useQueryClient();

  const [label, setLabel] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('30');
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const mcpEndpointUrl = `${frontendEnv.apiBaseUrl.replace(/\/+$/, '')}${MCP_ENDPOINT_PATH}`;
  const exampleClientConfig = JSON.stringify(
    {
      mcpServers: {
        'twiggy-genie': {
          url: mcpEndpointUrl,
          headers: {
            Authorization: 'Bearer <YOUR_TWIGGY_MCP_TOKEN>',
          },
        },
      },
    },
    null,
    2,
  );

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

  const handleCopyConfig = async () => {
    await navigator.clipboard.writeText(exampleClientConfig);
    setCopiedConfig(true);
  };

  const statusVariant = (status: 'active' | 'expired' | 'revoked') => {
    if (status === 'active') return 'success';
    if (status === 'expired') return 'warning';
    return 'danger';
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="space-y-2">
        <Badge variant="brand">Remote Streamable HTTP MCP Server</Badge>
        <h1 className="text-2xl font-bold tracking-tight text-stone-900">
          Developers &amp; MCP Access
        </h1>
        <p className="text-sm text-stone-600">
          Connect compatible MCP clients to the stateless Streamable HTTP endpoint (
          <code>{mcpEndpointUrl}</code>). Personal bearer tokens are stored only as SHA-256 hashes —
          raw tokens are shown once upon creation.
        </p>
      </div>

      <Alert variant="warning">
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            <strong>Keep bearer tokens private:</strong> Anyone holding an active MCP token can
            browse menus, manage your cart, and place or cancel orders on your account. Never commit
            tokens to Git, paste them in public chats, or reuse your Supabase keys.
          </span>
        </div>
      </Alert>

      <Card>
        <CardHeader>
          <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900">
            <Terminal className="h-4 w-4 text-brand-600" aria-hidden="true" />
            Connection Details &amp; Available Tools
          </h2>
        </CardHeader>
        <CardContent className="space-y-4 text-sm text-stone-700">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
                MCP Endpoint URL
              </p>
              <code className="mt-1 block break-all text-xs font-semibold text-stone-900">
                {mcpEndpointUrl}
              </code>
            </div>
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
                Transport &amp; Auth
              </p>
              <p className="mt-1 text-xs font-medium text-stone-900">
                Streamable HTTP (stateless) · <code>Authorization: Bearer &lt;token&gt;</code>
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
                Example Generic MCP Client Configuration
              </p>
              <Button variant="secondary" size="sm" onClick={() => void handleCopyConfig()}>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                {copiedConfig ? 'Copied' : 'Copy JSON'}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-lg bg-stone-900 p-3 text-xs text-stone-100">
              {exampleClientConfig}
            </pre>
            <p className="text-xs text-stone-500">
              Configuration schemas vary between MCP hosts. Confirm whether your specific client
              supports remote Streamable HTTP with static Bearer headers; OAuth-based MCP
              authorization is not implemented for this endpoint.
            </p>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
              MCP Inspector v2.21.0 (Manual Testing)
            </p>
            <pre className="overflow-x-auto rounded-lg bg-stone-900 p-3 text-xs text-stone-100">
              {`npx @modelcontextprotocol/inspector@2.21.0 --web \`
  --transport http \`
  --server-url ${mcpEndpointUrl} \`
  --header "Authorization: Bearer <YOUR_TWIGGY_MCP_TOKEN>"`}
            </pre>
            <p className="text-xs text-stone-500">
              Pass <code>--header &quot;Authorization: Bearer &lt;token&gt;&quot;</code> explicitly.
              If connected without a Bearer token, Inspector receives <code>401</code> and attempts
              OAuth discovery / <code>POST /register</code> (expected <code>404</code> because this
              server uses opaque Bearer tokens, not OAuth).
            </p>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
              Available Tools ({MCP_TOOL_NAMES.length})
            </p>
            <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
              {MCP_TOOL_NAMES.map((toolName) => (
                <li key={toolName} className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:gap-3">
                  <code className="shrink-0 text-xs font-semibold text-brand-700">{toolName}</code>
                  <span className="text-xs text-stone-600">{TOOL_SUMMARIES[toolName]}</span>
                </li>
              ))}
            </ul>
          </div>
        </CardContent>
      </Card>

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
                placeholder="e.g. MCP Inspector (Local)"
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
