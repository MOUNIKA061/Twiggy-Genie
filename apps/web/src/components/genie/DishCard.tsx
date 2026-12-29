import type { GenieRecommendationItem } from '@twiggy/shared';
import { Clock, Plus, Star } from 'lucide-react';
import { dishImage } from '../../lib/catalogVisuals.js';
import { Badge } from '../ui/Badge.js';
import { Button } from '../ui/Button.js';
import { FoodImage } from '../ui/FoodImage.js';

interface DishCardProps {
  item: GenieRecommendationItem;
  onSelect: (item: GenieRecommendationItem) => void;
  disabled?: boolean | undefined;
}

export function DishCard({ item, onSelect, disabled }: DishCardProps) {
  const dietVariant =
    item.veg_type === 'veg' ? 'success' : item.veg_type === 'egg' ? 'warning' : 'danger';

  return (
    <div
      className={`flex flex-col justify-between gap-2 rounded-lg border p-3 shadow-xs ${
        item.is_best_pick ? 'border-2 border-brand-500 bg-brand-50' : 'border-stone-200 bg-white'
      }`}
    >
      <div className="space-y-1">
        <div className="flex items-start gap-3">
          <FoodImage
            src={dishImage({ name: item.dish_name, veg_type: item.veg_type }, item.cuisine)}
            alt={`Illustrative image of ${item.dish_name}`}
            className="h-14 w-14 shrink-0 rounded-lg bg-stone-100 object-cover"
          />
          <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-stone-900">
                {item.is_best_pick ? (
                  <span className="mr-1.5 inline-flex items-center rounded-full bg-brand-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                    {item.alternative_label ?? 'Best match'}
                  </span>
                ) : (
                  <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand-50 text-[11px] font-bold text-brand-700">
                    {item.rank}
                  </span>
                )}
                {item.dish_name}
              </p>
              <p className="truncate text-xs text-stone-500">{item.restaurant_name}</p>
            </div>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-stone-900">
              ₹{item.price_inr}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <Badge variant={dietVariant}>{item.veg_type}</Badge>
          {item.jain_friendly ? <Badge variant="success">Jain</Badge> : null}
          {item.is_highest_rated ? <Badge variant="brand">Highest-rated</Badge> : null}
          {item.is_fastest ? <Badge variant="success">Fastest</Badge> : null}
          {item.is_cheapest ? <Badge variant="neutral">Lowest price</Badge> : null}
          {item.meal_match ? <Badge variant="warning">Meal match</Badge> : null}
          {item.is_alternative ? (
            <Badge variant="brand">{item.alternative_label ?? 'Alternative'}</Badge>
          ) : null}
          <span className="inline-flex items-center gap-0.5 text-stone-600">
            <Star className="h-3 w-3 text-amber-500" aria-hidden="true" />
            {item.rating.toFixed(1)}
          </span>
          {item.estimated_eta_minutes !== null ? (
            <span className="inline-flex items-center gap-0.5 text-stone-600">
              <Clock className="h-3 w-3 text-stone-400" aria-hidden="true" />~
              {item.estimated_eta_minutes}m
            </span>
          ) : null}
          <span className="text-stone-500">Spice {item.spice_level}/5</span>
        </div>

        {item.allergens.length > 0 ? (
          <p className="text-[11px] text-amber-800">Contains: {item.allergens.join(', ')}</p>
        ) : (
          <p className="text-[11px] text-emerald-700">No listed allergens</p>
        )}
      </div>

      <Button
        variant="secondary"
        size="sm"
        className="w-full"
        disabled={disabled}
        onClick={() => onSelect(item)}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        Add to cart
      </Button>
    </div>
  );
}
