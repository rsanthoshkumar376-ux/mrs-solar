import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import ProtectedRoute from './components/ProtectedRoute.jsx';
import Layout from './components/Layout.jsx';
import AnalyticsConsentBanner from './components/AnalyticsConsentBanner.jsx';
import { MotionPage, SolarLoadingState } from './components/MotionPrimitives.jsx';
import { refreshFeatureFlags, trackPageNavigation } from './utils/posthog.js';

// Pages
import Login from './pages/Login.jsx';

// Admin Portal (Lazy loaded for fast cold start and small initial bundle)
const AdminDashboard = React.lazy(() => import('./pages/admin/AdminDashboard.jsx'));
const LeadManager = React.lazy(() => import('./pages/admin/LeadManager.jsx'));
const CustomerManager = React.lazy(() => import('./pages/admin/CustomerManager.jsx'));
const CustomerDetails = React.lazy(() => import('./pages/admin/CustomerDetails.jsx'));
const AuditLogs = React.lazy(() => import('./pages/admin/AuditLogs.jsx'));
const BackupRestore = React.lazy(() => import('./pages/admin/BackupRestore.jsx'));
const EmailSettings = React.lazy(() => import('./pages/admin/EmailSettings.jsx'));
const UpiSettings = React.lazy(() => import('./pages/admin/UpiSettings.jsx'));
const Settings = React.lazy(() => import('./pages/admin/Settings.jsx'));

// Multi-Role Workforce & Operations (MRS SOLAR v4.0)
const EmployeeManager = React.lazy(() => import('./pages/admin/EmployeeManager.jsx'));
const TargetManager = React.lazy(() => import('./pages/admin/TargetManager.jsx'));
const TaskManager = React.lazy(() => import('./pages/admin/TaskManager.jsx'));
const SolarProjectManager = React.lazy(() => import('./pages/admin/SolarProjectManager.jsx'));
const AttendanceManager = React.lazy(() => import('./pages/admin/AttendanceManager.jsx'));
const WorkforceReports = React.lazy(() => import('./pages/admin/WorkforceReports.jsx'));
const AiDashboard = React.lazy(() => import('./pages/admin/AiDashboard.jsx'));
const AiVisionDashboard = React.lazy(() => import('./pages/admin/AiVisionDashboard.jsx'));
const SecurityPasswords = React.lazy(() => import('./pages/admin/SecurityPasswords.jsx'));
const AnalyticsDashboard = React.lazy(() => import('./pages/admin/AnalyticsDashboard.jsx'));
const OperationsMapPage = React.lazy(() => import('./pages/admin/OperationsMapPage.jsx'));
const ExcelReportsPage = React.lazy(() => import('./pages/admin/ExcelReportsPage.jsx'));
const OwnerSalaryPerformanceControl = React.lazy(() => import('./components/OwnerSalaryPerformanceControl.jsx'));
const WorkerRecruitmentPanel = React.lazy(() => import('./components/WorkerRecruitmentPanel.jsx'));
const WorkerApplicationModal = React.lazy(() => import('./components/WorkerApplicationModal.jsx'));

// Universal Change Password Page (All Authenticated Roles)
const ChangePassword = React.lazy(() => import('./pages/ChangePassword.jsx'));

// Manager & Worker Dedicated Portals
const ManagerDashboard = React.lazy(() => import('./pages/manager/ManagerDashboard.jsx'));
const WorkerDashboard = React.lazy(() => import('./pages/worker/WorkerDashboard.jsx'));

// Customer Portal (Lazy loaded)
const CustomerDashboard = React.lazy(() => import('./pages/customer/CustomerDashboard.jsx'));
const EmiHistory = React.lazy(() => import('./pages/customer/EmiHistory.jsx'));

// Referral & New Customer Standalone Portal
const ReferralPortal = React.lazy(() => import('./pages/ReferralPortal.jsx'));

// Public Account Activation & Forgot Password
const ActivateAccount = React.lazy(() => import('./pages/ActivateAccount.jsx'));
const ForgotPassword = React.lazy(() => import('./pages/ForgotPassword.jsx'));

function PageFallback() {
  return <SolarLoadingState label="Loading portal view..." className="min-h-[60vh]" />;
}

function PublicRouteTransition({ pageKey, children }) {
  return <MotionPage pageKey={pageKey}>{children}</MotionPage>;
}

