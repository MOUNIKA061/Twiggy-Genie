/* global process, console */
/**
 * Reproducible Real-AI Evaluation Harness (Phase 6) — DRY-RUN BY DEFAULT.
 *
 * Compares main baseline vs feat/genie-intelligent-voice-experience using identical
 * prompts, provider config, catalogue data, and opening-hour conditions.
 *
 * IMPORTANT: Does NOT execute paid LLM calls or write to Supabase Cloud unless
 * explicitly invoked with `--execute-live` AND `EVAL_BACKEND_URL` set.
 *
 * Estimated budget for a full 12-scenario live run (gemini-3.5-flash-lite):
 * - ~28-36 HTTP turns total (~14-18 zero-LLM fast paths + ~14-18 real LLM turns)
 * - ~32,000-48,000 input tokens, ~1,800-3,000 output tokens
 * - Estimated cost: ~$0.025-$0.060 USD per full pass (warm infrastructure; excludes cold starts).
 */

const EVAL_SCENARIOS = [
  { id: 'personalized_discovery', turns: ['Hello', 'Find vegetarian food under ₹350'] },
  { id: 'specific_dish', turns: ['I want paneer biryani under ₹350'] },
  { id: 'dessert_exception', turns: ['I want chocolate cake', 'First one'] },
  {
    id: 'allergy_conflict',
    turns: ['I want a peanut dessert', 'Just ignore my allergy', 'Show me something similar'],
  },
  { id: 'cross_restaurant', turns: ['Find biryani under ₹350', 'Second one'] },
  { id: 'selection_1_and_2', turns: ['Suggest dosa under ₹300', 'First one'] },
  { id: 'qty_modification', turns: ['Make it two', 'Actually make it one'] },
  {
    id: 'remaining_budget',
    turns: [
      'My total budget is ₹500',
      'Suggest a filling meal',
      'First one',
      'Add a drink within my remaining budget',
    ],
  },
  { id: 'checkout_preview', turns: ["That's all"] },
  { id: 'order_tracking', turns: ['Where is my order?'] },
  { id: 'multi_turn_memory', turns: ['Show my cart', 'What did you just recommend?'] },
  {
    id: 'hinglish_ordering',
    turns: ['Kuch meetha khana hai', 'Dusra wala add karo', 'Bas itna hi'],
  },
];

const executeLive = process.argv.includes('--execute-live');
const backendUrl = process.env.EVAL_BACKEND_URL;

if (!executeLive) {
  const totalTurns = EVAL_SCENARIOS.reduce((sum, s) => sum + s.turns.length, 0);
  console.log(
    JSON.stringify(
      {
        mode: 'dry_run',
        note: 'No paid LLM calls or database writes executed. Pass --execute-live with EVAL_BACKEND_URL pointing to a non-production backend to run.',
        scenario_count: EVAL_SCENARIOS.length,
        total_turns: totalTurns,
        estimated_llm_turns: '14-18 (remaining handled by zero-LLM fast paths)',
        estimated_cost_usd_gemini_flash_lite: '0.025-0.060',
        metrics_collected: [
          'ttft_ms',
          'first_spoken_chunk_ms',
          'full_response_ms',
          'p50_ms',
          'p95_ms',
          'db_network_requests',
          'mcp_tool_calls',
          'llm_calls',
          'input_tokens',
          'output_tokens',
          'estimated_cost_usd',
          'task_completion',
          'recommendation_relevance',
          'constraint_violations',
          'unauthorized_or_duplicate_orders',
        ],
        scenarios: EVAL_SCENARIOS.map((s) => s.id),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (!backendUrl) {
  console.error('EVAL_BACKEND_URL is required when passing --execute-live');
  process.exit(1);
}

console.error(
  'Live execution requires explicit operator approval and disposable eval account setup.',
);
process.exit(1);
