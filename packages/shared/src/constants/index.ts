export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Chennai',
  'Delhi',
  'Hyderabad',
  'Mumbai',
  'Pune',
] as const;

export const USER_DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;

// Dataset dishes.json uses "egg" rather than "eggetarian" and represents Jain eligibility via jain_friendly.
export const DISH_VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;

export const KNOWN_ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

export const CUISINES = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;

export const MCP_ENDPOINT_PATH = '/mcp' as const;

export const MCP_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;

export const API_PATHS = {
  health: '/health',
  ready: '/ready',
  status: '/api/v1/status',
  evalToken: '/api/eval/token',
  mcp: MCP_ENDPOINT_PATH,
} as const;

export const DEFAULT_CONFIRMATION_TTL_SECONDS = 300;
export const DEFAULT_HIGH_VALUE_ORDER_THRESHOLD_INR = 2000;
