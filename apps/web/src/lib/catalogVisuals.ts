import type { Cuisine, DishDto } from '@twiggy/shared';

// Representative cuisine imagery from Unsplash. These are not restaurant photographs.
const CUISINE_IMAGES: Record<Cuisine, string> = {
  Biryani:
    'https://images.unsplash.com/photo-1563379926898-05f4575a45d8?auto=format&fit=crop&w=900&q=80',
  Chinese:
    'https://images.unsplash.com/photo-1512058564366-18510be2db19?auto=format&fit=crop&w=900&q=80',
  Desserts:
    'https://images.unsplash.com/photo-1551024506-0bccd828d307?auto=format&fit=crop&w=900&q=80',
  Healthy:
    'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=900&q=80',
  'North Indian':
    'https://images.unsplash.com/photo-1585937421612-70a008356fbe?auto=format&fit=crop&w=900&q=80',
  Seafood:
    'https://images.unsplash.com/photo-1565557623262-b51c2513a641?auto=format&fit=crop&w=900&q=80',
  'South Indian':
    'https://images.unsplash.com/photo-1630409351217-bc4fa6422075?auto=format&fit=crop&w=900&q=80',
  'Street Food':
    'https://images.unsplash.com/photo-1601050690597-df0568f70950?auto=format&fit=crop&w=900&q=80',
};

export function cuisineImage(cuisine: Cuisine): string {
  return CUISINE_IMAGES[cuisine];
}

export function dishImage(dish: Pick<DishDto, 'name' | 'veg_type'>, cuisine: Cuisine): string {
  const name = dish.name.toLowerCase();
  if (name.includes('biryani')) return CUISINE_IMAGES.Biryani;
  if (name.includes('pizza') || name.includes('pasta')) {
    return 'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?auto=format&fit=crop&w=900&q=80';
  }
  if (name.includes('cake') || name.includes('ice') || name.includes('sweet'))
    return CUISINE_IMAGES.Desserts;
  return CUISINE_IMAGES[cuisine];
}

export function formatDiet(value: string): string {
  if (value === 'nonveg') return 'Non-veg';
  if (value === 'egg') return 'Egg';
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}
