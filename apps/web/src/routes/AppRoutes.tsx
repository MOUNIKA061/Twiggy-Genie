import { Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from '../components/ProtectedRoute.js';
import { AppLayout } from '../layouts/AppLayout.js';
import { DevelopersPage } from '../pages/DevelopersPage.js';
import { ForgotPasswordPage } from '../pages/ForgotPasswordPage.js';
import { GeniePage } from '../pages/GeniePage.js';
import { HomePage } from '../pages/HomePage.js';
import { LoginPage } from '../pages/LoginPage.js';
import { OnboardingPage } from '../pages/OnboardingPage.js';
import { OrderDetailPage } from '../pages/OrderDetailPage.js';
import { OrdersPage } from '../pages/OrdersPage.js';
import { PlaceholderPage } from '../pages/PlaceholderPage.js';
import { ProfilePage } from '../pages/ProfilePage.js';
import { ResetPasswordPage } from '../pages/ResetPasswordPage.js';
import { RestaurantMenuPage } from '../pages/RestaurantMenuPage.js';
import { RestaurantsPage } from '../pages/RestaurantsPage.js';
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
  );
}
