import type { Session, User } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import type { ProfileResponse } from '@twiggy/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { fetchOwnProfile } from '../lib/api.js';
import { formatAuthError } from '../lib/authErrors.js';
import { getAuthCallbackUrl, isSupabaseUserEmailVerified } from '../lib/authRedirect.js';
import { queryKeys } from '../lib/queryKeys.js';
import { getSupabaseBrowserClient } from '../lib/supabase.js';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'unconfigured';

export interface AuthActionResult {
  error: string | null;
  requiresEmailConfirmation?: boolean;
  emailUnconfirmed?: boolean;
}

export interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  session: Session | null;
  accessToken: string | null;
  profile: ProfileResponse | null;
  profileLoading: boolean;
  profileError: string | null;
  refreshProfile: () => Promise<ProfileResponse | null>;
  signIn: (email: string, password: string) => Promise<AuthActionResult>;
  signUp: (email: string, password: string) => Promise<AuthActionResult>;
  resendConfirmationEmail: (email: string) => Promise<AuthActionResult>;
  signOut: () => Promise<void>;
  requestPasswordReset: (email: string) => Promise<AuthActionResult>;
  updatePassword: (newPassword: string) => Promise<AuthActionResult>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const supabase = useMemo(() => getSupabaseBrowserClient(), []);
  const queryClient = useQueryClient();
  const lastUserIdRef = useRef<string | null>(null);

  const [status, setStatus] = useState<AuthStatus>(supabase ? 'loading' : 'unconfigured');
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<ProfileResponse | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const loadProfileForToken = useCallback(
    async (token: string | null): Promise<ProfileResponse | null> => {
      if (!token) {
        setProfile(null);
        setProfileError(null);
        setProfileLoading(false);
        return null;
      }

      setProfileLoading(true);
      setProfileError(null);
      try {
        const fetched = await fetchOwnProfile(token);
        setProfile(fetched);
        return fetched;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load your profile right now.';
        setProfileError(message);
        return null;
      } finally {
        setProfileLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!supabase) {
      return;
    }

    let active = true;

    void supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      const currentSession = data.session;
      if (currentSession && !isSupabaseUserEmailVerified(currentSession.user)) {
        // Reject previously issued or unverified sessions using authoritative Supabase state.
        await supabase.auth.signOut();
        if (!active) return;
        lastUserIdRef.current = null;
        queryClient.removeQueries({ queryKey: queryKeys.userRoot });
        setSession(null);
        setProfile(null);
        setStatus('unauthenticated');
        return;
      }
      lastUserIdRef.current = currentSession?.user.id ?? null;
      setSession(currentSession);
      if (currentSession) {
        await loadProfileForToken(currentSession.access_token);
        if (!active) return;
        setStatus('authenticated');
      } else {
        setProfile(null);
        setStatus('unauthenticated');
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      if (nextSession && !isSupabaseUserEmailVerified(nextSession.user)) {
        // Defer signOut out of onAuthStateChange to avoid Supabase Auth v2 internal lock deadlocks.
        window.setTimeout(() => {
          void supabase.auth.signOut();
        }, 0);
        lastUserIdRef.current = null;
        queryClient.removeQueries({ queryKey: queryKeys.userRoot });
        setSession(null);
        setProfile(null);
        setProfileError(null);
        setStatus('unauthenticated');
        return;
      }
      const nextUserId = nextSession?.user.id ?? null;
      if (lastUserIdRef.current && lastUserIdRef.current !== nextUserId) {
        // Clear all private user-scoped TanStack Query caches on logout or user switch.
        queryClient.removeQueries({ queryKey: queryKeys.userRoot });
      }
      lastUserIdRef.current = nextUserId;
      setSession(nextSession);
      if (nextSession) {
        setStatus('authenticated');
        void loadProfileForToken(nextSession.access_token);
      } else {
        setProfile(null);
        setProfileError(null);
        setStatus('unauthenticated');
      }
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [supabase, loadProfileForToken, queryClient]);

  const refreshProfile = useCallback(async (): Promise<ProfileResponse | null> => {
    return loadProfileForToken(session?.access_token ?? null);
  }, [loadProfileForToken, session?.access_token]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      if (!supabase) {
        return { error: 'Supabase authentication is not configured in apps/web/.env.' };
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        const lower = error.message.toLowerCase();
        const emailUnconfirmed =
          lower.includes('email not confirmed') || lower.includes('email_not_confirmed');
        return {
          error: emailUnconfirmed
            ? 'Please verify your email before signing in.'
            : formatAuthError(error.message, 'login'),
          emailUnconfirmed,
        };
      }

      if (data.session && !isSupabaseUserEmailVerified(data.session.user)) {
        await supabase.auth.signOut();
        lastUserIdRef.current = null;
        queryClient.removeQueries({ queryKey: queryKeys.userRoot });
        setSession(null);
        setProfile(null);
        setStatus('unauthenticated');
        return {
          error: 'Please verify your email before signing in.',
          emailUnconfirmed: true,
        };
      }
      return { error: null };
    },
    [supabase, queryClient],
  );

  const signUp = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      if (!supabase) {
        return { error: 'Supabase authentication is not configured in apps/web/.env.' };
      }

      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          emailRedirectTo: getAuthCallbackUrl('/auth/callback'),
        },
      });

      if (error) {
        return { error: formatAuthError(error.message, 'signup') };
      }

      const verified = isSupabaseUserEmailVerified(data.user ?? data.session?.user);
      if (data.session && !verified) {
        await supabase.auth.signOut();
        setSession(null);
        setProfile(null);
        setStatus('unauthenticated');
      }

      return {
        error: null,
        requiresEmailConfirmation: !verified,
      };
    },
    [supabase],
  );

  const resendConfirmationEmail = useCallback(
    async (email: string): Promise<AuthActionResult> => {
      if (!supabase) {
        return { error: 'Supabase authentication is not configured in apps/web/.env.' };
      }

      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: {
          emailRedirectTo: getAuthCallbackUrl('/auth/callback'),
        },
      });

      if (error) {
        return { error: formatAuthError(error.message, 'resend') };
      }

      return { error: null };
    },
    [supabase],
  );

  const signOut = useCallback(async (): Promise<void> => {
    if (!supabase) return;
    await supabase.auth.signOut();
    lastUserIdRef.current = null;
    queryClient.removeQueries({ queryKey: queryKeys.userRoot });
    setSession(null);
    setProfile(null);
    setProfileError(null);
    setStatus('unauthenticated');
  }, [supabase, queryClient]);

  const requestPasswordReset = useCallback(
    async (email: string): Promise<AuthActionResult> => {
      if (!supabase) {
        return { error: 'Supabase authentication is not configured in apps/web/.env.' };
      }

      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: getAuthCallbackUrl('/reset-password'),
      });

      if (error) {
        return { error: formatAuthError(error.message, 'reset') };
      }
      return { error: null };
    },
    [supabase],
  );

  const updatePassword = useCallback(
    async (newPassword: string): Promise<AuthActionResult> => {
      if (!supabase) {
        return { error: 'Supabase authentication is not configured in apps/web/.env.' };
      }

      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        return { error: formatAuthError(error.message, 'update_password') };
      }
      return { error: null };
    },
    [supabase],
  );

  const value: AuthContextValue = useMemo(
    () => ({
      status,
      user: session?.user ?? null,
      session,
      accessToken: session?.access_token ?? null,
      profile,
      profileLoading,
      profileError,
      refreshProfile,
      signIn,
      signUp,
      resendConfirmationEmail,
      signOut,
      requestPasswordReset,
      updatePassword,
    }),
    [
      status,
      session,
      profile,
      profileLoading,
      profileError,
      refreshProfile,
      signIn,
      signUp,
      resendConfirmationEmail,
      signOut,
      requestPasswordReset,
      updatePassword,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider');
  }
  return ctx;
}
