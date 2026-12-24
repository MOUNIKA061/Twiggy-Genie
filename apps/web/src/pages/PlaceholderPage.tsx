import { Construction } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/Badge.js';
import { Card, CardContent } from '../components/ui/Card.js';

export interface PlaceholderPageProps {
  title: string;
  route: string;
  phase: string;
  description: string;
}

export function PlaceholderPage({ title, route, phase, description }: PlaceholderPageProps) {
  return (
    <Card className="mx-auto max-w-2xl">
      <CardContent className="space-y-4 py-8">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
            <Construction className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <Badge variant="warning">{phase}</Badge>
            <h1 className="mt-1 text-xl font-semibold text-stone-900">{title}</h1>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-stone-600">{description}</p>

        <div className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-600">
          Route: <code className="font-medium text-stone-900">{route}</code> · Status: Not yet
          implemented (no mock data or fake actions are shown).
        </div>

        <Link
          to="/"
          className="inline-flex items-center text-sm font-medium text-brand-700 hover:underline"
        >
          ← Back to status dashboard
        </Link>
      </CardContent>
    </Card>
  );
}
