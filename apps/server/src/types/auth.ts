export type AuthMethod = 'supabase_jwt' | 'mcp_token';

/**
 * Common trusted caller identity established by either Supabase JWT verification
 * (web/API sessions) or SHA-256 MCP bearer token verification (Phase 5 MCP server).
 * Never populated from request bodies, query params, or user-editable metadata.
 */
export interface AuthenticatedUser {
  userId: string;
  email?: string;
  authMethod: AuthMethod;
  mcpTokenId?: string;
}
