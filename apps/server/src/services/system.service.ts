import {
  API_PATHS,
  MCP_ENDPOINT_PATH,
  MCP_TOOL_NAMES,
  type DependencyCheck,
  type HealthResponse,
  type ReadyResponse,
  type StatusResponse,
} from '@twiggy/shared';
import {
  isAnyAiProviderConfigured,
  isGeminiConfigured,
  isSupabaseConfigured,
  type EnvConfig,
} from '../config/env.js';
import { createAnonSupabaseClient } from '../db/supabase.js';

export const SERVICE_NAME = 'twiggy-server';
export const SERVICE_VERSION = '0.1.0';
export const CURRENT_PHASE = 'phase-6-genie-agent';

async function checkSupabaseAuthHealth(
  supabaseUrl: string,
  publishableKey: string,
): Promise<DependencyCheck> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);

  try {
    const response = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/health`, {
      method: 'GET',
      headers: {
        apikey: publishableKey,
      },
      signal: controller.signal,
    });

    if (response.ok) {
      return {
        status: 'ready',
        configured: true,
        message: 'Supabase Auth health endpoint responded successfully',
      };
    }

    return {
      status: 'unavailable',
      configured: true,
      message: `Supabase Auth health check returned HTTP ${response.status}`,
    };
  } catch {
    return {
      status: 'unavailable',
      configured: true,
      message: 'Supabase Auth endpoint could not be reached',
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Performs a real lightweight read against public.restaurants using the anon
 * key (never bypassing RLS) so readiness accurately reflects schema & DB access.
 */
async function checkDatabaseConnectivity(env: EnvConfig): Promise<DependencyCheck> {
  try {
    const client = createAnonSupabaseClient(env);
    const { error } = await client.from('restaurants').select('id', { head: true, count: 'exact' });

    if (error) {
      return {
        status: 'unavailable',
        configured: true,
        message: `Database query failed (${error.code || 'DB_ERROR'}): ensure migrations are applied`,
      };
    }

    return {
      status: 'ready',
      configured: true,
      message: 'PostgreSQL reachable and public.restaurants readable',
    };
  } catch {
    return {
      status: 'unavailable',
      configured: true,
      message: 'Database connectivity check threw an error',
    };
  }
}

export function getHealthStatus(): HealthResponse {
  return {
    status: 'ok',
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    uptimeSeconds: Math.round(process.uptime() * 100) / 100,
    timestamp: new Date().toISOString(),
  };
}

export async function getReadinessStatus(env: EnvConfig): Promise<ReadyResponse> {
  const supabaseConfigured = isSupabaseConfigured(env);
  const geminiConfigured = isGeminiConfigured(env);

  let supabase: DependencyCheck;
  let database: DependencyCheck;

  if (!supabaseConfigured || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    supabase = {
      status: 'not_configured',
      configured: false,
      message: 'Supabase URL or publishable key is not configured',
    };
    database = {
      status: 'not_configured',
      configured: false,
      message: 'Database check skipped because Supabase is not configured',
    };
  } else {
    [supabase, database] = await Promise.all([
      checkSupabaseAuthHealth(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY),
      checkDatabaseConnectivity(env),
    ]);
  }

  const gemini: DependencyCheck = geminiConfigured
    ? {
        status: 'ready',
        configured: true,
        message: 'Gemini credentials and model are configured (live call deferred to agent phase)',
      }
    : {
        status: 'not_configured',
        configured: false,
        message: 'Gemini API key or model is not configured',
      };

  const fullyConfigured = supabaseConfigured && geminiConfigured;
  const ready =
    supabase.status === 'ready' && database.status === 'ready' && gemini.status === 'ready';

  return {
    ready,
    mode: fullyConfigured ? 'configured' : 'shell',
    dependencies: {
      supabase,
      database,
      gemini,
    },
    timestamp: new Date().toISOString(),
  };
}

export function getServiceStatus(env: EnvConfig): StatusResponse {
  return {
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    phase: CURRENT_PHASE,
    environment: env.NODE_ENV,
    capabilities: {
      // Reflects actually implemented runtime capabilities (Genie agent remains Phase 6).
      databaseConnected: isSupabaseConfigured(env),
      authenticationEnabled: isSupabaseConfigured(env),
      commerceApiEnabled: isSupabaseConfigured(env),
      mcpServerEnabled: isSupabaseConfigured(env) && Boolean(env.SUPABASE_SECRET_KEY),
      genieAgentEnabled:
        isSupabaseConfigured(env) &&
        Boolean(env.SUPABASE_SECRET_KEY) &&
        isAnyAiProviderConfigured(env),
    },
    contracts: {
      mcpEndpoint: MCP_ENDPOINT_PATH,
      mcpTools: [...MCP_TOOL_NAMES],
      evalTokenEndpoint: API_PATHS.evalToken,
    },
    timestamp: new Date().toISOString(),
  };
}
