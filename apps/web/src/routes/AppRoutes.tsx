import { Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from '../components/ProtectedRoute.js';
import { AppLayout } from '../layouts/AppLayout.js';
import { DevelopersPage } from '../pages/DevelopersPage.js';
import { ForgotPasswordPage } from '../pages/ForgotPasswordPage.js';
import { HomePage } from '../pages/HomePage.js';
import { LoginPage } from '../pages/LoginPage.js';
import { OnboardingPage } from '../pages/OnboardingPage.js';
import { PlaceholderPage } from '../pages/PlaceholderPage.js';
import { ProfilePage } from '../pages/ProfilePage.js';
import { ResetPasswordPage } from '../pages/ResetPasswordPage.js';
import { SignupPage } from '../pages/SignupPage.js';

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        {/* Public routes */}
        <Route index element={<HomePage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="signup" element={<SignupPage />} />
        <Route path="forgot-password" element={<ForgotPasswordPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />

        {/* Authenticated route (allows incomplete profile) */}
        <Route
          path="onboarding"
          element={
            <ProtectedRoute allowIncompleteProfile>
              <OnboardingPage />
            </ProtectedRoute>
          }
        />

        {/* Authenticated routes */}
        <Route
          path="profile"
          element={
            <ProtectedRoute allowIncompleteProfile>
              <ProfilePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="developers"
          element={
            <ProtectedRoute>
              <DevelopersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="genie"
          element={
            <ProtectedRoute>
              <PlaceholderPage
                title="Twiggy Genie Assistant"
                route="/genie"
                phase="Planned · Phase 5 (MCP & Agent)"
                description="Streaming conversational food ordering powered by Gemini and the Twiggy MCP server with explicit confirmation before placing orders."
              />
            </ProtectedRoute>
          }
        />
        <Route
          path="genie/:chatId"
          element={
            <ProtectedRoute>
              <PlaceholderPage
                title="Genie Conversation"
                route="/genie/:chatId"
                phase="Planned · Phase 5 (MCP & Agent)"
                description="Persistent multi-turn conversation view with visible tool calls and live cart previews."
              />
            </ProtectedRoute>
          }
        />
        <Route
          path="orders"
          element={
            <ProtectedRoute>
              <PlaceholderPage
                title="Your Orders"
                route="/orders"
                phase="Planned · Phase 4 (Commerce API)"
                description="Order history and active delivery tracking backed by transactional PostgreSQL tables."
              />
            </ProtectedRoute>
          }
        />
        <Route
          path="orders/:orderId"
          element={
            <ProtectedRoute>
              <PlaceholderPage
                title="Order Details"
                route="/orders/:orderId"
                phase="Planned · Phase 4 (Commerce API)"
                description="Live order status simulation, item breakdown, and cancellation controls."
              />
            </ProtectedRoute>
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
