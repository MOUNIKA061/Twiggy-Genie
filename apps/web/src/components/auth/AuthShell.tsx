import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { UtensilsCrossed } from 'lucide-react';

export function AuthShell({
  children,
  title,
  description,
}: {
  children: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="mx-auto grid min-h-[calc(100vh-12rem)] max-w-5xl overflow-hidden rounded-3xl border border-stone-200 bg-white surface-shadow lg:grid-cols-[1.05fr_0.95fr]">
      <aside className="relative hidden min-h-full overflow-hidden text-white lg:block">
        <img
          src="https://images.unsplash.com/photo-1515003197210-e0cd71810b5f?auto=format&fit=crop&w=1200&q=85"
          alt="A generous table of Indian dishes"
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-stone-950 via-stone-950/45 to-brand-800/25" />
        <div className="relative flex h-full flex-col justify-between p-9">
          <Link to="/" className="flex items-center gap-2.5 text-lg font-semibold">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-white text-brand-700">
              <UtensilsCrossed className="h-5 w-5" />
            </span>
            Twiggy Genie
          </Link>
          <div>
            <p className="text-sm font-semibold text-brand-200">FOOD, MADE PERSONAL</p>
            <h2 className="mt-2 text-3xl font-semibold leading-tight">
              Good choices begin with a helpful conversation.
            </h2>
            <p className="mt-3 max-w-sm text-sm leading-relaxed text-stone-200">
              Find available dishes, keep your dietary preferences in mind, and stay in control at
              checkout.
            </p>
          </div>
          <p className="text-xs text-stone-300">Representative food imagery</p>
        </div>
      </aside>
      <section className="flex items-center px-5 py-10 sm:px-10 lg:px-12">
        <div className="mx-auto w-full max-w-sm">
          <Link
            to="/"
            className="mb-10 flex items-center gap-2 font-semibold text-stone-900 lg:hidden"
          >
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-brand-600 text-white">
              <UtensilsCrossed className="h-5 w-5" />
            </span>
            Twiggy Genie
          </Link>
          <h1 className="text-3xl font-semibold tracking-tight text-stone-900">{title}</h1>
          <p className="mt-2 text-sm leading-relaxed text-stone-600">{description}</p>
          <div className="mt-7">{children}</div>
        </div>
      </section>
    </div>
  );
}
