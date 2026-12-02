import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './i18n/index.js';
import { initFrontendSentry } from './utils/sentry.js';
import { initPostHogClient } from './utils/posthog.js';
import App from './App.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import './index.css';

// Initialize Sentry & PostHog (privacy-safe opt-in) before rendering React tree
initFrontendSentry();
initPostHogClient();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary scope="root">
      <App />
    </ErrorBoundary>
  </StrictMode>
);
