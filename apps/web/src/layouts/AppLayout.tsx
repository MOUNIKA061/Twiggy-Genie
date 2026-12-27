import {
  ChevronDown,
  CircleUserRound,
  Code2,
  LogOut,
  Menu,
  ShoppingBag,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { CartPanel } from '../components/cart/CartPanel.js';
import { Badge } from '../components/ui/Badge.js';
import { useAuth } from '../context/AuthContext.js';
import { useCart } from '../hooks/useCart.js';

const NAV_ITEMS = [
  { to: '/', label: 'Home', end: true },
  { to: '/restaurants', label: 'Restaurants' },
  { to: '/genie/live', label: 'Genie' },
  { to: '/orders', label: 'Orders' },
] as const;

export function AppLayout() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const { status, user, profile, signOut } = useAuth();
  const cartState = useCart();
  const cartItemCount = cartState.cart?.item_count ?? 0;
  const firstName =
    profile?.display_name?.trim().split(/\s+/)[0] ?? user?.email?.split('@')[0] ?? 'Account';

  useEffect(() => {
    if (!cartDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCartDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cartDrawerOpen]);

  const navClass = ({ isActive }: { isActive: boolean }) =>
    `rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
      isActive
        ? 'bg-brand-50 text-brand-800'
        : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900'
    }`;

  const cartButton = (
    <button
      type="button"
      onClick={() => setCartDrawerOpen(true)}
      aria-label={`Open cart (${cartItemCount} item${cartItemCount === 1 ? '' : 's'})`}
      className="relative inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-stone-200 bg-white px-3 text-sm font-semibold text-stone-800 transition hover:border-brand-200 hover:bg-brand-50 focus:outline-none"
    >
      <ShoppingBag className="h-4 w-4 text-brand-700" aria-hidden="true" />
      <span className="hidden sm:inline">Cart</span>
      {cartItemCount > 0 ? (
        <Badge variant="brand" className="min-w-5 justify-center px-1.5">
          {cartItemCount}
        </Badge>
      ) : null}
    </button>
  );

  return (
    <div className="flex min-h-screen flex-col bg-surface text-stone-900">
      <header className="sticky top-0 z-30 border-b border-stone-200/90 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <Link
            to="/"
            className="flex shrink-0 items-center gap-2.5 font-semibold tracking-tight text-stone-900"
            onClick={() => setMobileMenuOpen(false)}
          >
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-brand-600 text-white shadow-sm">
              <UtensilsCrossed className="h-5 w-5" aria-hidden="true" />
            </span>
            <span>
              Twiggy <span className="text-brand-700">Genie</span>
            </span>
          </Link>

          <nav className="hidden items-center gap-1 md:flex" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={'end' in item ? item.end : false}
                className={navClass}
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="hidden items-center gap-2 md:flex">
            {cartButton}
            {status === 'authenticated' ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setAccountOpen((open) => !open)}
                  aria-expanded={accountOpen}
                  aria-label="Open account menu"
                  className="inline-flex h-10 items-center gap-2 rounded-xl px-2 text-sm font-medium text-stone-700 hover:bg-stone-100"
                >
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-stone-900 text-xs font-semibold text-white">
                    {firstName.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="max-w-24 truncate">{firstName}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
                </button>
                {accountOpen ? (
                  <div className="absolute right-0 top-12 z-50 w-52 rounded-xl border border-stone-200 bg-white p-1.5 shadow-xl">
                    <Link
                      to="/profile"
                      onClick={() => setAccountOpen(false)}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-stone-700 hover:bg-stone-100"
                    >
                      <CircleUserRound className="h-4 w-4" />
                      Profile & preferences
                    </Link>
                    <Link
                      to="/developers"
                      onClick={() => setAccountOpen(false)}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-stone-700 hover:bg-stone-100"
                    >
                      <Code2 className="h-4 w-4" />
                      Developer console
                    </Link>
                    <button
                      type="button"
                      onClick={() => void signOut()}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-rose-700 hover:bg-rose-50"
                    >
                      <LogOut className="h-4 w-4" />
                      Sign out
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                <Link
                  to="/login"
                  className="rounded-xl px-3 py-2 text-sm font-semibold text-stone-700 hover:bg-stone-100"
                >
                  Sign in
                </Link>
                <Link
                  to="/signup"
                  className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
                >
                  Create account
                </Link>
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5 md:hidden">
            {cartButton}
            <button
              type="button"
              className="grid h-10 w-10 place-items-center rounded-xl text-stone-700 hover:bg-stone-100"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>
        {mobileMenuOpen ? (
          <nav
            className="border-t border-stone-200 bg-white px-4 py-3 md:hidden"
            aria-label="Mobile navigation"
          >
            <div className="mx-auto flex max-w-7xl flex-col gap-1">
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={'end' in item ? item.end : false}
                  className={navClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  {item.label}
                </NavLink>
              ))}
              {status === 'authenticated' ? (
                <>
                  <NavLink
                    to="/profile"
                    className={navClass}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Profile & preferences
                  </NavLink>
                  <NavLink
                    to="/developers"
                    className={navClass}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Developer console
                  </NavLink>
                  <button
                    type="button"
                    className="rounded-lg px-3 py-2 text-left text-sm font-medium text-rose-700 hover:bg-rose-50"
                    onClick={() => void signOut()}
                  >
                    Sign out
                  </button>
                </>
              ) : (
                <>
                  <NavLink
                    to="/login"
                    className={navClass}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Sign in
                  </NavLink>
                  <NavLink
                    to="/signup"
                    className={navClass}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Create account
                  </NavLink>
                </>
              )}
            </div>
          </nav>
        ) : null}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-9 lg:px-8">
        <Outlet />
      </main>

      {cartDrawerOpen ? (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Shopping cart"
        >
          <button
            type="button"
            className="fixed inset-0 bg-stone-950/35"
            aria-label="Close cart"
            onClick={() => setCartDrawerOpen(false)}
          />
          <aside className="relative flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4">
              <div>
                <h2 className="font-semibold text-stone-900">Your cart</h2>
                <p className="text-xs text-stone-500">Review items from every restaurant</p>
              </div>
              <button
                type="button"
                className="grid h-9 w-9 place-items-center rounded-lg text-stone-500 hover:bg-stone-100"
                aria-label="Close cart"
                onClick={() => setCartDrawerOpen(false)}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">
              <CartPanel
                cartState={cartState}
                embedded
                onOrderPlaced={() => setCartDrawerOpen(false)}
              />
            </div>
          </aside>
        </div>
      ) : null}

      <footer className="border-t border-stone-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-5 text-xs text-stone-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <span>© Twiggy Genie · Food discovery with an intelligent helping hand</span>
          <Link to="/developers" className="font-medium text-stone-600 hover:text-brand-700">
            Developer console
          </Link>
        </div>
      </footer>
    </div>
  );
}
