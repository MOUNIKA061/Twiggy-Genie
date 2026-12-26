import type { GenieRecommendationItem } from '@twiggy/shared';
import { DishCard } from './DishCard.js';

interface RecommendationListProps {
  items: GenieRecommendationItem[];
  onAddItem: (item: GenieRecommendationItem) => void;
  disabled?: boolean;
}

export function RecommendationList({ items, onAddItem, disabled }: RecommendationListProps) {
  if (items.length === 0) return null;

  return (
    <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
      {items.map((item) => (
        <DishCard
          key={`${item.dish_id}-${item.rank}`}
          item={item}
          onSelect={onAddItem}
          disabled={disabled}
        />
      ))}
    </div>
  );
}
