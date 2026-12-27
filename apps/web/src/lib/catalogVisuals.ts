import type { Cuisine, DishDto, RestaurantDto } from '@twiggy/shared';

/**
 * Neutral inline SVG placeholder (zero external requests, guaranteed offline fallback).
 */
export const PLACEHOLDER_FOOD_IMAGE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 300'%3E%3Crect width='400' height='300' fill='%23f5f5f4'/%3E%3Ccircle cx='200' cy='140' r='58' fill='none' stroke='%23d6d3d1' stroke-width='10'/%3E%3Ccircle cx='200' cy='140' r='36' fill='%23e7e5e4'/%3E%3Ctext x='200' y='236' text-anchor='middle' font-family='system-ui,sans-serif' font-size='18' fill='%2378716c'%3EFood illustration%3C/text%3E%3C/svg%3E";

// Licensed illustrative Unsplash photography by cuisine (multiple distinct covers per cuisine).
// These are illustrative food photographs, NOT verified photographs of real restaurant premises.
const CUISINE_COVERS: Record<Cuisine, readonly string[]> = {
  Biryani: [
    'https://images.unsplash.com/photo-1563379926898-05f4575a45d8?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1589302168068-964664d93dc0?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1631515243349-e0cb75fb8d3a?auto=format&fit=crop&w=900&q=80',
  ],
  Chinese: [
    'https://images.unsplash.com/photo-1512058564366-18510be2db19?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1585032226651-759b368d7246?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1603133872878-684f208fb84b?auto=format&fit=crop&w=900&q=80',
  ],
  Desserts: [
    'https://images.unsplash.com/photo-1551024506-0bccd828d307?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=900&q=80',
  ],
  Healthy: [
    'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=900&q=80',
  ],
  'North Indian': [
    'https://images.unsplash.com/photo-1585937421612-70a008356fbe?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1565557623262-b51c2513a641?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1546833999-b9f581a1996d?auto=format&fit=crop&w=900&q=80',
  ],
  Seafood: [
    'https://images.unsplash.com/photo-1559847844-5315695dadae?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1534422298391-e4f8c172dddb?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1565557623262-b51c2513a641?auto=format&fit=crop&w=900&q=80',
  ],
  'South Indian': [
    'https://images.unsplash.com/photo-1630409351217-bc4fa6422075?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1668236543090-82eba5ee5976?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1589301760014-d929f3979dbc?auto=format&fit=crop&w=900&q=80',
  ],
  'Street Food': [
    'https://images.unsplash.com/photo-1601050690597-df0568f70950?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1606491956689-2ea866880c84?auto=format&fit=crop&w=900&q=80',
    'https://images.unsplash.com/photo-1567188040759-fb8a883dc6d8?auto=format&fit=crop&w=900&q=80',
  ],
};

// Canonical dish-family imagery keyed by semantic food family (covers all 46 dataset base dishes).
interface DishAsset {
  url: string;
  isNonVeg?: boolean;
}

