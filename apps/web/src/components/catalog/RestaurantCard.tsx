import type { RestaurantDto } from '@twiggy/shared';
import { Clock3, MapPin, Star } from 'lucide-react';
import { Link } from 'react-router-dom';
import { restaurantCoverImage } from '../../lib/catalogVisuals.js';
import { Badge } from '../ui/Badge.js';
import { FoodImage } from '../ui/FoodImage.js';

export function RestaurantCard({ restaurant }: { restaurant: RestaurantDto }) {
  return (
    <Link
      to={`/restaurants/${restaurant.id}`}
      className="group block overflow-hidden rounded-2xl border border-stone-200 bg-white surface-shadow transition duration-200 hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-lg focus:outline-none"
    >
      <div className="relative aspect-[16/9] overflow-hidden bg-stone-100">
        <FoodImage
          src={restaurantCoverImage(restaurant)}
          alt={`Illustrative ${restaurant.cuisine} food for ${restaurant.name}`}
          className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
        />
        <div className="absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-stone-950/45 to-transparent" />
        <Badge
          variant={restaurant.currently_open ? 'success' : 'danger'}
          className="absolute left-3 top-3 bg-white/95 shadow-sm backdrop-blur"
        >
          {restaurant.currently_open ? 'Open now' : 'Closed'}
        </Badge>
        <span className="absolute bottom-3 left-3 text-[11px] font-medium text-white/90">
          Representative cuisine image
        </span>
      </div>
      <div className="space-y-2.5 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-stone-900">{restaurant.name}</h2>
            <p className="mt-0.5 truncate text-sm text-stone-500">
              {restaurant.cuisine} · {'₹'.repeat(restaurant.price_band)}
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800">
            <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            {restaurant.rating.toFixed(1)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-600">
          <span className="inline-flex items-center gap-1">
            <Clock3 className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
            {restaurant.estimated_eta_minutes
              ? `~${restaurant.estimated_eta_minutes} min`
              : 'ETA unavailable'}
          </span>
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
            {restaurant.city}
          </span>
        </div>
        {!restaurant.currently_open ? (
          <p className="border-t border-stone-100 pt-2 text-xs text-rose-700">
            {restaurant.availability_reason}
          </p>
        ) : null}
      </div>
    </Link>
  );
}
