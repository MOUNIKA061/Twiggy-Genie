import { createClient } from '@supabase/supabase-js';
import { EXPECTED_DATASET_COUNTS } from '@twiggy/shared';
import { loadServerEnv } from './lib/env.js';

loadServerEnv();

async function main(): Promise<void> {
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!supabaseUrl || !key) {
    console.error(
      'Missing SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_PUBLISHABLE_KEY). Set them in your shell or apps/server/.env.',
    );
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const [restaurantsRes, dishesRes] = await Promise.all([
    supabase.from('restaurants').select('id', { count: 'exact', head: true }),
    supabase.from('dishes').select('id', { count: 'exact', head: true }),
  ]);

  if (restaurantsRes.error) {
    throw new Error(
      `Failed to count restaurants: ${restaurantsRes.error.message} (${restaurantsRes.error.code ?? 'DB_ERROR'})`,
    );
  }
  if (dishesRes.error) {
    throw new Error(
      `Failed to count dishes: ${dishesRes.error.message} (${dishesRes.error.code ?? 'DB_ERROR'})`,
    );
  }

  const restaurantCount = restaurantsRes.count ?? 0;
  const dishCount = dishesRes.count ?? 0;

  console.log(
    JSON.stringify(
      {
        restaurants: {
          actual: restaurantCount,
          expected: EXPECTED_DATASET_COUNTS.restaurants,
          ok: restaurantCount === EXPECTED_DATASET_COUNTS.restaurants,
        },
        dishes: {
          actual: dishCount,
          expected: EXPECTED_DATASET_COUNTS.dishes,
          ok: dishCount === EXPECTED_DATASET_COUNTS.dishes,
        },
      },
      null,
      2,
    ),
  );

  if (
    restaurantCount !== EXPECTED_DATASET_COUNTS.restaurants ||
    dishCount !== EXPECTED_DATASET_COUNTS.dishes
  ) {
    console.error('Database counts do not match expected dataset counts.');
    process.exit(1);
  }

  console.log('Database catalogue counts verified successfully.');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unexpected verification failure';
  console.error(`Verify error: ${message}`);
  process.exit(1);
});