const DISH_FAMILY_ASSETS: Record<string, DishAsset> = {
  // Rice & Biryani
  veg_biryani: {
    url: 'https://images.unsplash.com/photo-1563379926898-05f4575a45d8?auto=format&fit=crop&w=700&q=80',
  },
  nonveg_biryani: {
    url: 'https://images.unsplash.com/photo-1589302168068-964664d93dc0?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },
  plain_rice: {
    url: 'https://images.unsplash.com/photo-1536304993881-ff6e9eefa2a6?auto=format&fit=crop&w=700&q=80',
  },
  fried_rice: {
    url: 'https://images.unsplash.com/photo-1603133872878-684f208fb84b?auto=format&fit=crop&w=700&q=80',
  },
  lemon_rice: {
    url: 'https://images.unsplash.com/photo-1512058564366-18510be2db19?auto=format&fit=crop&w=700&q=80',
  },
  khichdi: {
    url: 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?auto=format&fit=crop&w=700&q=80',
  },

  // South Indian
  dosa: {
    url: 'https://images.unsplash.com/photo-1668236543090-82eba5ee5976?auto=format&fit=crop&w=700&q=80',
  },
  idli: {
    url: 'https://images.unsplash.com/photo-1589301760014-d929f3979dbc?auto=format&fit=crop&w=700&q=80',
  },
  vada: {
    url: 'https://images.unsplash.com/photo-1630409351217-bc4fa6422075?auto=format&fit=crop&w=700&q=80',
  },
  upma: {
    url: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=700&q=80',
  },

  // North Indian & Breads
  paneer_curry: {
    url: 'https://images.unsplash.com/photo-1631452180519-c014fe946bc7?auto=format&fit=crop&w=700&q=80',
  },
  dal: {
    url: 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?auto=format&fit=crop&w=700&q=80',
  },
  chole_bhature: {
    url: 'https://images.unsplash.com/photo-1626132647523-66f5bf380027?auto=format&fit=crop&w=700&q=80',
  },
  paratha: {
    url: 'https://images.unsplash.com/photo-1601050690597-df0568f70950?auto=format&fit=crop&w=700&q=80',
  },
  veg_thali: {
    url: 'https://images.unsplash.com/photo-1585937421612-70a008356fbe?auto=format&fit=crop&w=700&q=80',
  },
  chicken_curry: {
    url: 'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },
  mutton_curry: {
    url: 'https://images.unsplash.com/photo-1545247181-516773cae754?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },
  roll: {
    url: 'https://images.unsplash.com/photo-1626700051175-6818013e1d4f?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },

  // Chinese
  noodles: {
    url: 'https://images.unsplash.com/photo-1585032226651-759b368d7246?auto=format&fit=crop&w=700&q=80',
  },
  manchurian: {
    url: 'https://images.unsplash.com/photo-1567188040759-fb8a883dc6d8?auto=format&fit=crop&w=700&q=80',
  },
  chicken_chinese: {
    url: 'https://images.unsplash.com/photo-1525755662778-989d0524087e?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },

  // Street Food
  chaat: {
    url: 'https://images.unsplash.com/photo-1606491956689-2ea866880c84?auto=format&fit=crop&w=700&q=80',
  },
  pav_bhaji: {
    url: 'https://images.unsplash.com/photo-1606491956689-2ea866880c84?auto=format&fit=crop&w=700&q=80',
  },
  vada_pav: {
    url: 'https://images.unsplash.com/photo-1601050690597-df0568f70950?auto=format&fit=crop&w=700&q=80',
  },

  // Healthy
  salad: {
    url: 'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=700&q=80',
  },
  chicken_bowl: {
    url: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },

  // Seafood
  prawn: {
    url: 'https://images.unsplash.com/photo-1565557623262-b51c2513a641?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },
  fish: {
    url: 'https://images.unsplash.com/photo-1519708227418-c8fd9a32b7a2?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },
  crab: {
    url: 'https://images.unsplash.com/photo-1559847844-5315695dadae?auto=format&fit=crop&w=700&q=80',
    isNonVeg: true,
  },

  // Desserts
  gulab_jamun: {
    url: 'https://images.unsplash.com/photo-1666190094762-234e4198229d?auto=format&fit=crop&w=700&q=80',
  },
  rasmalai: {
    url: 'https://images.unsplash.com/photo-1551024506-0bccd828d307?auto=format&fit=crop&w=700&q=80',
  },
  brownie: {
    url: 'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?auto=format&fit=crop&w=700&q=80',
  },
  custard: {
    url: 'https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=700&q=80',
  },
  chikki: {
    url: 'https://images.unsplash.com/photo-1599599810694-b5b37304c041?auto=format&fit=crop&w=700&q=80',
  },
  pizza: {
    url: 'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?auto=format&fit=crop&w=700&q=80',
  },
};

function stableHash(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return hash;
}

/**
 * Strips variant suffixes like "(Large)", "(Combo)", "(Regular)", "(Special)"
 * so dish variants resolve consistently to their canonical dish family.
 */
export function normalizeDishFamily(name: string): string {
  return name
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function cuisineImage(cuisine: Cuisine): string {
  return CUISINE_COVERS[cuisine]?.[0] ?? PLACEHOLDER_FOOD_IMAGE;
}

/**
 * Picks a distinct illustrative restaurant cover matching cuisine, restaurant name,
 * and a stable hash of the restaurant ID so adjacent cards stay visually varied.
 */
export function restaurantCoverImage(
  restaurant: Pick<RestaurantDto, 'id' | 'name' | 'cuisine'>,
): string {
  const pool = CUISINE_COVERS[restaurant.cuisine];
  if (!pool || pool.length === 0) return PLACEHOLDER_FOOD_IMAGE;
  return pool[stableHash(`${restaurant.id}:${restaurant.name}`) % pool.length]!;
}

/**
 * Resolves a semantically accurate dish image using a strict hierarchy:
 * 1. Exact canonical dish-family match (whole words, ignoring size/combo suffixes).
 * 2. Safe veg/jain guard (never returns non-veg imagery for a veg dish).
 * 3. Category/cuisine fallback.
 * 4. Neutral inline SVG placeholder.
 */
export function resolveDishAssetKey(
  dish: Pick<DishDto, 'name'> & { veg_type?: string | null | undefined },
): string | null {
  const norm = normalizeDishFamily(dish.name);
  const isVeg = dish.veg_type === 'veg' || dish.veg_type === 'jain';

  // Exact/whole-word family rules ordered from most specific to general.
  if (/\bgulab\s+jamun\b/.test(norm)) return 'gulab_jamun';
  if (/\brasmalai\b/.test(norm)) return 'rasmalai';
  if (/\b(brownie|chocolate\s+cake|cake)\b/.test(norm)) return 'brownie';
  if (/\b(custard|kheer|ice\s+cream|pudding|payasam)\b/.test(norm)) return 'custard';
  if (/\bchikki\b/.test(norm)) return 'chikki';

  if (/\bbiryani\b/.test(norm)) {
    return isVeg || /\b(veg|paneer)\b/.test(norm) ? 'veg_biryani' : 'nonveg_biryani';
  }
  if (/\b(jeera\s+rice|steamed\s+rice|plain\s+rice)\b/.test(norm)) return 'plain_rice';
  if (/\blemon\s+rice\b/.test(norm)) return 'lemon_rice';
  if (/\bfried\s+rice\b/.test(norm)) return 'fried_rice';
  if (/\bkhichdi\b/.test(norm)) return 'khichdi';

  if (/\bdosa\b/.test(norm)) return 'dosa';
  if (/\bidli\b/.test(norm)) return 'idli';
  if (/\b(medu\s+vada|\bvada\b)(?!\s+pav)\b/.test(norm)) return 'vada';
  if (/\bupma\b/.test(norm)) return 'upma';

  if (/\b(paneer\s+tikka\s+salad|quinoa\s+salad|sprouts\s+chaat|\bsalad\b)\b/.test(norm)) {
    return 'salad';
  }
  if (/\b(kadai\s+paneer|paneer\s+butter\s+masala|chilli\s+paneer|\bpaneer\b)\b/.test(norm)) {
    return 'paneer_curry';
  }
  if (/\bdal\b/.test(norm)) return 'dal';
  if (/\bchole\s+bhature\b|\bchole\b/.test(norm)) return 'chole_bhature';
  if (/\bparatha\b/.test(norm)) return 'paratha';
  if (/\bthali\b/.test(norm)) return 'veg_thali';

  if (/\bnoodles?\b/.test(norm)) return 'noodles';
  if (/\bmanchurian\b/.test(norm)) return 'manchurian';
  if (/\b(pav\s+bhaji|bhel\s+puri|pani\s+puri|chaat|dabeli)\b/.test(norm)) return 'pav_bhaji';
  if (/\bvada\s+pav\b/.test(norm)) return 'vada_pav';
  if (/\b(pizza|pasta)\b/.test(norm)) return 'pizza';

  // Non-veg specific families (never selected for veg/jain dishes).
  if (!isVeg) {
    if (/\bcrab\b/.test(norm)) return 'crab';
    if (/\bprawn\b/.test(norm)) return 'prawn';
    if (/\bfish\b/.test(norm)) return 'fish';
    if (/\b(rogan\s+josh|mutton|lamb)\b/.test(norm)) return 'mutton_curry';
    if (/\bkung\s+pao\b/.test(norm)) return 'chicken_chinese';
    if (/\bgrilled\s+chicken\s+bowl\b/.test(norm)) return 'chicken_bowl';
    if (/\b(kathi\s+roll|\broll\b)\b/.test(norm)) return 'roll';
    if (/\b(butter\s+chicken|chettinad\s+chicken|\bchicken\b)\b/.test(norm)) {
      return 'chicken_curry';
    }
  }

  // Whole-word generic sweet/dessert fallback (NEVER matches "rice"!).
  if (/\b(sweet|dessert|mithai|halwa|ladoo|laddu|barfi|jalebi)\b/.test(norm)) return 'gulab_jamun';
  if (/\brice\b/.test(norm)) return 'plain_rice';

  return null;
}

export function dishImage(
  dish: Pick<DishDto, 'name'> & { veg_type?: string | null | undefined },
  cuisine?: string | null,
): string {
  const isVeg = dish.veg_type === 'veg' || dish.veg_type === 'jain';
  const key = resolveDishAssetKey(dish);
  if (key) {
    const asset = DISH_FAMILY_ASSETS[key];
    if (asset && !(isVeg && asset.isNonVeg)) {
      return asset.url;
    }
  }
  if (cuisine && cuisine in CUISINE_COVERS) {
    // Veg dishes in non-veg cuisines (e.g. Seafood) still fall back to neutral veg thali.
    if (isVeg && cuisine === 'Seafood') {
      return DISH_FAMILY_ASSETS.veg_thali!.url;
    }
    return cuisineImage(cuisine as Cuisine);
  }
  return PLACEHOLDER_FOOD_IMAGE;
}

export function formatDiet(value: string): string {
  if (value === 'nonveg') return 'Non-veg';
  if (value === 'egg') return 'Egg';
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}
