import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.js';

export interface ProtectedRouteProps {
  children: ReactNode;
  /** When true (e.g. /onboarding), authenticated users with incomplete profiles stay on the route. */
  allowIncompleteProfile?: boolean;
}

export function ProtectedRoute({ children, allowIncompleteProfile = false }: ProtectedRouteProps) {
  const { status, profile, profileLoading, profileError } = useAuth();
  const location = useLocation();

  if (status === 'loading' || (status === 'authenticated' && profileLoading && !profile)) {
    return (
      <div
        className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-sm text-stone-600"
        role="status"
      >
        <Loader2 className="h-6 w-6 animate-spin text-brand-600" aria-hidden="true" />
        <span>Restoring your session…</span>
      </div>
    );
  }

  if (status === 'unauthenticated' || status === 'unconfigured') {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  // Only redirect to onboarding once the profile loaded cleanly (avoid redirect loops on backend errors).
  if (!allowIncompleteProfile && !profileError && profile && !profile.is_complete) {
    return <Navigate to="/onboarding" replace />;
  }

  return <>{children}</>;
}
