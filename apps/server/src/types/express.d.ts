import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthenticatedUser } from './auth.js';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedUser;
      supabase?: SupabaseClient;
    }
  }
}

export {};
