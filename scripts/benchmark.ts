/**
 * Reproducible API latency benchmark for Twiggy Genie.
 *
 * SAFE BY DEFAULT:
 *   Runs ONLY read-only GET endpoints unless you explicitly supply BOTH
 *   --token <jwt> AND --allow-writes (for an approved disposable test account).
 *
 * Usage:
 *   npm exec --workspace=@twiggy/server -- tsx ../../scripts/benchmark.ts
 *   npm exec --workspace=@twiggy/server -- tsx ../../scripts/benchmark.ts --base http://127.0.0.1:4000 --samples 5
 */
import { performance } from 'node:perf_hooks';

interface SampleResult {
  status: number;
  durationMs: number;
  serverTiming: string | null;
}

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]! * 10) / 10;
}

async function runProbe(
  label: string,
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; samples: number },
): Promise<void> {
  const results: SampleResult[] = [];
  for (let i = 0; i < options.samples; i++) {
    const t0 = performance.now();
    const res = await fetch(url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: options.body,
    });
    await res.text();
    results.push({
      status: res.status,
      durationMs: Math.round((performance.now() - t0) * 10) / 10,
      serverTiming: res.headers.get('server-timing'),
    });
  }

  const cold = results[0];
  const warmDurations = results
    .slice(1)
    .map((r) => r.durationMs)
    .sort((a, b) => a - b);
  const allDurations = results.map((r) => r.durationMs).sort((a, b) => a - b);
  const statuses = [...new Set(results.map((r) => r.status))].join(',');
  const lastTiming = results[results.length - 1]?.serverTiming ?? 'n/a';

  console.log(
    [
      label.padEnd(36),
      `HTTP ${statuses}`.padEnd(10),
      `cold=${cold?.durationMs ?? 0}ms`.padEnd(14),
      `warm_p50=${percentile(warmDurations.length ? warmDurations : allDurations, 50)}ms`.padEnd(
        18,
      ),
      `p95=${percentile(allDurations, 95)}ms`.padEnd(14),
      `Server-Timing: ${lastTiming}`,
    ].join(' | '),
  );
}

async function main(): Promise<void> {
  const baseUrl = (getArg('--base') ?? 'http://127.0.0.1:4000').replace(/\/$/, '');
  const samples = Math.max(2, Number(getArg('--samples') ?? '5'));
  const token = getArg('--token');
  const allowWrites = process.argv.includes('--allow-writes');

  console.log(`Benchmarking ${baseUrl} (${samples} samples per endpoint)\n`);

  await runProbe('GET /health', `${baseUrl}/health`, { samples });
  await runProbe(
    'GET /api/restaurants?city=Bengaluru',
    `${baseUrl}/api/restaurants?city=Bengaluru`,
    {
      samples,
    },
  );
  await runProbe('GET /api/restaurants/R001/menu', `${baseUrl}/api/restaurants/R001/menu`, {
    samples,
  });

  if (token) {
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
    await runProbe('GET /api/cart', `${baseUrl}/api/cart`, { headers: authHeaders, samples });
    await runProbe('GET /api/orders', `${baseUrl}/api/orders`, { headers: authHeaders, samples });

    if (allowWrites) {
      console.log(
        '\n[Write mode enabled — ensure this token belongs to a disposable test account]',
      );
      await runProbe('POST /api/cart/items (D0001)', `${baseUrl}/api/cart/items`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
        samples: 2,
      });
      await runProbe('PATCH /api/cart/items/D0001', `${baseUrl}/api/cart/items/D0001`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ quantity: 2 }),
        samples: 2,
      });
      await runProbe('DELETE /api/cart/items/D0001', `${baseUrl}/api/cart/items/D0001`, {
        method: 'DELETE',
        headers: authHeaders,
        samples: 1,
      });
    } else {
      console.log(
        '\nSkipped write endpoints (pass --allow-writes with a disposable test account).',
      );
    }
  } else {
    console.log('\nSkipped authenticated endpoints (pass --token <jwt> to measure cart/orders).');
  }
}

void main();
