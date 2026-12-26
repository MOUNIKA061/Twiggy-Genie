import { useQuery } from '@tanstack/react-query';
import { LogOut, Menu, UtensilsCrossed, X } from 'lucide-react';
import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { useAuth } from '../context/AuthContext.js';
import { fetchHealth } from '../lib/api.js';

const NAV_ITEMS = [
  { to: '/', label: 'Home', end: true },
  { to: '/restaurants', label: 'Restaurants' },
  { to: '/genie', label: 'Genie' },
  { to: '/orders', label: 'Orders' },
  { to: '/profile', label: 'Profile' },
  { to: '/developers', label: 'Developers' },
] as const;

export function AppLayout() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { status: authStatus, user, signOut } = useAuth();

  const healthQuery = useQuery({
    queryKey: ['system', 'health'],
    queryFn: () => fetchHealth(),
    retry: 1,
    refetchInterval: 30_000,
  });

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      isActive
        ? 'bg-brand-50 text-brand-700'
        : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900'
    }`;

  return (
    <div className="flex min-h-screen flex-col bg-stone-50 text-stone-900">
      <header className="sticky top-0 z-20 border-b border-stone-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5 font-semibold text-stone-900">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white">
              <UtensilsCrossed className="h-5 w-5" aria-hidden="true" />
            </span>
            <span className="tracking-tight">Twiggy Genie</span>
          </Link>

          <nav className="hidden items-center gap-1 md:flex" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={'end' in item ? item.end : false}
                className={navLinkClass}
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="hidden items-center gap-3 md:flex">
            {healthQuery.isPending ? (
              <Badge variant="neutral">API checking…</Badge>
            ) : healthQuery.isSuccess ? (
              <Badge variant="success">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden="true" />
                API online
              </Badge>
            ) : (
              <Badge variant="danger">
                <span className="h-1.5 w-1.5 rounded-full bg-rose-600" aria-hidden="true" />
                API offline
              </Badge>
            )}
            {authStatus === 'authenticated' ? (
              <div className="flex items-center gap-2">
                <span className="inline-block max-w-40 truncate text-xs text-stone-600">
                  {user?.email ?? 'Signed in'}
                </span>
                <Button variant="secondary" size="sm" onClick={() => void signOut()}>
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  Sign out
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Link
                  to="/login"
                  className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 hover:bg-stone-100"
                >
                  Sign in
                </Link>
                <Link
                  to="/signup"
                  className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700"
                >
                  Sign up
                </Link>
              </div>
            )}
          </div>

          <button
            type="button"
            className="inline-flex items-center justify-center rounded-lg p-2 text-stone-700 hover:bg-stone-100 md:hidden"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((open) => !open)}
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>

        {mobileMenuOpen ? (
          <nav
            className="border-t border-stone-200 bg-white px-4 py-3 md:hidden"
            aria-label="Mobile navigation"
          >
            <div className="flex flex-col gap-1">
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={'end' in item ? item.end : false}
                  className={navLinkClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  {item.label}
                </NavLink>
              ))}
              {authStatus === 'authenticated' ? (
                <button
                  type="button"
                  className="rounded-lg px-3 py-1.5 text-left text-sm font-medium text-rose-700 hover:bg-rose-50"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    void signOut();
                  }}
                >
                  Sign out
                </button>
              ) : (
                <>
                  <NavLink
                    to="/login"
                    className={navLinkClass}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Sign in
                  </NavLink>
                  <NavLink
                    to="/signup"
                    className={navLinkClass}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Sign up
                  </NavLink>
                </>
              )}
            </div>
          </nav>
        ) : null}
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
        <Outlet />
      </main>

      <footer className="border-t border-stone-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-5 text-xs text-stone-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span>Twiggy Genie · Phase 3 Auth &amp; MCP Token Infrastructure</span>
          <span>Commerce, MCP server transport, and Genie AI agent are planned for Phase 4+.</span>
        </div>
      </footer>
    </div>
  );
}
