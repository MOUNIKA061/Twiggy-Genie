import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadAndValidateDatasetFromDisk } from './lib/dataset.js';
import { loadServerEnv } from './lib/env.js';

loadServerEnv();

const BATCH_SIZE = 250;

function parseArgs(argv: string[]) {
  const args = new Set(argv.slice(2));
  return {
    validateOnly: args.has('--validate-only') || args.has('--dry-run'),
  };
}

function resolveDataDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../data');
}

function chunk<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

async function main(): Promise<void> {
  const { validateOnly } = parseArgs(process.argv);
  const dataDir = resolveDataDir();

  console.log(`Validating Twiggy dataset in ${dataDir}...`);
  const dataset = await loadAndValidateDatasetFromDisk(dataDir);

  console.log('Dataset validation passed:');
  console.log(JSON.stringify(dataset.summary, null, 2));

  if (validateOnly) {
    console.log('Dry-run / validate-only mode complete. No database writes were performed.');
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY?.trim();

  if (!supabaseUrl || !supabaseSecretKey) {
    console.error(
      'Missing SUPABASE_URL or SUPABASE_SECRET_KEY. Set them in your shell or apps/server/.env before seeding.',
    );
    console.error('Tip: Run `npm run db:seed:validate` to validate locally without credentials.');
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, supabaseSecretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  // Deliberate non-destructive conflict strategy: ignoreDuplicates=true inserts missing
  // dataset rows and preserves any existing live catalogue modifications on repeat runs.
  console.log(`Seeding ${dataset.restaurantRows.length} restaurants (ignore duplicates)...`);
  for (const [index, batch] of chunk(dataset.restaurantRows, BATCH_SIZE).entries()) {
    const { error } = await supabase
      .from('restaurants')
      .upsert(batch, { onConflict: 'id', ignoreDuplicates: true });

    if (error) {
      throw new Error(
        `Failed to seed restaurants batch ${index + 1}: ${error.message} (${error.code ?? 'DB_ERROR'})`,
      );
    }
  }

  console.log(`Seeding ${dataset.dishRows.length} dishes in batches of ${BATCH_SIZE}...`);
  for (const [index, batch] of chunk(dataset.dishRows, BATCH_SIZE).entries()) {
    const { error } = await supabase
      .from('dishes')
      .upsert(batch, { onConflict: 'id', ignoreDuplicates: true });

    if (error) {
      throw new Error(
        `Failed to seed dishes batch ${index + 1}: ${error.message} (${error.code ?? 'DB_ERROR'})`,
      );
    }
  }

  console.log('Seeding completed cleanly without deleting or overwriting existing catalogue rows.');
  console.log('Note: data/intents.json is intentionally NOT seeded into public commerce tables.');
  console.log('Run `npm run db:verify` to check final row counts.');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unexpected seed script failure';
  console.error(`Seed error: ${message}`);
  process.exit(1);
});
