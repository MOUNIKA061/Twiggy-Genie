import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  MAX_ITEM_QUANTITY,
  type CartDto,
  type Cuisine,
  type GenieApprovalPreview,
  type GenieRecommendationItem,
  type GenieStreamEvent,
  type GenieToolTraceItem,
  type OrderDto,
  type ProfileDbRow,
} from '@twiggy/shared';
import { jsonSchema, tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { findDishById } from '../repositories/catalog.repository.js';
import { findProfileByUserId } from '../repositories/profile.repository.js';
import {
  addCartItem,
  clearCart,
  getCart,
  removeCartItem,
  updateCartItemQty,
} from '../services/cart.service.js';
import { getRestaurantMenu, searchRestaurants } from '../services/catalog.service.js';
import { listOrders } from '../services/order.service.js';
import { isActiveOrderStatus, type OrderLifecycleOptions } from '../simulator/orderLifecycle.js';
import { discoveryMenuCache, withInFlightPublicDedup } from '../utils/cache.js';
import {
  findMultiRestaurantCombos,
  rankDishCandidates,
  sanitizeDishSearchQuery,
  selectTwoChoiceRecommendations,
  type CandidateDish,
  type RecommendationSortMode,
} from './discovery.js';
import {
  classifyDishMealCategory,
  inferRequestedDishCategory,
  type MealContext,
} from './mealContext.js';
import type { GenieMcpSession } from './mcpClient.js';
import {
  computeRemainingOrderBudgetInr,
  type PersistedUserConstraints,
} from './conversationState.js';

const DIET_STRICTNESS: Record<string, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

function strictestDiet(
  profileDiet: ProfileDbRow['diet'] | null | undefined,
  requestedDiet: 'veg' | 'jain' | 'eggetarian' | 'nonveg' | undefined,
): ProfileDbRow['diet'] | null {
  if (!profileDiet) return requestedDiet ?? null;
  if (!requestedDiet) return profileDiet;
  return (DIET_STRICTNESS[requestedDiet] ?? 0) > (DIET_STRICTNESS[profileDiet] ?? 0)
    ? requestedDiet
    : profileDiet;
}

export type GenieToolScope = 'discovery' | 'order' | 'cart' | 'full';

const TOOL_LABELS: Record<string, string> = {
  discover_dishes: 'Finding matching dishes across restaurants',
  search_restaurants: 'Searching restaurants',
  get_menu: 'Checking menu',
  add_to_cart: 'Adding item to cart',
  view_cart: 'Checking your cart',
  preview_order: 'Preparing order preview',
  place_order: 'Placing order (blocked — requires user approval)',
  track_order: 'Tracking order status',
  cancel_order: 'Cancelling order',
  list_orders: 'Checking your orders',
  reorder_last_order: 'Revalidating previous order items',
  update_cart_item: 'Updating item quantity',
  remove_from_cart: 'Removing item from cart',
  clear_cart: 'Clearing cart',
};

/**
 * Concise 1-line LLM-facing descriptions that replace verbose MCP prose inside
 * model prompts (the full authoritative descriptions remain untouched on /mcp).
 */
const COMPACT_MCP_DESCRIPTIONS: Record<string, string> = {
  search_restaurants: 'Search open Twiggy restaurants by city, cuisine, price, ETA, or rating.',
  get_menu: 'Get available dishes for one restaurant_id with saved diet/allergen filters.',
  add_to_cart:
    'INCREMENTS quantity by N (or adds a new dish_id). Use ONLY for adding a new dish or "add N more" — NOT for "make it N".',
  view_cart: 'Read the authenticated user cart, items, totals, and ETA.',
  preview_order: 'Create a checkout confirmation preview (does NOT place the order).',
  track_order: 'Track status and ETA for one order_id owned by the user.',
  cancel_order: 'Cancel an eligible (PLACED/ACCEPTED) order_id owned by the user.',
};

const MUTATING_TOOLS = new Set([
  'add_to_cart',
  'preview_order',
  'cancel_order',
  'update_cart_item',
  'remove_from_cart',
  'clear_cart',
  'reorder_last_order',
]);

export interface ToolAdapterResultState {
  recommendations: GenieRecommendationItem[];
  lastCart: CartDto | null;
  pendingApproval: GenieApprovalPreview | null;
  ordersSeen: OrderDto[];
  toolTrace: GenieToolTraceItem[];
  toolCallCount: number;
  totalToolDurationMs: number;
  hasMutatedState: boolean;
}

export interface BuildGenieToolsOptions {
  mcpSession: GenieMcpSession;
  adminClient: SupabaseClient;
  userId: string;
  conversationId: string;
  mealContext: MealContext;
  emit: (event: GenieStreamEvent) => void;
  state: ToolAdapterResultState;
  now: () => Date;
  /** Request-scoped cached profile to eliminate redundant DB round trips. */
  profile?: ProfileDbRow | null;
  /** Task-scoped tool subset to cut prompt tokens while preserving full safety. */
  toolScope?: GenieToolScope;
  /** Explicit constraints from the active user turn/conversation. These outrank model guesses. */
  activeConstraints?: PersistedUserConstraints;
  /** Already-hydrated active cart used to enforce remaining total-order budget without extra DB queries. */
  activeCart?: CartDto | null;
  requestedCuisine?: Cuisine | null;
  requestedRestaurant?: { id: string; name: string };
  lifecycleOptions?: OrderLifecycleOptions;
}

function summarizeToolOutcome(
  toolName: string,
  ok: boolean,
  data: Record<string, unknown>,
): string {
  if (!ok) {
    return typeof data.message === 'string' ? data.message : 'Operation could not be completed.';
  }
  switch (toolName) {
    case 'discover_dishes':
      return `Found ${Number(data.dish_count ?? 0)} dish(es) across ${Number(data.restaurant_count ?? 0)} restaurant(s).`;
    case 'search_restaurants':
      return `Found ${Number(data.returned_count ?? 0)} matching restaurant(s).`;
    case 'get_menu':
      return `Found ${Number(data.dish_count ?? 0)} eligible dish(es).`;
    case 'list_orders':
      return `Found ${Number(data.count ?? 0)} order(s).`;
    case 'add_to_cart':
    case 'update_cart_item':
    case 'remove_from_cart':
    case 'clear_cart':
    case 'reorder_last_order':
      return `Cart updated (${Number(data.item_count ?? 0)} item(s), ₹${Number(data.total_inr ?? 0)}).`;
    case 'view_cart':
      return data.empty
        ? 'Your cart is currently empty.'
        : `${Number(data.item_count ?? 0)} item(s), ₹${Number(data.total_inr ?? 0)}.`;
    case 'preview_order':
      return `Preview ready (₹${Number(data.total_inr ?? 0)}). Waiting for your approval.`;
    case 'track_order':
      return `Order status: ${String(data.status ?? 'unknown')}.`;
    case 'cancel_order':
      return `Order status: ${String(data.status ?? 'CANCELLED')}.`;
    default:
      return 'Completed.';
  }
}

function sanitizeArgsPreview(args: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (/token|secret|password|key|auth|challenge/i.test(k)) continue;
    if (v === undefined) continue;
    safe[k] = typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}…` : v;
  }
  return safe;
}

/**
 * Strips property-level prose bloat from MCP JSON schemas for LLM prompt efficiency
 * while keeping exact types, enums, regex patterns, and required constraints intact.
 */
function compactJsonSchema(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'description' || k === '$schema' || k === 'title') continue;
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] =
          pv && typeof pv === 'object' && !Array.isArray(pv)
            ? compactJsonSchema(pv as Record<string, unknown>)
            : pv;
      }
      out[k] = props;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Compacts verbose MCP outputs before returning them to Gemini/Groq to slash input tokens
 * while preserving 100% of factual fields needed for grounded decisions.
 */
function compactMcpResultForModel(
  toolName: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  if (toolName === 'search_restaurants' && Array.isArray(data.restaurants)) {
    return {
      total: data.total_matches,
      restaurants: (data.restaurants as Array<Record<string, unknown>>).slice(0, 6).map((r) => ({
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        rating: r.rating,
        open: r.currently_open,
        eta: r.estimated_eta_minutes,
      })),
    };
  }
  if (toolName === 'get_menu' && Array.isArray(data.dishes)) {
    const rest = (data.restaurant ?? {}) as Record<string, unknown>;
    return {
      restaurant: { id: rest.id, name: rest.name, open: rest.currently_open },
      dishes: (data.dishes as Array<Record<string, unknown>>).slice(0, 8).map((d) => ({
        id: d.id,
        name: d.name,
        price: d.price_inr,
        veg: d.veg_type,
        jain: d.jain_friendly,
        spice: d.spice_level,
        allergens: d.allergens,
        rating: d.rating,
        eta: d.estimated_eta_minutes,
      })),
    };
  }
  if (toolName === 'track_order') {
    return {
      order_id: data.order_id,
      status: data.status,
      restaurant: data.restaurant_name,
      total: data.total_inr,
      eta: data.estimated_delivery_minutes,
      cancellable: data.cancellable,
    };
  }
  if (toolName === 'cancel_order') {
    return {
      order_id: data.order_id,
      status: data.status,
      cancelled_at: data.cancelled_at,
    };
  }
  return data;
}

function buildRecommendationsFromMenu(
  data: Record<string, unknown>,
  mealContext: MealContext,
  maxPrice?: number,
): GenieRecommendationItem[] {
  const rest = data.restaurant as
    { id?: string; name?: string; cuisine?: string; city?: string } | undefined;
  const dishes = Array.isArray(data.dishes) ? (data.dishes as Array<Record<string, unknown>>) : [];
  if (!rest?.id || !rest?.name || dishes.length === 0) return [];

  const candidates: CandidateDish[] = dishes.map((d) => ({
    id: String(d.id ?? ''),
    name: String(d.name ?? ''),
    price_inr: Number(d.price_inr ?? 0),
    veg_type: (d.veg_type as CandidateDish['veg_type']) ?? 'veg',
    jain_friendly: Boolean(d.jain_friendly),
    spice_level: Number(d.spice_level ?? 0),
    allergens: Array.isArray(d.allergens) ? (d.allergens as CandidateDish['allergens']) : [],
    rating: Number(d.rating ?? 0),
    is_available: d.is_available !== false,
    estimated_eta_minutes:
      typeof d.estimated_eta_minutes === 'number' ? d.estimated_eta_minutes : null,
    restaurant_id: rest.id!,
    restaurant_name: rest.name!,
    ...(rest.cuisine ? { cuisine: rest.cuisine } : {}),
    ...(rest.city ? { city: rest.city as NonNullable<CandidateDish['city']> } : {}),
  }));

  const ranked = rankDishCandidates(
    candidates,
    {
      ...(maxPrice !== undefined ? { maxPriceInr: maxPrice } : {}),
      mealPeriod: mealContext.period,
    },
    6,
  );
  const pool = ranked.exactMatches.length > 0 ? ranked.exactMatches : ranked.relaxedAlternatives;
  return selectTwoChoiceRecommendations(pool);
}

function shouldIncludeMcpTool(name: string, scope: GenieToolScope): boolean {
  if (name === 'place_order') return false;
  if (scope === 'full') return true;
  if (scope === 'discovery') {
    // Pure read-only discovery uses the consolidated `discover_dishes` helper (which searches
    // multiple open restaurants in parallel with diet/allergen/budget/ETA guardrails) plus
    // view_cart/add_to_cart so the LLM cannot loop sequentially on search_restaurants -> get_menu x4.
    // All 8 mandatory tools remain untouched and discoverable on /mcp.
    return name === 'add_to_cart' || name === 'view_cart';
  }
  if (scope === 'order') {
    return (
      name === 'track_order' ||
      name === 'cancel_order' ||
      name === 'view_cart' ||
      name === 'preview_order'
    );
  }
  // cart scope
  return (
    name === 'add_to_cart' ||
    name === 'view_cart' ||
    name === 'preview_order' ||
    name === 'get_menu'
  );
}

/**
 * Discovers Twiggy's 8 MCP tools dynamically via /mcp (filtering out place_order),
 * compacts schemas & payloads to slash prompt tokens, and attaches bounded
 * multi-restaurant discovery (`discover_dishes`), order awareness (`list_orders`),
 * safe reordering (`reorder_last_order`), and shared-service cart-editing tools.
 */
export async function buildGenieTools(options: BuildGenieToolsOptions): Promise<ToolSet> {
  const {
    mcpSession,
    adminClient,
    userId,
    conversationId,
    mealContext,
    emit,
    state,
    now,
    toolScope = 'full',
    lifecycleOptions,
  } = options;
  const cachedProfile = options.profile;
  const activeConstraints = options.activeConstraints;
  const discovered = await mcpSession.listTools();
  const seenCalls = new Set<string>();
  const toolSet: ToolSet = {};

  const recordStart = (toolName: string, args: Record<string, unknown>) => {
    const callId = randomUUID();
    const label = TOOL_LABELS[toolName] ?? toolName;
    const argsPreview = sanitizeArgsPreview(args);
    state.toolCallCount += 1;
    state.toolTrace.push({
      call_id: callId,
      tool_name: toolName,
      label,
      status: 'running',
      args_preview: argsPreview,
    });
    emit({ type: 'tool_start', callId, toolName, label, args: argsPreview });
    return { callId, label, t0: performance.now() };
  };

  const recordEnd = (
    meta: { callId: string; label: string; t0: number },
    toolName: string,
    ok: boolean,
    summary: string,
    errorCode?: string,
  ) => {
    const durationMs = Math.round((performance.now() - meta.t0) * 100) / 100;
    state.totalToolDurationMs += durationMs;
    const idx = state.toolTrace.findIndex((t) => t.call_id === meta.callId);
    if (idx !== -1) {
      state.toolTrace[idx] = {
        ...state.toolTrace[idx]!,
        status: ok ? 'completed' : 'failed',
        duration_ms: durationMs,
        summary,
        ...(errorCode ? { error_code: errorCode } : {}),
      };
    }
    emit({
      type: 'tool_result',
      callId: meta.callId,
      toolName,
      label: meta.label,
      ok,
      durationMs,
      summary,
      ...(errorCode ? { errorCode } : {}),
    });
  };

  for (const mcpTool of discovered.tools) {
    const name = mcpTool.name;
    // Security invariant: NEVER expose unrestricted place_order to the LLM.
    if (!shouldIncludeMcpTool(name, toolScope)) continue;

    const schemaObj = compactJsonSchema(
      (mcpTool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
    );

    toolSet[name] = tool({
      description: COMPACT_MCP_DESCRIPTIONS[name] ?? mcpTool.description ?? name,
      inputSchema: jsonSchema<Record<string, unknown>>(schemaObj),
      execute: async (rawArgs) => {
        const args = (rawArgs ?? {}) as Record<string, unknown>;
        const dedupKey = `${name}:${JSON.stringify(args)}`;

        if (
          seenCalls.has(dedupKey) &&
          (name === 'search_restaurants' || name === 'get_menu' || name === 'view_cart')
        ) {
          return { note: 'Already called with identical arguments; use previous result.' };
        }
        seenCalls.add(dedupKey);

        const meta = recordStart(name, args);
        try {
          if (options.requestedRestaurant && (name === 'get_menu' || name === 'add_to_cart')) {
            const actualRestaurant =
              name === 'get_menu'
                ? args.restaurant_id
                : typeof args.dish_id === 'string'
                  ? (await findDishById(adminClient, args.dish_id))?.restaurant_id
                  : undefined;
            if (actualRestaurant !== options.requestedRestaurant.id) {
              const message =
                'This item or menu is from a different restaurant. Ask before switching.';
              recordEnd(meta, name, false, message, 'REQUESTED_RESTAURANT_MISMATCH');
              return { error: 'REQUESTED_RESTAURANT_MISMATCH', message };
            }
          }
          if (MUTATING_TOOLS.has(name)) {
            state.hasMutatedState = true;
          }
          const result = await mcpSession.callTool(name, args);
          const data = result.structuredContent;
          const ok = !result.isError;
          const errorCode = !ok && typeof data.error === 'string' ? data.error : undefined;
          const summary = summarizeToolOutcome(name, ok, data);

          if (ok && name === 'get_menu') {
            const recs = buildRecommendationsFromMenu(
              data,
              mealContext,
              typeof args.max_price === 'number' ? args.max_price : undefined,
            );
            if (recs.length > 0) {
              state.recommendations = recs;
              emit({ type: 'recommendations', items: recs });
            }
          }

          if (ok && name === 'add_to_cart') {
            const freshCart = await getCart(adminClient, userId, now());
            state.lastCart = freshCart;
            state.pendingApproval = null;
            emit({ type: 'cart_updated', cart: freshCart });
          }

          if (ok && name === 'preview_order') {
            const previewItems = Array.isArray(data.items)
              ? (data.items as GenieApprovalPreview['items'])
              : [];
            const restObj = (data.restaurant ?? {}) as { id?: string; name?: string };
            const approval: GenieApprovalPreview = {
              confirmation_id: String(data.confirmation_id ?? ''),
              conversation_id: conversationId,
              cart_id: String(data.cart_id ?? ''),
              cart_version: Number(data.cart_version ?? 1),
              restaurant_id: String(restObj.id ?? ''),
              restaurant_name: String(restObj.name ?? ''),
              items: previewItems,
              subtotal_inr: Number(data.subtotal_inr ?? 0),
              delivery_fee_inr: Number(data.delivery_fee_inr ?? 0),
              total_inr: Number(data.total_inr ?? 0),
              estimated_delivery_minutes: Number(data.estimated_delivery_minutes ?? 30),
              delivery_address:
                typeof data.delivery_address === 'string' ? data.delivery_address : null,
              expires_at: String(data.expires_at ?? ''),
              requires_high_value_approval: Boolean(data.requires_high_value_approval),
              high_value_approved: Boolean(data.high_value_approved),
              high_value_threshold_inr: Number(data.high_value_threshold_inr ?? 2000),
              warnings: Array.isArray(data.warnings) ? (data.warnings as string[]) : [],
              state: data.requires_high_value_approval
                ? 'HIGH_VALUE_APPROVAL_REQUIRED'
                : 'AWAITING_APPROVAL',
            };
            state.pendingApproval = approval;
            emit({ type: 'approval_required', preview: approval });
          }

          recordEnd(meta, name, ok, summary, errorCode);
          return ok ? compactMcpResultForModel(name, data) : data;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'MCP tool execution failed.';
          recordEnd(meta, name, false, msg, 'MCP_TOOL_FAILED');
          return { error: 'MCP_TOOL_FAILED', message: msg };
        }
      },
    });
  }

  // Multi-restaurant dish discovery (parallel bounded menu retrieval + deterministic ranking + exact-match alternatives).
  if (toolScope === 'full' || toolScope === 'discovery') {
    toolSet.discover_dishes = tool({
      description:
        'Find dishes across top open restaurants in 1 step. Omit query for generic words like "veg"/"vegetarian"/"food".',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(100).optional(),
        cuisine: z
          .enum([
            'Biryani',
            'Chinese',
            'Desserts',
            'Healthy',
            'North Indian',
            'Seafood',
            'South Indian',
            'Street Food',
          ])
          .optional(),
        required_categories: z
          .array(z.enum(['breakfast', 'main', 'snack', 'dessert', 'beverage']))
          .max(4)
          .optional(),
        category: z.enum(['breakfast', 'main', 'snack', 'dessert', 'beverage']).optional(),
        diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
        max_price: z.number().int().min(1).max(1_000_000).optional(),
        max_eta: z.number().int().min(1).max(240).optional(),
        min_spice: z.number().int().min(0).max(5).optional(),
        max_spice: z.number().int().min(0).max(5).optional(),
        sort_mode: z.enum(['balanced', 'highest_rated', 'fastest', 'cheapest']).optional(),
        exclude_restaurant_id: z
          .string()
          .regex(/^R\d{3,}$/)
          .optional(),
      }),
      execute: async (args) => {
        const sanitizedQuery = sanitizeDishSearchQuery(args.query);
        // Enforce the customer's explicit active constraints before searching;
        // they outrank model guesses and all soft preference/history signals.
        const constrainedCategories = activeConstraints?.requiredCategories ?? [];
        const effectiveRequiredCategories =
          constrainedCategories.length > 0 ? constrainedCategories : args.required_categories;
        const singleRequiredCategory =
          effectiveRequiredCategories && effectiveRequiredCategories.length === 1
            ? effectiveRequiredCategories[0]
            : undefined;
        const requestedCategory =
          singleRequiredCategory ??
          args.category ??
          (!options.requestedCuisine && args.cuisine === 'Desserts' ? 'dessert' : undefined) ??
          inferRequestedDishCategory(args.query) ??
          null;
        const remainingOrderBudgetInr =
          options.activeCart && activeConstraints?.totalOrderBudgetInr !== undefined
            ? computeRemainingOrderBudgetInr(
                activeConstraints.totalOrderBudgetInr,
                options.activeCart.total_paise,
              )
            : null;
        const effectiveMaxPrice =
          activeConstraints?.maxBudgetInr !== undefined
            ? remainingOrderBudgetInr !== null
              ? Math.min(activeConstraints.maxBudgetInr, remainingOrderBudgetInr)
              : activeConstraints.maxBudgetInr
            : (remainingOrderBudgetInr ?? args.max_price);
        const effectiveMaxEta = activeConstraints?.maxEtaMinutes ?? args.max_eta;
        const effectiveMaxSpice =
          activeConstraints?.spicyPreference === 'mild'
            ? Math.min(args.max_spice ?? 5, 2)
            : args.max_spice;
        const effectiveMinSpice =
          activeConstraints?.spicyPreference === 'spicy'
            ? Math.max(args.min_spice ?? 0, 3)
            : args.min_spice;
        const effectiveArgs = {
          ...args,
          ...(effectiveRequiredCategories
            ? { required_categories: effectiveRequiredCategories }
            : {}),
          ...(requestedCategory ? { category: requestedCategory } : {}),
          ...(effectiveMaxPrice !== undefined ? { max_price: effectiveMaxPrice } : {}),
          ...(effectiveMaxEta !== undefined ? { max_eta: effectiveMaxEta } : {}),
          ...(effectiveMaxSpice !== undefined ? { max_spice: effectiveMaxSpice } : {}),
          ...(effectiveMinSpice !== undefined ? { min_spice: effectiveMinSpice } : {}),
        };
        const dedupKey = `discover_dishes:${JSON.stringify({ ...effectiveArgs, query: sanitizedQuery ?? null })}`;
        if (seenCalls.has(dedupKey)) {
          return {
            note: 'Already searched with identical constraints; summarize the returned recommendation cards concisely.',
          };
        }
        seenCalls.add(dedupKey);
        const meta = recordStart('discover_dishes', {
          ...effectiveArgs,
          ...(sanitizedQuery ? { query: sanitizedQuery } : {}),
        });
        try {
          const profile =
            cachedProfile !== undefined
              ? cachedProfile
              : await findProfileByUserId(adminClient, userId);

          // Narrowing-only diet enforcement: explicit turn requests (e.g. a non-veg user
          // asking for "vegetarian food") narrow results without ever weakening profile diet.
          const effectiveDiet = strictestDiet(
            profile?.diet ?? null,
            activeConstraints?.dietOverride ?? args.diet,
          );

          // If the user explicitly asked for a category like "desserts" without a specific
          // dish name (e.g. "Gulab Jamun"), do NOT fail substring matching against dish names.
          const isGenericCategoryToken =
            sanitizedQuery !== undefined &&
            /^(dessert|desserts|sweet|sweets|mithai|drink|drinks|beverage|beverages|breakfast|snack|snacks|main|mains)$/i.test(
              sanitizedQuery.trim(),
            );
          const effectiveDishQuery = isGenericCategoryToken ? undefined : sanitizedQuery;
          const effectiveCuisine =
            options.requestedCuisine ??
            (requestedCategory === 'dessert' ? 'Desserts' : args.cuisine);

          const searchRes = await searchRestaurants(
            adminClient,
            {
              ...(profile?.city ? { city: profile.city } : {}),
              ...(effectiveCuisine ? { cuisine: effectiveCuisine } : {}),
              ...(options.requestedRestaurant ? { q: options.requestedRestaurant.name } : {}),
              ...(effectiveDiet ? { diet: effectiveDiet } : {}),
              open_now: true,
              page: 1,
              limit: requestedCategory === 'dessert' ? 8 : 6,
              sort: 'rating_desc',
            },
            {
              ...(effectiveDiet ? { diet: effectiveDiet } : {}),
              allergens: profile?.allergens ?? [],
              latitude: profile?.latitude ?? null,
              longitude: profile?.longitude ?? null,
            },
            now(),
            effectiveMaxPrice !== undefined ? { maxDishPriceInr: effectiveMaxPrice } : {},
          );

          const targetRestaurants = searchRes.restaurants
            .filter((r) => !options.requestedRestaurant || r.id === options.requestedRestaurant.id)
            .filter((r) => !args.exclude_restaurant_id || r.id !== args.exclude_restaurant_id)
            .slice(0, 6);

          // Bounded read-only discovery menu cache + in-flight deduplication (never authoritative at checkout).
          const safetyCacheKey = `${effectiveDiet ?? 'none'}:${(profile?.allergens ?? []).slice().sort().join(',')}:${effectiveMaxPrice ?? 'any'}:${effectiveMaxSpice ?? 'any'}`;
          const menuResults = await Promise.all(
            targetRestaurants.map(async (r) => {
              const cacheKey = `menu:${r.id}:${safetyCacheKey}`;
              const cached = discoveryMenuCache.get(cacheKey);
              if (cached) {
                return cached as Awaited<ReturnType<typeof getRestaurantMenu>>;
              }
              return withInFlightPublicDedup(cacheKey, async () => {
                const fresh = await getRestaurantMenu(
                  adminClient,
                  r.id,
                  {
                    ...(effectiveDiet ? { diet: effectiveDiet } : {}),
                    ...(effectiveMaxPrice !== undefined ? { max_price: effectiveMaxPrice } : {}),
                    ...(effectiveMaxSpice !== undefined ? { max_spice: effectiveMaxSpice } : {}),
                    available_only: true,
                  },
                  {
                    ...(effectiveDiet ? { diet: effectiveDiet } : {}),
                    allergens: profile?.allergens ?? [],
                    latitude: profile?.latitude ?? null,
                    longitude: profile?.longitude ?? null,
                  },
                  now(),
                  {
                    id: r.id,
                    name: r.name,
                    city: r.city,
                    cuisine: r.cuisine,
                    description: r.description,
                    lat: r.lat,
                    lng: r.lng,
                    rating: r.rating,
                    open_hours: r.open_hours,
                    is_open: r.is_open,
                    price_band: r.price_band,
                  },
                );
                discoveryMenuCache.set(cacheKey, fresh);
                return fresh;
              });
            }),
          );

          const poolCandidates: CandidateDish[] = [];
          for (const m of menuResults) {
            for (const d of m.dishes) {
              if (effectiveMinSpice !== undefined && d.spice_level < effectiveMinSpice) continue;
              // Hard category relevance filter BEFORE ranking: desserts return ONLY desserts,
              // drinks return ONLY beverages, etc.
              if (
                requestedCategory &&
                (!effectiveRequiredCategories || effectiveRequiredCategories.length < 2) &&
                classifyDishMealCategory(d.name) !== requestedCategory
              ) {
                continue;
              }
              poolCandidates.push({
                id: d.id,
                name: d.name,
                price_inr: d.price_inr,
                veg_type: d.veg_type,
                jain_friendly: d.jain_friendly,
                spice_level: d.spice_level,
                allergens: d.allergens,
                rating: d.rating,
                is_available: d.is_available,
                estimated_eta_minutes: d.estimated_eta_minutes,
                restaurant_id: m.restaurant.id,
                restaurant_name: m.restaurant.name,
                cuisine: m.restaurant.cuisine,
                city: m.restaurant.city,
              });
            }
          }

          // Multi-category combined-meal budget mode (same-restaurant first, then cross-restaurant)
          if (effectiveRequiredCategories && effectiveRequiredCategories.length >= 2) {
            const comboRes = findMultiRestaurantCombos(
              poolCandidates,
              effectiveRequiredCategories,
              effectiveMaxPrice,
              effectiveMaxEta,
            );
            const recs: GenieRecommendationItem[] = [];
            if (comboRes.combos.length > 0) {
              const best = comboRes.combos[0]!;
              best.items.forEach((d, idx) => {
                recs.push({
                  rank: idx + 1,
                  dish_id: d.id,
                  dish_name: d.name,
                  restaurant_id: d.restaurant_id,
                  restaurant_name: d.restaurant_name,
                  ...(d.cuisine ? { cuisine: d.cuisine } : {}),
                  ...(d.city ? { city: d.city } : {}),
                  price_inr: d.price_inr,
                  estimated_eta_minutes: d.estimated_eta_minutes,
                  rating: d.rating,
                  veg_type: d.veg_type,
                  jain_friendly: d.jain_friendly,
                  spice_level: d.spice_level,
                  allergens: [...d.allergens],
                  reason: `Combo item (combined total ₹${best.combined_price_inr}${effectiveMaxPrice ? ` ≤ ₹${effectiveMaxPrice}` : ''})`,
                  is_alternative: false,
                  meal_match: true,
                });
              });
            } else {
              comboRes.partialMatches.forEach((d, idx) => {
                recs.push({
                  rank: idx + 1,
                  dish_id: d.id,
                  dish_name: d.name,
                  restaurant_id: d.restaurant_id,
                  restaurant_name: d.restaurant_name,
                  ...(d.cuisine ? { cuisine: d.cuisine } : {}),
                  ...(d.city ? { city: d.city } : {}),
                  price_inr: d.price_inr,
                  estimated_eta_minutes: d.estimated_eta_minutes,
                  rating: d.rating,
                  veg_type: d.veg_type,
                  jain_friendly: d.jain_friendly,
                  spice_level: d.spice_level,
                  allergens: [...d.allergens],
                  reason: `Partial match only (full combo unavailable within combined budget)`,
                  is_alternative: true,
                });
              });
            }
            if (recs.length > 0) {
              state.recommendations = recs;
              emit({ type: 'recommendations', items: recs });
            }
            recordEnd(
              meta,
              'discover_dishes',
              true,
              comboRes.combos.length > 0
                ? `Found ${comboRes.combos.length} combined meal option(s).`
                : 'No complete combo matched combined budget.',
            );
            return {
              combo_mode: true,
              combo_count: comboRes.combos.length,
              combo_unavailable_reason: comboRes.reason,
              combos: comboRes.combos.map((c) => ({
                restaurant: c.restaurant_name,
                combined_price: c.combined_price_inr,
                eta: c.combined_eta_minutes,
                items: c.items.map((i) => ({ id: i.id, name: i.name, price: i.price_inr })),
              })),
              partial_matches: comboRes.partialMatches.map((d) => ({
                id: d.id,
                name: d.name,
                restaurant: d.restaurant_name,
                price: d.price_inr,
              })),
            };
          }

          const exactPool = effectiveDishQuery
            ? poolCandidates.filter((d) =>
                d.name.toLowerCase().includes(effectiveDishQuery.toLowerCase()),
              )
            : poolCandidates;

          // If a specific category or dish was requested and ZERO eligible dishes exist
          // (e.g. "drinks", "pizza"), report honestly — NEVER substitute unrelated biryani/dosa.
          if (exactPool.length === 0 && (requestedCategory || effectiveDishQuery)) {
            const label = effectiveDishQuery ?? `${requestedCategory} items`;
            recordEnd(meta, 'discover_dishes', true, `No eligible ${label} currently available.`);
            return {
              dish_count: 0,
              restaurant_count: 0,
              requested_category: requestedCategory,
              blocking_reasons: [
                `No eligible ${label} matched the current catalogue and safety filters.`,
              ],
              stop_hint:
                'ZERO matches found for the requested dish/category. Tell the user honestly none are currently available. NEVER recommend unrelated categories like biryani or dosa.',
              items: [],
            };
          }

          const sortMode: RecommendationSortMode = args.sort_mode ?? 'balanced';
          const ranked = rankDishCandidates(
            exactPool,
            {
              ...(effectiveMaxPrice !== undefined ? { maxPriceInr: effectiveMaxPrice } : {}),
              ...(effectiveMaxEta !== undefined ? { maxEtaMinutes: effectiveMaxEta } : {}),
              ...(effectiveMinSpice !== undefined ? { preferredMinSpice: effectiveMinSpice } : {}),
              ...(effectiveMaxSpice !== undefined ? { preferredMaxSpice: effectiveMaxSpice } : {}),
              mealPeriod: mealContext.period,
              explicitDishRequested: Boolean(effectiveDishQuery || requestedCategory),
              sortMode,
              preferRestaurantDiversity: true,
            },
            6,
            effectiveDishQuery && !requestedCategory ? poolCandidates : undefined,
          );

          const fallbackRecs =
            effectiveMaxEta === undefined && effectiveMaxPrice === undefined
              ? ranked.relaxedAlternatives
              : [];
          // Two-choice decision engine: 1 clear Best match + up to 1 meaningful Smart alternative.
          const recs = selectTwoChoiceRecommendations(
            ranked.exactMatches.length > 0 ? ranked.exactMatches : fallbackRecs,
            {
              preferredMaxSpice: effectiveMaxSpice,
              preferredMinSpice: effectiveMinSpice,
            },
          );
          const uniqueRestCount = new Set(recs.map((r) => r.restaurant_id)).size;

          if (recs.length > 0) {
            state.recommendations = recs;
            emit({ type: 'recommendations', items: recs });
          }

          recordEnd(
            meta,
            'discover_dishes',
            true,
            `Found ${recs.length} dish(es) across ${uniqueRestCount} restaurant(s).`,
          );

          return {
            dish_count: recs.length,
            restaurant_count: uniqueRestCount,
            evaluated_restaurants: targetRestaurants.length,
            meal_context: mealContext.period,
            sort_mode: sortMode,
            blocking_reasons: ranked.blockingReasons,
            ...(recs.length === 0
              ? {
                  stop_hint:
                    'No matching dishes found with these constraints. Respond honestly and suggest broadening cuisine, budget, or ETA — do not loop more than once.',
                }
              : {}),
            items: recs.map((r) => ({
              rank: r.rank,
              id: r.dish_id,
              name: r.dish_name,
              restaurant: r.restaurant_name,
              price: r.price_inr,
              eta: r.estimated_eta_minutes,
              rating: r.rating,
              ...(r.is_highest_rated ? { is_highest_rated: true } : {}),
              ...(r.is_fastest ? { is_fastest: true } : {}),
              ...(r.is_cheapest ? { is_cheapest: true } : {}),
              ...(r.meal_match ? { meal_match: true } : {}),
              ...(r.is_best_pick ? { is_best_pick: true } : {}),
              ...(r.alternative_label ? { alternative_label: r.alternative_label } : {}),
              ...(r.is_alternative ? { is_alternative: true, alt_reason: r.reason } : {}),
            })),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Dish discovery failed.';
          recordEnd(meta, 'discover_dishes', false, msg, 'DISCOVERY_FAILED');
          return { error: 'DISCOVERY_FAILED', message: msg };
        }
      },
    });
  }

  // Authoritative order history & active-order resolution (keeps /mcp at exact 8 mandatory tools).
  if (toolScope === 'full' || toolScope === 'order') {
    toolSet.list_orders = tool({
      description: 'List authenticated user orders from PostgreSQL (active, delivered, cancelled).',
      inputSchema: z.object({
        active_only: z.boolean().optional(),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: async ({ active_only, limit }) => {
        const meta = recordStart('list_orders', { active_only, limit });
        try {
          const all = await listOrders(adminClient, userId, now(), lifecycleOptions);
          const filtered = active_only ? all.filter((o) => isActiveOrderStatus(o.status)) : all;
          const sliced = filtered.slice(0, limit ?? 10);
          state.ordersSeen = sliced;
          if (sliced.length > 0) {
            emit({ type: 'order_list', orders: sliced });
          }
          recordEnd(meta, 'list_orders', true, `Found ${sliced.length} order(s).`);
          return {
            count: sliced.length,
            orders: sliced.map((o) => ({
              id: o.id,
              status: o.status,
              restaurant: o.restaurant_name ?? o.restaurant_id,
              total: o.total_inr,
              eta: o.estimated_delivery_minutes,
              cancellable: o.status === 'PLACED' || o.status === 'ACCEPTED',
              items: o.items.map((i) => `${i.dish_name_snapshot} x${i.quantity}`),
              created_at: o.created_at,
            })),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Could not fetch orders.';
          recordEnd(meta, 'list_orders', false, msg, 'ORDER_LIST_FAILED');
          return { error: 'ORDER_LIST_FAILED', message: msg };
        }
      },
    });

    toolSet.reorder_last_order = tool({
      description:
        'Re-add items from a previous order into the cart, revalidating LIVE price, availability, diet, and allergens. Does NOT place the order.',
      inputSchema: z.object({
        order_id: z.string().uuid().optional(),
      }),
      execute: async ({ order_id }) => {
        state.hasMutatedState = true;
        const meta = recordStart('reorder_last_order', { order_id });
        try {
          const all = await listOrders(adminClient, userId, now(), lifecycleOptions);
          const target = order_id ? all.find((o) => o.id === order_id) : all[0];
          if (!target) {
            recordEnd(
              meta,
              'reorder_last_order',
              false,
              'No matching previous order found.',
              'ORDER_NOT_FOUND',
            );
            return { error: 'ORDER_NOT_FOUND', message: 'No matching previous order found.' };
          }
          if (target.items.length === 0) {
            recordEnd(
              meta,
              'reorder_last_order',
              false,
              'Previous order has no items.',
              'EMPTY_ORDER',
            );
            return { error: 'EMPTY_ORDER', message: 'Previous order has no items to reorder.' };
          }

          let latestCart: CartDto | null = null;
          const skipped: Array<{ dish_id: string; reason: string }> = [];
          for (const item of target.items) {
            try {
              latestCart = await addCartItem(
                adminClient,
                userId,
                { dish_id: item.dish_id, quantity: item.quantity },
                now(),
              );
            } catch (itemErr) {
              skipped.push({
                dish_id: item.dish_id,
                reason: itemErr instanceof Error ? itemErr.message : 'Unavailable or restricted.',
              });
            }
          }

          if (latestCart) {
            state.lastCart = latestCart;
            state.pendingApproval = null;
            emit({ type: 'cart_updated', cart: latestCart });
          }

          const ok = latestCart !== null;
          recordEnd(
            meta,
            'reorder_last_order',
            ok,
            ok
              ? `Re-added items from ${target.restaurant_name ?? target.restaurant_id} (live total ₹${latestCart!.total_inr}).`
              : 'Could not reorder any items due to availability or safety checks.',
            ok ? undefined : 'REORDER_FAILED',
          );
          return {
            source_order_id: target.id,
            revalidated_total_inr: latestCart?.total_inr ?? 0,
            item_count: latestCart?.item_count ?? 0,
            skipped,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Could not reorder previous meal.';
          recordEnd(meta, 'reorder_last_order', false, msg, 'REORDER_FAILED');
          return { error: 'REORDER_FAILED', message: msg };
        }
      },
    });
  }

  // Cart-editing orchestration helpers (reuse shared cartService directly).
  if (toolScope === 'full' || toolScope === 'cart') {
    toolSet.update_cart_item = tool({
      description:
        'SETS absolute quantity (1..50) of a dish already in cart. ALWAYS use for "make it N", "change quantity to N", "actually just 1".',
      inputSchema: z.object({
        dish_id: z.string().regex(/^D\d{4,}$/),
        quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY),
      }),
      execute: async ({ dish_id, quantity }) => {
        state.hasMutatedState = true;
        const meta = recordStart('update_cart_item', { dish_id, quantity });
        try {
          const cart = await updateCartItemQty(adminClient, userId, dish_id, { quantity }, now());
          state.lastCart = cart;
          state.pendingApproval = null;
          emit({ type: 'cart_updated', cart });
          recordEnd(
            meta,
            'update_cart_item',
            true,
            `Cart updated (${cart.item_count} item(s), ₹${cart.total_inr}).`,
          );
          return { cart_id: cart.cart_id, item_count: cart.item_count, total_inr: cart.total_inr };
        } catch (err) {
          const code =
            typeof err === 'object' && err !== null && 'code' in err
              ? String((err as { code?: unknown }).code ?? 'CART_UPDATE_FAILED')
              : 'CART_UPDATE_FAILED';
          const message = err instanceof Error ? err.message : 'Could not update cart item.';
          recordEnd(meta, 'update_cart_item', false, message, code);
          return { error: code, message };
        }
      },
    });

    toolSet.remove_from_cart = tool({
      description: 'Remove a dish from the cart.',
      inputSchema: z.object({
        dish_id: z.string().regex(/^D\d{4,}$/),
      }),
      execute: async ({ dish_id }) => {
        state.hasMutatedState = true;
        const meta = recordStart('remove_from_cart', { dish_id });
        try {
          const cart = await removeCartItem(adminClient, userId, dish_id, now());
          state.lastCart = cart;
          state.pendingApproval = null;
          emit({ type: 'cart_updated', cart });
          recordEnd(
            meta,
            'remove_from_cart',
            true,
            `Removed ${dish_id}. Cart has ${cart.item_count} item(s).`,
          );
          return { cart_id: cart.cart_id, item_count: cart.item_count, total_inr: cart.total_inr };
        } catch (err) {
          const code =
            typeof err === 'object' && err !== null && 'code' in err
              ? String((err as { code?: unknown }).code ?? 'CART_REMOVE_FAILED')
              : 'CART_REMOVE_FAILED';
          const message = err instanceof Error ? err.message : 'Could not remove cart item.';
          recordEnd(meta, 'remove_from_cart', false, message, code);
          return { error: code, message };
        }
      },
    });

    toolSet.clear_cart = tool({
      description: 'Clear active cart. Requires confirm_clear: true after explicit user consent.',
      inputSchema: z.object({
        confirm_clear: z.literal(true),
      }),
      execute: async () => {
        state.hasMutatedState = true;
        const meta = recordStart('clear_cart', { confirm_clear: true });
        try {
          const cart = await clearCart(adminClient, userId);
          state.lastCart = cart;
          state.pendingApproval = null;
          emit({ type: 'cart_updated', cart });
          recordEnd(meta, 'clear_cart', true, 'Cart cleared.');
          return { cleared: true, item_count: 0, total_inr: 0 };
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Could not clear cart.';
          recordEnd(meta, 'clear_cart', false, message, 'CART_CLEAR_FAILED');
          return { error: 'CART_CLEAR_FAILED', message };
        }
      },
    });
  }

  return toolSet;
}
