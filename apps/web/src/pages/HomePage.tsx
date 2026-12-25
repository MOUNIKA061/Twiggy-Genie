import { useQuery } from '@tanstack/react-query';
import { MCP_TOOL_NAMES, SUPPORTED_CITIES } from '@twiggy/shared';
import {
  CheckCircle2,
  Clock,
  RefreshCw,
  ServerCrash,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card, CardContent, CardHeader } from '../components/ui/Card.js';
import { fetchHealth, fetchReadiness, fetchStatus } from '../lib/api.js';
import { frontendEnv } from '../lib/env.js';

function statusBadgeVariant(status: 'ready' | 'not_configured' | 'unavailable' | 'degraded') {
  if (status === 'ready') return 'success';
  if (status === 'not_configured') return 'warning';
  return 'danger';
}

export function HomePage() {
  const healthQuery = useQuery({
    queryKey: ['system', 'health'],
    queryFn: () => fetchHealth(),
    retry: 1,
  });

  const readinessQuery = useQuery({
    queryKey: ['system', 'ready'],
    queryFn: () => fetchReadiness(),
    retry: 0,
  });

  const statusQuery = useQuery({
    queryKey: ['system', 'status'],
    queryFn: () => fetchStatus(),
    retry: 1,
  });

  const refreshAll = () => {
    void healthQuery.refetch();
    void readinessQuery.refetch();
    void statusQuery.refetch();
  };

  const isRefreshing =
    healthQuery.isFetching || readinessQuery.isFetching || statusQuery.isFetching;

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl space-y-3">
            <Badge variant="brand">Phase 1 · Foundation Shell</Badge>
            <h1 className="text-3xl font-bold tracking-tight text-stone-900 sm:text-4xl">
              Safety-first AI food ordering for six Indian cities
            </h1>
            <p className="text-base leading-relaxed text-stone-600">
              Twiggy Genie combines a deterministic commerce API, a remote MCP server, and a
              conversational assistant. This phase delivers the working monorepo shell, live backend
              diagnostics, and documented dataset &amp; security contracts.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              to="/developers"
              className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
            >
              <Terminal className="h-4 w-4" aria-hidden="true" />
              MCP Contract
            </Link>
            <Button variant="secondary" onClick={refreshAll} disabled={isRefreshing}>
              <RefreshCw
                className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              Refresh status
            </Button>
          </div>
        </div>
      </section>

      <section aria-labelledby="connectivity-heading" className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 id="connectivity-heading" className="text-lg font-semibold text-stone-900">
            Live Backend Connectivity
          </h2>
          <code className="rounded bg-stone-100 px-2 py-1 text-xs text-stone-700">
            {frontendEnv.apiBaseUrl}
          </code>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <Card>
            <CardHeader className="flex items-center justify-between">
              <span className="text-sm font-semibold text-stone-900">Liveness (/health)</span>
              {healthQuery.isPending ? (
                <Badge variant="neutral">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  Checking
                </Badge>
              ) : healthQuery.isSuccess ? (
                <Badge variant="success">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Healthy
                </Badge>
              ) : (
                <Badge variant="danger">
                  <ServerCrash className="h-3.5 w-3.5" aria-hidden="true" />
                  Unreachable
                </Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-stone-600">
              {healthQuery.isPending ? (
                <p>Connecting to backend health endpoint…</p>
              ) : healthQuery.isSuccess ? (
                <dl className="space-y-1.5">
                  <div className="flex justify-between">
                    <dt>Service</dt>
                    <dd className="font-medium text-stone-900">{healthQuery.data.service}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Version</dt>
                    <dd className="font-medium text-stone-900">{healthQuery.data.version}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Uptime</dt>
                    <dd className="font-medium text-stone-900">
                      {healthQuery.data.uptimeSeconds.toFixed(1)}s
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="text-rose-700">{healthQuery.error.message}</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex items-center justify-between">
              <span className="text-sm font-semibold text-stone-900">Readiness (/ready)</span>
              {readinessQuery.isPending ? (
                <Badge variant="neutral">Checking</Badge>
              ) : readinessQuery.isSuccess ? (
                <Badge variant={readinessQuery.data.data.ready ? 'success' : 'warning'}>
                  {readinessQuery.data.data.ready
                    ? 'Ready'
                    : `Shell (${readinessQuery.data.httpStatus})`}
                </Badge>
              ) : (
                <Badge variant="danger">Error</Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-stone-600">
              {readinessQuery.isPending ? (
                <p>Checking dependency readiness…</p>
              ) : readinessQuery.isSuccess ? (
                <ul className="space-y-2">
                  <li className="flex items-center justify-between gap-2">
                    <span>Supabase Auth</span>
                    <Badge
                      variant={statusBadgeVariant(
                        readinessQuery.data.data.dependencies.supabase.status,
                      )}
                    >
                      {readinessQuery.data.data.dependencies.supabase.status}
                    </Badge>
                  </li>
                  <li className="flex items-center justify-between gap-2">
                    <span>PostgreSQL</span>
                    <Badge
                      variant={statusBadgeVariant(
                        readinessQuery.data.data.dependencies.database.status,
                      )}
                    >
                      {readinessQuery.data.data.dependencies.database.status}
                    </Badge>
                  </li>
                  <li className="flex items-center justify-between gap-2">
                    <span>Gemini API</span>
                    <Badge
                      variant={statusBadgeVariant(
                        readinessQuery.data.data.dependencies.gemini.status,
                      )}
                    >
                      {readinessQuery.data.data.dependencies.gemini.status}
                    </Badge>
                  </li>
                </ul>
              ) : (
                <p className="text-rose-700">{readinessQuery.error.message}</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex items-center justify-between">
              <span className="text-sm font-semibold text-stone-900">
                Capabilities (/api/v1/status)
              </span>
              {statusQuery.isSuccess ? (
                <Badge variant="brand">{statusQuery.data.phase}</Badge>
              ) : (
                <Badge variant="neutral">{statusQuery.isPending ? 'Checking' : 'Offline'}</Badge>
              )}
            </CardHeader>
            <CardContent className="text-sm text-stone-600">
              {statusQuery.isPending ? (
                <p>Loading server capabilities…</p>
              ) : statusQuery.isSuccess ? (
                <ul className="space-y-1.5">
                  {Object.entries(statusQuery.data.capabilities).map(([name, enabled]) => (
                    <li key={name} className="flex items-center justify-between">
                      <span className="truncate">{name}</span>
                      {enabled ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-label="Enabled" />
                      ) : (
                        <XCircle
                          className="h-4 w-4 text-stone-400"
                          aria-label="Not yet implemented"
                        />
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-rose-700">{statusQuery.error.message}</p>
              )}
            </CardContent>
          </Card>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-stone-900">Supported Cities</h2>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {SUPPORTED_CITIES.map((city) => (
              <Badge key={city} variant="neutral">
                {city}
              </Badge>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-brand-600" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-stone-900">Planned MCP Tools (/mcp)</h2>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {MCP_TOOL_NAMES.map((tool) => (
              <code
                key={tool}
                className="rounded bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-800"
              >
                {tool}
              </code>
            ))}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