function PostHogRouteTracker() {
  const location = useLocation();
  const { user } = useAuth();

  React.useEffect(() => {
    refreshFeatureFlags();
  }, [user?.role]);

  React.useEffect(() => {
    trackPageNavigation(location.pathname, location.search, user?.role);
  }, [location.pathname, location.search, user?.role]);

  return null;
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <AuthProvider>
          <PostHogRouteTracker />
          <AnalyticsConsentBanner />
          <React.Suspense fallback={<PageFallback />}>
            <Routes>
              {/* Public Routes */}
              <Route path="/login" element={<PublicRouteTransition pageKey="login"><Login /></PublicRouteTransition>} />
              <Route path="/activate" element={<PublicRouteTransition pageKey="activate"><ActivateAccount /></PublicRouteTransition>} />
              <Route path="/activate-account" element={<PublicRouteTransition pageKey="activate-account"><ActivateAccount /></PublicRouteTransition>} />
              <Route path="/forgot-password" element={<PublicRouteTransition pageKey="forgot-password"><ForgotPassword /></PublicRouteTransition>} />
              <Route path="/referral" element={<PublicRouteTransition pageKey="referral"><ReferralPortal /></PublicRouteTransition>} />
              <Route path="/refer" element={<PublicRouteTransition pageKey="refer"><ReferralPortal /></PublicRouteTransition>} />
              <Route path="/join" element={<PublicRouteTransition pageKey="join"><ReferralPortal /></PublicRouteTransition>} />
              <Route path="/apply-worker" element={<PublicRouteTransition pageKey="apply-worker"><WorkerApplicationModal standalone initialMode="apply" /></PublicRouteTransition>} />

          {/* Owner/Admin Portal Routes */}
          <Route
            path="/admin"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <AdminDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/leads"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <LeadManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/customers"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <CustomerManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/customers/:id"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <CustomerDetails />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/emis"
            element={<Navigate to="/admin/customers" replace />}
          />
          <Route
            path="/admin/settings"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <Settings />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/audits"
            element={<Navigate to="/admin/settings?tab=audits" replace />}
          />
          <Route
            path="/admin/backup"
            element={<Navigate to="/admin/settings?tab=backup" replace />}
          />
          <Route
            path="/admin/email-settings"
            element={<Navigate to="/admin/settings?tab=email" replace />}
          />
          <Route
            path="/admin/upi-settings"
            element={<Navigate to="/admin/settings?tab=upi" replace />}
          />

          {/* Owner Workforce & Target Operations Routes */}
          <Route
            path="/admin/employees"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <EmployeeManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/teams"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <EmployeeManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/targets"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <TargetManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/salary-performance"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <OwnerSalaryPerformanceControl />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/recruitment"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <WorkerRecruitmentPanel />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/tasks"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <TaskManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/projects"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <SolarProjectManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/installations"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <SolarProjectManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/attendance"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <AttendanceManager />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/reports"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <WorkforceReports />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/ai-dashboard"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <AiDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/ai-vision"
            element={
              <ProtectedRoute allowedRoles={['admin', 'manager']}>
                <Layout>
                  <AiVisionDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/security-passwords"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <SecurityPasswords />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/analytics"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <AnalyticsDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/map"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <OperationsMapPage />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/excel-reports"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <Layout>
                  <ExcelReportsPage />
                </Layout>
              </ProtectedRoute>
            }
          />

          {/* Team Manager Dedicated Portal Routes */}
          <Route
            path="/manager"
            element={
              <ProtectedRoute allowedRoles={['manager', 'admin']}>
                <Layout>
                  <ManagerDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/manager/*"
            element={
              <ProtectedRoute allowedRoles={['manager', 'admin']}>
                <Layout>
                  <ManagerDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />

          {/* Field Worker Dedicated Portal Routes */}
          <Route
            path="/worker"
            element={
              <ProtectedRoute allowedRoles={['worker', 'manager', 'admin']}>
                <Layout>
                  <WorkerDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/worker/*"
            element={
              <ProtectedRoute allowedRoles={['worker', 'manager', 'admin']}>
                <Layout>
                  <WorkerDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />

          {/* Customer Portal Routes */}
          <Route
            path="/customer"
            element={
              <ProtectedRoute allowedRoles={['customer']}>
                <Layout>
                  <CustomerDashboard />
                </Layout>
              </ProtectedRoute>
            }
          />
          <Route
            path="/customer/payments"
            element={
              <ProtectedRoute allowedRoles={['customer']}>
                <Layout>
                  <EmiHistory />
                </Layout>
              </ProtectedRoute>
            }
          />

          {/* Universal Change Password Route (All 4 Authenticated Roles) */}
          <Route
            path="/change-password"
            element={
              <ProtectedRoute allowedRoles={['admin', 'manager', 'worker', 'customer']}>
                <Layout>
                  <ChangePassword />
                </Layout>
              </ProtectedRoute>
            }
          />

          {/* Fallback Catch */}
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </React.Suspense>
      </AuthProvider>
    </BrowserRouter>
    </MotionConfig>
  );
}
