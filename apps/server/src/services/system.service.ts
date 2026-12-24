import {
  API_PATHS,
  MCP_ENDPOINT_PATH,
  MCP_TOOL_NAMES,
  type DependencyCheck,
  type HealthResponse,
  type ReadyResponse,
  type StatusResponse,
} from '@twiggy/shared';
import { isGeminiConfigured, isSupabaseConfigured, type EnvConfig } from '../config/env.js';

export const SERVICE_NAME = 'twiggy-server';
export const SERVICE_VERSION = '0.1.0';
export const CURRENT_PHASE = 'phase-1-foundation';

async function checkSupabaseReachability(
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
        message: 'Supabase endpoint responded successfully',
      };
    }

    return {
      status: 'unavailable',
      configured: true,
      message: `Supabase health check returned HTTP ${response.status}`,
    };
  } catch {
    return {
      status: 'unavailable',
      configured: true,
      message: 'Supabase endpoint could not be reached',
    };
  } finally {
    clearTimeout(timeout);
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
  if (!supabaseConfigured || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    supabase = {
      status: 'not_configured',
      configured: false,
      message: 'Supabase URL or publishable key is not configured',
    };
  } else {
    supabase = await checkSupabaseReachability(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY);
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
  const ready = supabase.status === 'ready' && gemini.status === 'ready';

  return {
    ready,
    mode: fullyConfigured ? 'configured' : 'shell',
    dependencies: {
      supabase,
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
      // Phase 1 ships only the application shell; no fake database/auth/AI capabilities.
      databaseConnected: false,
      authenticationEnabled: false,
      commerceApiEnabled: false,
      mcpServerEnabled: false,
      genieAgentEnabled: false,
    },
    contracts: {
      mcpEndpoint: MCP_ENDPOINT_PATH,
      mcpTools: [...MCP_TOOL_NAMES],
      evalTokenEndpoint: API_PATHS.evalToken,
    },
    timestamp: new Date().toISOString(),
  };
}
