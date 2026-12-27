import type { DishDto, RestaurantDto } from '@twiggy/shared';
import { Flame, Minus, Plus, Star } from 'lucide-react';
import { dishImage, formatDiet } from '../../lib/catalogVisuals.js';
import { Button } from '../ui/Button.js';
import { FoodImage } from '../ui/FoodImage.js';

interface MenuDishCardProps {
  dish: DishDto;
  restaurant: RestaurantDto;
  quantity: number;
  pending: boolean;
  disabled: boolean;
  onAdd: () => void;
  onDecrease: () => void;
}

export function MenuDishCard({
  dish,
  restaurant,
  quantity,
  pending,
  disabled,
  onAdd,
  onDecrease,
}: MenuDishCardProps) {
  const foodTypeClass =
    dish.veg_type === 'veg'
      ? 'border-emerald-600'
      : dish.veg_type === 'egg'
        ? 'border-amber-500'
        : 'border-rose-600';
  return (
    <article className="flex gap-3 rounded-2xl border border-stone-200 bg-white p-3 surface-shadow sm:gap-4 sm:p-4">
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <span
            className={`mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${foodTypeClass}`}
            aria-label={formatDiet(dish.veg_type)}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${dish.veg_type === 'veg' ? 'bg-emerald-600' : dish.veg_type === 'egg' ? 'bg-amber-500' : 'bg-rose-600'}`}
            />
          </span>
          <div>
            <h2 className="font-semibold text-stone-900">{dish.name}</h2>
            <p className="mt-1 text-sm font-semibold tabular-nums text-stone-900">
              ₹{dish.price_inr}
            </p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-stone-600">
          <span className="inline-flex items-center gap-1">
            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" aria-hidden="true" />
            {dish.rating.toFixed(1)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Flame className="h-3.5 w-3.5 text-brand-600" aria-hidden="true" />
            Spice {dish.spice_level}/5
          </span>
          <span>{dish.prep_minutes} min prep</span>
        </div>
        <p className="mt-2 text-xs text-stone-500">
          {dish.allergens.length
            ? `Allergens: ${dish.allergens.join(', ')}`
            : 'No listed allergens'}
          {dish.jain_friendly ? ' · Jain-friendly' : ''}
        </p>
      </div>
      <div className="flex w-28 shrink-0 flex-col items-end justify-between sm:w-32">
        <FoodImage
          src={dishImage(dish, restaurant.cuisine)}
          alt={`Illustrative image of ${dish.name}`}
          className="aspect-[6/5] h-20 w-24 rounded-xl bg-stone-100 object-cover sm:w-28"
        />
        {quantity > 0 ? (
          <div className="mt-3 flex h-9 items-center overflow-hidden rounded-lg border border-brand-300 bg-brand-50 text-brand-800">
            <button
              type="button"
              aria-label={`Decrease ${dish.name}`}
              className="grid h-full w-8 place-items-center hover:bg-brand-100"
              disabled={pending}
              onClick={onDecrease}
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="w-8 text-center text-sm font-semibold tabular-nums">{quantity}</span>
            <button
              type="button"
              aria-label={`Increase ${dish.name}`}
              className="grid h-full w-8 place-items-center hover:bg-brand-100"
              disabled={pending || disabled}
              onClick={onAdd}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <Button
            size="sm"
            className="mt-3 min-w-20"
            disabled={disabled || pending}
            onClick={onAdd}
          >
            {pending ? 'Adding' : 'Add'}
          </Button>
        )}
      </div>
    </article>
  );
}
