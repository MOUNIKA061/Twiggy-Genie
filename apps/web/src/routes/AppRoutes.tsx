import { Route, Routes } from 'react-router-dom';
import { AppLayout } from '../layouts/AppLayout.js';
import { HomePage } from '../pages/HomePage.js';
import { PlaceholderPage } from '../pages/PlaceholderPage.js';

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<HomePage />} />
        <Route
          path="login"
          element={
            <PlaceholderPage
              title="Sign in"
              route="/login"
              phase="Planned · Phase 3 (Auth)"
              description="Supabase Auth sign-in will be implemented in a later phase. No fake login flow is enabled."
            />
          }
        />
        <Route
          path="signup"
          element={
            <PlaceholderPage
              title="Create account"
              route="/signup"
              phase="Planned · Phase 3 (Auth)"
              description="Account registration backed by Supabase Auth will be implemented in a later phase."
            />
          }
        />
        <Route
          path="onboarding"
          element={
            <PlaceholderPage
              title="Dietary profile onboarding"
              route="/onboarding"
              phase="Planned · Phase 3 (Auth & Profile)"
              description="City, diet (veg, jain, eggetarian, nonveg), and allergen preferences will be stored securely in PostgreSQL with Row-Level Security."
            />
          }
        />
        <Route
          path="genie"
          element={
            <PlaceholderPage
              title="Twiggy Genie Assistant"
              route="/genie"
              phase="Planned · Phase 5 (MCP & Agent)"
              description="Streaming conversational food ordering powered by Gemini and the Twiggy MCP server with explicit confirmation before placing orders."
            />
          }
        />
        <Route
          path="genie/:chatId"
          element={
            <PlaceholderPage
              title="Genie Conversation"
              route="/genie/:chatId"
              phase="Planned · Phase 5 (MCP & Agent)"
              description="Persistent multi-turn conversation view with visible tool calls and live cart previews."
            />
          }
        />
        <Route
          path="orders"
          element={
            <PlaceholderPage
              title="Your Orders"
              route="/orders"
              phase="Planned · Phase 4 (Commerce API)"
              description="Order history and active delivery tracking backed by transactional PostgreSQL tables."
            />
          }
        />
        <Route
          path="orders/:orderId"
          element={
            <PlaceholderPage
              title="Order Details"
              route="/orders/:orderId"
              phase="Planned · Phase 4 (Commerce API)"
              description="Live order status simulation, item breakdown, and cancellation controls."
            />
          }
        />
        <Route
          path="profile"
          element={
            <PlaceholderPage
              title="Profile & Safety Preferences"
              route="/profile"
              phase="Planned · Phase 3 (Auth & Profile)"
              description="Manage your default city, dietary rules, and allergen blocklist enforced deterministically on the backend."
            />
          }
        />
        <Route
          path="developers"
          element={
            <PlaceholderPage
              title="Developers & MCP Contract"
              route="/developers"
              phase="Planned · Phase 5 (MCP Server)"
              description="Documentation and token management for the authenticated remote Streamable HTTP MCP endpoint (/mcp) and evaluation endpoint (/api/eval/token)."
            />
          }
        />
        <Route
          path="*"
          element={
            <PlaceholderPage
              title="Page not found"
              route="*"
              phase="404"
              description="The requested route does not exist in Twiggy Genie."
            />
          }
        />
      </Route>
    </Routes>
  );
}
