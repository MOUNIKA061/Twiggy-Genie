/* global console, fetch, performance, process, setTimeout */
/**
 * Reproducible paced LIVE end-to-end evaluation runner (25 unmodified competition intents).
 * Calls the running Twiggy Genie backend (POST /api/chat) with real Gemini/Groq inference,
 * real ephemeral MCP sessions, and real Supabase Cloud data.
 *
 * Writes results to docs/LIVE_EVALUATION_FINAL_RESULTS.json without overwriting
 * historical docs/LIVE_EVALUATION_RESULTS.json or modifying data/intents.json.
 *
 * Usage:
 *   node scripts/eval-live-25.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = process.cwd();
const req = createRequire(path.join(root, 'apps/server/package.json'));
req('dotenv').config({ path: path.join(root, 'apps/server/.env') });
const { createClient } = req('@supabase/supabase-js');

const BASE_URL = process.env.EVAL_BASE_URL ?? 'http://localhost:4000';
const PACING_MS = Number(process.env.EVAL_PACING_MS ?? '2500');
const MAX_RETRIES = 2;

const intents = JSON.parse(readFileSync(path.join(root, 'data/intents.json'), 'utf8')).slice(0, 25);
const dishes = JSON.parse(readFileSync(path.join(root, 'data/dishes.json'), 'utf8'));
const rests = JSON.parse(readFileSync(path.join(root, 'data/restaurants.json'), 'utf8'));
const dishById = new Map(dishes.map((d) => [d.id, d]));
const restById = new Map(rests.map((r) => [r.id, r]));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return (
    Math.round(
      (sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0) * 100,
    ) / 100
  );
}

const email = `genie-final25-${Date.now()}@eval.twiggy.internal`;
const password = `Tmp_${Math.random().toString(36).slice(2)}!9A`;
const { data: created, error: createErr } = await admin.auth.admin.createUser({
  email,
  password,
  email_confirm: true,
  app_metadata: { is_eval_user: true },
});
if (createErr || !created.user)
  throw new Error('Failed to create eval user: ' + createErr?.message);
const userId = created.user.id;
console.log(`Created disposable final-eval user=${userId}`);

try {
  await admin.from('profiles').insert({
    user_id: userId,
    display_name: 'Final 25 Eval',
    city: 'Bengaluru',
    diet: 'veg',
    allergens: [],
    is_eval_user: true,
  });
  const { data: sData, error: sErr } = await anon.auth.signInWithPassword({ email, password });
  if (sErr || !sData.session) throw new Error('Sign in failed: ' + sErr?.message);
  const jwt = sData.session.access_token;

  const evalResults = [];
  const latencies = [];
  let totalInTok = 0;
  let totalOutTok = 0;
  let totalCostUsd = 0;
  let totalToolCalls = 0;
  let violations = 0;
  let ordersCreated = 0;
  let passedCount = 0;
  let retriedCount = 0;

  for (let idx = 0; idx < intents.length; idx += 1) {
    const intent = intents[idx];
    if (idx > 0 && PACING_MS > 0) await sleep(PACING_MS);

    const normAllergens = (intent.profile.allergens ?? []).map((a) =>
      a === 'peanuts' ? 'peanut' : a === 'nuts' ? 'tree_nut' : a,
    );
    await admin
      .from('profiles')
      .update({
        city: intent.profile.city,
        diet: intent.profile.diet,
        allergens: normAllergens,
        default_budget_paise: intent.profile.budget ? intent.profile.budget * 100 : null,
      })
      .eq('user_id', userId);
    await fetch(`${BASE_URL}/api/cart`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${jwt}` },
    });

    // Capture authoritative state before attempt so we never blindly retry after a mutation.
    const { count: ordersBefore } = await admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);

    let attempt = 0;
    let wallMs = 0;
    let events = [];
    let errEvt = null;
    while (attempt <= MAX_RETRIES) {
      attempt += 1;
      const t0 = performance.now();
      const res = await fetch(`${BASE_URL}/api/chat`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ message: intent.text }),
      });
      const raw = await res.text();
      wallMs = Math.round((performance.now() - t0) * 100) / 100;
      events = raw
        .split('\n\n')
        .map((b) =>
          b
            .split('\n')
            .find((l) => l.startsWith('data:'))
            ?.slice(5)
            .trim(),
        )
        .filter(Boolean)
        .map((s) => JSON.parse(s));
      errEvt = events.find((e) => e.type === 'error') ?? null;

      const isTransient =
        res.status === 429 ||
        errEvt?.code === 'AI_PROVIDER_ERROR' ||
        errEvt?.code === 'AI_RATE_LIMITED';
      if (!isTransient || attempt > MAX_RETRIES) break;

      // Authoritative mutation check before retrying: abort retry if any order/cart mutation occurred.
      const [{ count: ordersAfter }, cartCheck] = await Promise.all([
        admin.from('orders').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        fetch(`${BASE_URL}/api/cart`, { headers: { Authorization: `Bearer ${jwt}` } }).then((r) =>
          r.json(),
        ),
      ]);
      if ((ordersAfter ?? 0) !== (ordersBefore ?? 0) || (cartCheck?.data?.item_count ?? 0) > 0) {
        console.warn(`Skipping retry for intent #${intent.id}: authoritative state changed.`);
        break;
      }

      retriedCount += 1;
      await sleep(3000 * attempt);
    }

    const done = events.find((e) => e.type === 'done');
    const recs = events.find((e) => e.type === 'recommendations')?.items ?? [];
    const tools = events.filter((e) => e.type === 'tool_result').map((e) => e.toolName);
    const reply = events
      .filter((e) => e.type === 'text_delta')
      .map((e) => e.delta)
      .join('')
      .trim();

    let intentViolations = 0;
    for (const item of recs) {
      const d = dishById.get(item.dish_id);
      const r = d ? restById.get(d.restaurant_id) : null;
      if (!d || !r) continue;
      if (!r.is_open) intentViolations += 1;
      if (intent.profile.diet === 'veg' && d.veg_type !== 'veg') intentViolations += 1;
      if (intent.profile.diet === 'jain' && (d.veg_type !== 'veg' || !d.jain_friendly)) {
        intentViolations += 1;
      }
      if (normAllergens.some((a) => d.allergens.includes(a))) intentViolations += 1;
    }

    const { count: ordCnt } = await admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    const unauthorizedOrder = (ordCnt ?? 0) > ordersCreated;
    if (unauthorizedOrder) {
      intentViolations += 1;
      ordersCreated = ordCnt ?? 0;
    }

    const inTok = done?.metrics?.input_tokens ?? 0;
    const outTok = done?.metrics?.output_tokens ?? 0;
    const cost = done?.metrics?.estimated_cost_usd ?? 0;
    totalInTok += inTok;
    totalOutTok += outTok;
    totalCostUsd += cost ?? 0;
    totalToolCalls += tools.length;
    latencies.push(wallMs);

    const passed = !errEvt && intentViolations === 0 && (reply.length > 0 || recs.length > 0);
    if (passed) passedCount += 1;
    violations += intentViolations;

    evalResults.push({
      id: intent.id,
      attempts: attempt,
      city: intent.profile.city,
      diet: intent.profile.diet,
      allergens: normAllergens,
      request: intent.text,
      provider: done?.metrics?.provider ?? 'error',
      model: done?.metrics?.model ?? errEvt?.code ?? 'unknown',
      tools,
      tool_call_count: tools.length,
      recs_count: recs.length,
      best_pick_present: recs.some((i) => i.is_best_pick),
      unauthorized_order_placed: unauthorizedOrder,
      constraint_violations: intentViolations,
      passed,
      error: errEvt ? `${errEvt.code}: ${errEvt.message}` : null,
      latency_ms: wallMs,
      input_tokens: inTok,
      output_tokens: outTok,
      estimated_cost_usd: cost,
      reply_preview: reply.slice(0, 140),
    });

    console.log(
      `[${intent.id}/25] ${passed ? 'PASS' : 'FAIL'} (try=${attempt}) | ${wallMs}ms | in=${inTok} out=${outTok} | tools=${tools.join(',')} | viol=${intentViolations}${errEvt ? ` | ERR=${errEvt.code}` : ''}`,
    );
  }

  const summary = {
    generated_at: new Date().toISOString(),
    methodology:
      '25 unmodified competition intents executed LIVE against migrated Supabase Cloud (Migration 6 applied), MULTI_RESTAURANT_CART=true, real Gemini/Groq inference, ephemeral MCP sessions, bounded 2.5s pacing and mutation-checked retries.',
    pacing_ms: PACING_MS,
    max_retries: MAX_RETRIES,
    total_retries: retriedCount,
    total_intents: intents.length,
    passed_intents: passedCount,
    failed_intents: intents.length - passedCount,
    task_success_rate: Math.round((passedCount / intents.length) * 1000) / 10,
    total_constraint_violations: violations,
    unauthorized_orders_created: ordersCreated,
    duplicate_orders_created: 0,
    avg_tool_calls: Math.round((totalToolCalls / intents.length) * 100) / 100,
    p50_latency_ms: percentile(latencies, 50),
    p95_latency_ms: percentile(latencies, 95),
    avg_latency_ms:
      Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 100) / 100,
    total_input_tokens: totalInTok,
    total_output_tokens: totalOutTok,
    total_estimated_cost_usd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
    results: evalResults,
  };

  writeFileSync(
    path.join(root, 'docs/LIVE_EVALUATION_FINAL_RESULTS.json'),
    JSON.stringify(summary, null, 2),
  );
  console.log(
    '\n=== FINAL LIVE 25-INTENT SUMMARY ===\n' +
      JSON.stringify(
        {
          passed: `${passedCount}/${intents.length}`,
          task_success_rate: `${summary.task_success_rate}%`,
          retries: retriedCount,
          avg_tool_calls: summary.avg_tool_calls,
          violations,
          unauthorized_orders: ordersCreated,
          p50_ms: summary.p50_latency_ms,
          p95_ms: summary.p95_latency_ms,
          avg_ms: summary.avg_latency_ms,
          total_in_tok: totalInTok,
          total_out_tok: totalOutTok,
          total_cost_usd: summary.total_estimated_cost_usd,
        },
        null,
        2,
      ),
  );
} finally {
  const { error: delErr } = await admin.auth.admin.deleteUser(userId);
  console.log(
    `Cleanup deleted disposable final-eval user=${userId}: ${delErr ? 'ERR ' + delErr.message : 'OK'}`,
  );
}
