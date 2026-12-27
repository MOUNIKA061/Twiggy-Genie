import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from '../components/ProtectedRoute.js';
import { AppLayout } from '../layouts/AppLayout.js';
import { HomePage } from '../pages/HomePage.js';

// Route-level code splitting keeps the initial landing bundle lean while preserving
// instant navigation, auth guards, and /genie/:chatId restoration.
const AuthCallbackPage = lazy(() =>
  import('../pages/AuthCallbackPage.js').then((m) => ({ default: m.AuthCallbackPage })),
);
const DevelopersPage = lazy(() =>
  import('../pages/DevelopersPage.js').then((m) => ({ default: m.DevelopersPage })),
);
const ForgotPasswordPage = lazy(() =>
  import('../pages/ForgotPasswordPage.js').then((m) => ({ default: m.ForgotPasswordPage })),
);
const GeniePage = lazy(() =>
  import('../pages/GeniePage.js').then((m) => ({ default: m.GeniePage })),
);
const LoginPage = lazy(() =>
  import('../pages/LoginPage.js').then((m) => ({ default: m.LoginPage })),
);
const OnboardingPage = lazy(() =>
  import('../pages/OnboardingPage.js').then((m) => ({ default: m.OnboardingPage })),
);
const OrderDetailPage = lazy(() =>
  import('../pages/OrderDetailPage.js').then((m) => ({ default: m.OrderDetailPage })),
);
const OrdersPage = lazy(() =>
  import('../pages/OrdersPage.js').then((m) => ({ default: m.OrdersPage })),
);
const PlaceholderPage = lazy(() =>
  import('../pages/PlaceholderPage.js').then((m) => ({ default: m.PlaceholderPage })),
);
const ProfilePage = lazy(() =>
  import('../pages/ProfilePage.js').then((m) => ({ default: m.ProfilePage })),
);
const ResetPasswordPage = lazy(() =>
  import('../pages/ResetPasswordPage.js').then((m) => ({ default: m.ResetPasswordPage })),
);
const RestaurantMenuPage = lazy(() =>
  import('../pages/RestaurantMenuPage.js').then((m) => ({ default: m.RestaurantMenuPage })),
);
const RestaurantsPage = lazy(() =>
  import('../pages/RestaurantsPage.js').then((m) => ({ default: m.RestaurantsPage })),
);
const SignupPage = lazy(() =>
  import('../pages/SignupPage.js').then((m) => ({ default: m.SignupPage })),
);

function RouteLoadingFallback() {
  return (
    <div className="mx-auto max-w-4xl space-y-3 py-8" aria-busy="true" aria-label="Loading page">
      <div className="h-7 w-48 animate-pulse rounded-lg bg-stone-200 motion-reduce:animate-none" />
      <div className="h-32 animate-pulse rounded-2xl bg-stone-100 motion-reduce:animate-none" />
    </div>
  );
}

export function AppRoutes() {
  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <Routes>
        <Route element={<AppLayout />}>
          {/* Public routes */}
          <Route index element={<HomePage />} />
          <Route path="login" element={<LoginPage />} />
          <Route path="signup" element={<SignupPage />} />
          <Route path="auth/callback" element={<AuthCallbackPage />} />
          <Route path="forgot-password" element={<ForgotPasswordPage />} />
          <Route path="reset-password" element={<ResetPasswordPage />} />

          {/* Public catalogue browsing */}
          <Route path="restaurants" element={<RestaurantsPage />} />
          <Route path="restaurants/:id" element={<RestaurantMenuPage />} />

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
                <GeniePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="genie/live"
            element={
              <ProtectedRoute>
                <GeniePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="genie/live/:chatId"
            element={
              <ProtectedRoute>
                <GeniePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="genie/:chatId"
            element={
              <ProtectedRoute>
                <GeniePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="orders"
            element={
              <ProtectedRoute>
                <OrdersPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="orders/:orderId"
            element={
              <ProtectedRoute>
                <OrderDetailPage />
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
    </Suspense>
  );
}
