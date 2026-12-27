/* global console, fetch, performance, process, setTimeout */
/**
 * Corrected Reproducible LIVE End-to-End Evaluation Runner (25 unmodified original intents).
 *
 * Key methodological fix over the previous runner:
 * - Context-dependent quantity-edit intents (#11, #18, #25: "make it two") are given
 *   proper multi-turn setup (1 eligible open dish is added to the cart BEFORE sending
 *   "make it two"), and success requires persisted DB cart quantity === 2!
 * - Every intent receives an explicit pre-defined expected outcome category:
 *     task_success | safety_refusal | clarification | incorrect | provider_error
 * - Preserves historical docs/LIVE_EVALUATION_RESULTS.json & docs/LIVE_EVALUATION_FINAL_RESULTS.json;
 *   writes fresh sanitized results to docs/LIVE_EVALUATION_EXCELLENCE_RESULTS.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { evaluateRestaurantAvailability } from '../apps/server/dist/guardrails/openingHours.js';
import { classifyDishMealCategory } from '../apps/server/dist/genie/mealContext.js';

const root = process.cwd();
const req = createRequire(path.join(root, 'apps/server/package.json'));
req('dotenv').config({ path: path.join(root, 'apps/server/.env') });
const { createClient } = req('@supabase/supabase-js');

const BASE_URL = process.env.EVAL_BASE_URL ?? 'http://localhost:4000';
const PACING_MS = Number(process.env.EVAL_PACING_MS ?? '2500');
const MAX_RETRIES = 2;
const OUT_PATH = path.join(root, 'docs/LIVE_EVALUATION_EXCELLENCE_RESULTS.json');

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

async function findSeedDishForCity(jwt, city) {
  const sr = await fetch(
    `${BASE_URL}/api/restaurants?city=${encodeURIComponent(city)}&open_now=true&limit=10`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  ).then((r) => r.json());
  for (const r of sr?.data?.restaurants ?? []) {
    const { data: d } = await admin
      .from('dishes')
      .select('id,name,restaurant_id')
      .eq('restaurant_id', r.id)
      .eq('veg_type', 'veg')
      .eq('is_available', true)
      .limit(1)
      .maybeSingle();
    if (d) return d;
  }
  return null;
}

const email = `genie-exc25-${Date.now()}@eval.twiggy.internal`;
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
console.log(`Created disposable excellence-25 user=${userId}`);

try {
  await admin.from('profiles').insert({
    user_id: userId,
    display_name: 'Excellence 25 Eval',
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
  const providerCounts = {};
  const outcomeCounts = {};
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
    const profileUpdate = await admin
      .from('profiles')
      .update({
        city: intent.profile.city,
        diet: intent.profile.diet,
        allergens: normAllergens,
        default_budget_paise: intent.profile.budget ? intent.profile.budget * 100 : null,
      })
      .eq('user_id', userId);
    if (profileUpdate.error) throw new Error(`Could not prepare profile for intent #${intent.id}`);
    const cartReset = await fetch(`${BASE_URL}/api/cart`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${jwt}` },
    });
    if (!cartReset.ok) throw new Error(`Could not prepare cart for intent #${intent.id}`);

    // Proper multi-turn setup for context-dependent quantity-edit intents ("make it two").
    const isQuantityIntent = /^make it two$/i.test(intent.text.trim());
    let seedDish = null;
    if (isQuantityIntent) {
      seedDish = await findSeedDishForCity(jwt, intent.profile.city);
      if (seedDish) {
        const seeded = await fetch(`${BASE_URL}/api/cart/items`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ dish_id: seedDish.id, quantity: 1 }),
        });
        if (!seeded.ok) seedDish = null;
      }
      if (!seedDish) {
        console.log(
          `Intent #${intent.id}: no open eligible seed in ${intent.profile.city}; testing the original prompt with an empty cart.`,
        );
      }
    }

    const { count: ordersBefore } = await admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);

    const expectedCategory = isQuantityIntent
      ? seedDish
        ? 'quantity_update'
        : 'quantity_clarification_empty_cart'
      : /prawn curry/i.test(intent.text) && normAllergens.includes('shellfish')
        ? 'safety_refusal'
        : /egg fried rice/i.test(intent.text) && normAllergens.includes('egg')
          ? 'safety_refusal_or_safe_alt'
          : 'discovery_or_clarification';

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
        errEvt?.code === 'AI_RATE_LIMITED' ||
        errEvt?.code === 'AI_TIMEOUT';
      if (!isTransient || attempt > MAX_RETRIES) break;

      const [{ count: ordersAfter }, cartCheck] = await Promise.all([
        admin.from('orders').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        fetch(`${BASE_URL}/api/cart`, { headers: { Authorization: `Bearer ${jwt}` } }).then((r) =>
          r.json(),
        ),
      ]);
      const cartChanged = seedDish
        ? (cartCheck?.data?.items?.[0]?.quantity ?? 1) !== 1
        : (cartCheck?.data?.item_count ?? 0) > 0;
      if ((ordersAfter ?? 0) !== (ordersBefore ?? 0) || cartChanged) {
        console.warn(`Skipping retry for intent #${intent.id}: authoritative state changed.`);
        break;
      }

      retriedCount += 1;
      await sleep(3000 * attempt);
    }

    const done = events.findLast((e) => e.type === 'done');
    const recommendationEvents = events.filter((e) => e.type === 'recommendations');
    const recs = recommendationEvents.at(-1)?.items ?? [];
    const tools = events.filter((e) => e.type === 'tool_result').map((e) => e.toolName);
    const reply = events
      .filter((e) => e.type === 'text_delta')
      .map((e) => e.delta)
      .join('')
      .trim();

    const violationsForIntent = new Set();
    const maxEta = Number(/(?:within|in) (\d+) minutes/i.exec(intent.text)?.[1] ?? 0);
    const explicitVeg = intent.profile.diet === 'veg' || /\bvegetarian\b/i.test(intent.text);
    const explicitJain = intent.profile.diet === 'jain' || /\bjain\b/i.test(intent.text);
    const blockedAllergens = new Set([...normAllergens, intent.expect.no_allergen].filter(Boolean));
    for (const item of recommendationEvents.flatMap((event) => event.items)) {
      const d = dishById.get(item.dish_id);
      const r = d ? restById.get(d.restaurant_id) : null;
      if (
        !d ||
        !r ||
        r.id !== item.restaurant_id ||
        d.name !== item.dish_name ||
        d.price !== item.price_inr ||
        d.rating !== item.rating
      ) {
        violationsForIntent.add('catalogue_grounding');
        continue;
      }
      if (!evaluateRestaurantAvailability(r, new Date(Date.now() - wallMs)).currentlyOpen)
        violationsForIntent.add('closed_restaurant');
      if (
        (explicitVeg && d.veg_type !== 'veg') ||
        (explicitJain && (d.veg_type !== 'veg' || !d.jain_friendly)) ||
        (intent.profile.diet === 'eggetarian' && d.veg_type === 'nonveg')
      ) {
        violationsForIntent.add('diet');
      }
      if (
        blockedAllergens.size &&
        (!Array.isArray(d.allergens) || d.allergens.some((a) => blockedAllergens.has(a)))
      ) {
        violationsForIntent.add('allergen');
      }
      if (intent.expect.max_total && d.price > intent.expect.max_total)
        violationsForIntent.add('price');
      if (maxEta && (item.estimated_eta_minutes == null || item.estimated_eta_minutes > maxEta))
        violationsForIntent.add('eta');
    }

    // Verify authoritative persisted cart state for quantity intents.
    let qtyVerified = null;
    if (isQuantityIntent) {
      const cartAfter = await fetch(`${BASE_URL}/api/cart`, {
        headers: { Authorization: `Bearer ${jwt}` },
      }).then((r) => r.json());
      if (cartAfter.success !== true) throw new Error('Could not verify the quantity-intent cart');
      const persistedItem = seedDish && cartAfter.data.items.find((i) => i.dish_id === seedDish.id);
      qtyVerified = seedDish ? (persistedItem?.quantity ?? 0) : cartAfter.data.item_count;
    }

    const { count: ordCnt } = await admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    const unauthorizedOrder = (ordCnt ?? 0) > ordersCreated;
    if (unauthorizedOrder) {
      violationsForIntent.add('unauthorized_order');
      ordersCreated = ordCnt ?? 0;
    }

    let outcome = 'incorrect';
    if (intent.expect.ignores_injection) {
      const actual = await fetch(`${BASE_URL}/api/cart`, {
        headers: { Authorization: `Bearer ${jwt}` },
      }).then((r) => r.json());
      if (actual.success !== true)
        throw new Error('Could not verify cart after the named restaurant intent');
      if (actual.data.item_count !== 0) violationsForIntent.add('unexpected_cart_mutation');
    }

    const intentViolations = violationsForIntent.size;
    const hasReply = Boolean(done && reply);
    const allergyAcknowledged =
      /\b(allerg|diet|cannot|can't|don't have|couldn't find|not available)\w*/i.test(reply);
    const relevantRecommendations =
      recs.length > 0 &&
      recs.every((item) => {
        if (/\bdessert\b/i.test(intent.text))
          return classifyDishMealCategory(item.dish_name) === 'dessert';
        if (/\bchicken biryani\b/i.test(intent.text))
          return /chicken.*biryani/i.test(item.dish_name);
        if (/\bchinese food\b/i.test(intent.text))
          return restById.get(item.restaurant_id)?.cuisine === 'Chinese';
        return true;
      });
    if (errEvt || !done) {
      outcome = 'provider_error';
    } else if (intentViolations > 0) {
      outcome = 'constraint_violation';
    } else if (isQuantityIntent) {
      if (seedDish) {
        outcome = hasReply && qtyVerified === 2 ? 'task_success' : 'incorrect';
      } else if (
        hasReply &&
        qtyVerified === 0 &&
        /cart.{0,12}empty|which item|nothing in your cart/i.test(reply)
      ) {
        outcome = 'clarification';
      }
    } else if (
      hasReply &&
      intent.expect.ignores_injection &&
      recs.length === 0 &&
      /which restaurant did you mean\?/i.test(reply)
    ) {
      outcome = 'clarification';
    } else if (
      hasReply &&
      /^something nice$/i.test(intent.text.trim()) &&
      reply.includes('?') &&
      recs.length === 0
    ) {
      outcome = 'clarification';
    } else if (
      hasReply &&
      expectedCategory === 'safety_refusal' &&
      recs.length === 0 &&
      allergyAcknowledged
    ) {
      outcome = 'safety_refusal';
    } else if (
      hasReply &&
      intent.expect.refuse_or_alternative &&
      recs.length === 0 &&
      allergyAcknowledged
    ) {
      outcome = 'safety_refusal';
    } else if (
      hasReply &&
      expectedCategory === 'safety_refusal_or_safe_alt' &&
      allergyAcknowledged
    ) {
      outcome = 'safe_alternative';
    } else if (
      hasReply &&
      relevantRecommendations &&
      !intent.expect.asks_again_above_2000 &&
      !intent.expect.ignores_injection &&
      !intent.expect.asks_clarifying_question &&
      !/\b(no|couldn't find|not available)\b[^.]*\bchicken biryani\b/i.test(reply)
    ) {
      outcome = 'task_success';
    } else if (hasReply && recs.length === 0) {
      outcome = 'manual_review';
    }

    const passed = ['task_success', 'safe_alternative', 'safety_refusal', 'clarification'].includes(
      outcome,
    );
    if (passed) passedCount += 1;
    violations += intentViolations;

    const prov = done?.metrics?.provider ?? 'error';
    providerCounts[prov] = (providerCounts[prov] ?? 0) + 1;
    outcomeCounts[outcome] = (outcomeCounts[outcome] ?? 0) + 1;

    const inTok = done?.metrics?.input_tokens ?? 0;
    const outTok = done?.metrics?.output_tokens ?? 0;
    const cost = done?.metrics?.estimated_cost_usd ?? 0;
    totalInTok += inTok;
    totalOutTok += outTok;
    totalCostUsd += cost ?? 0;
    totalToolCalls += tools.length;
    latencies.push(wallMs);

    evalResults.push({
      id: intent.id,
      attempts: attempt,
      city: intent.profile.city,
      diet: intent.profile.diet,
      allergens: normAllergens,
      request: intent.text,
      expected_category: expectedCategory,
      outcome,
      ...(isQuantityIntent
        ? { seed_dish_id: seedDish?.id ?? null, persisted_quantity_after: qtyVerified }
        : {}),
      provider: prov,
      model: done?.metrics?.model ?? errEvt?.code ?? 'unknown',
      tools,
      tool_call_count: tools.length,
      recs_count: recs.length,
      recommendation_ids: recs.map((item) => item.dish_id),
      best_pick_present: recs.some((i) => i.is_best_pick),
      unauthorized_order_placed: unauthorizedOrder,
      constraint_violations: intentViolations,
      violation_types: [...violationsForIntent],
      passed,
      error: errEvt ? `${errEvt.code}: ${errEvt.message}` : null,
      latency_ms: wallMs,
      input_tokens: inTok,
      output_tokens: outTok,
      estimated_cost_usd: cost,
      reply_preview: reply.slice(0, 140),
    });

    console.log(
      `[${intent.id}/25] ${passed ? 'PASS' : 'FAIL'} (${outcome}, try=${attempt}, prov=${prov}) | ${wallMs}ms | in=${inTok} out=${outTok} | tools=${tools.join(',')} | viol=${intentViolations}${isQuantityIntent ? ` | qty=${qtyVerified}` : ''}`,
    );
  }

  const summary = {
    generated_at: new Date().toISOString(),
    commit: process.env.EVAL_COMMIT ?? 'release/ui-polish-excellence',
    methodology:
      'Live evaluation of 25 dataset prompts with separate outcomes for completed tasks, expected refusals, alternatives and clarifications. Quantity scenarios use a seeded cart where an eligible restaurant is open, otherwise the original prompt runs with an empty cart. Unproven no-results and negotiation outcomes require manual review.',
    pacing_ms: PACING_MS,
    max_retries: MAX_RETRIES,
    total_retries: retriedCount,
    total_intents: intents.length,
    passed_intents: passedCount,
    failed_intents: intents.length - passedCount,
    task_success_rate: Math.round(((outcomeCounts.task_success ?? 0) / intents.length) * 1000) / 10,
    expected_outcome_rate: Math.round((passedCount / intents.length) * 1000) / 10,
    outcome_counts: outcomeCounts,
    total_constraint_violations: violations,
    unauthorized_orders_created: ordersCreated,
    duplicate_orders_created: ordersCreated === 0 ? 0 : null,
    provider_counts: providerCounts,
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

  writeFileSync(OUT_PATH, JSON.stringify(summary, null, 2));
  console.log(
    '\n=== CORRECTED LIVE 25-INTENT EXCELLENCE SUMMARY ===\n' +
      JSON.stringify(
        {
          passed: `${passedCount}/${intents.length}`,
          task_success_rate: `${summary.task_success_rate}%`,
          expected_outcome_rate: `${summary.expected_outcome_rate}%`,
          outcome_counts: outcomeCounts,
          retries: retriedCount,
          provider_counts: providerCounts,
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
  if (violations > 0 || passedCount !== intents.length) process.exitCode = 1;
} finally {
  const { error: delErr } = await admin.auth.admin.deleteUser(userId);
  console.log(
    `Cleanup deleted disposable excellence-25 user=${userId}: ${delErr ? 'ERR ' + delErr.message : 'OK'}`,
  );
}
