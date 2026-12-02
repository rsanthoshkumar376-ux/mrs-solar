import * as Sentry from '@sentry/react';
import {
  isSensitiveKeyName,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
  sanitizeString,
  sanitizeUrl,
  sanitizeValue
} from './sentryScrubber.js';

export function getFrontendEnvironment() {
  const explicit = import.meta.env.VITE_SENTRY_ENVIRONMENT;
  if (explicit && String(explicit).trim()) return String(explicit).trim();
  return import.meta.env.MODE === 'production' ? 'production' : 'development';
}

export function createFrontendSentryOptions(overrides = {}) {
  const environment = overrides.environment || getFrontendEnvironment();
  const dsn = overrides.dsn !== undefined ? overrides.dsn : (import.meta.env.VITE_SENTRY_DSN || '').trim();

  return {
    dsn: dsn || undefined,
    enabled: overrides.enabled !== undefined ? overrides.enabled : Boolean(dsn),
    environment,
    release: overrides.release || import.meta.env.VITE_SENTRY_RELEASE || 'mrs-solar-frontend@1.0.0',
    sendDefaultPii: false,
    tracesSampleRate:
      overrides.tracesSampleRate !== undefined
        ? overrides.tracesSampleRate
        : environment === 'production'
          ? 0.1
          : 0.3,
    integrations: overrides.integrations || [Sentry.browserTracingIntegration()],
    initialScope: {
      tags: {
        app: 'mrs-solar',
        service: 'mrs-solar-frontend',
        environment
      }
    },
    beforeSend(event) {
      return sanitizeSentryEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return sanitizeSentryBreadcrumb(breadcrumb);
    },
    ...overrides
  };
}

export function initFrontendSentry(overrides = {}) {
  const options = createFrontendSentryOptions(overrides);
  Sentry.init(options);
  return Sentry.isInitialized();
}

export function syncSentryUserContext(user) {
  if (!user || !user.role) {
    Sentry.setUser(null);
    return;
  }
  // Only store non-PII role attribute — never email, username, customer name, or mobile
  Sentry.setUser({ role: String(user.role) });
}

export function captureFrontendCrash(error, { boundaryScope = 'root', componentStack = '', extra = {} } = {}) {
  const safeError = error instanceof Error ? error : new Error(sanitizeString(String(error || 'Frontend render error')));
  return Sentry.withScope((scope) => {
    scope.setLevel('error');
    scope.setTag('app', 'mrs-solar');
    scope.setTag('service', 'mrs-solar-frontend');
    scope.setTag('environment', getFrontendEnvironment());
    scope.setTag('error_boundary', boundaryScope);

    scope.setContext('react_boundary', {
      scope: boundaryScope,
      component_stack_preview: componentStack ? sanitizeString(String(componentStack).slice(0, 600)) : undefined
    });

    if (extra && Object.keys(extra).length > 0) {
      scope.setExtras(sanitizeValue(extra));
    }

    return Sentry.captureException(safeError);
  });
}

export function captureApiError(error, { endpoint = '', method = 'GET', status = 0, code = '', retryCount = 0 } = {}) {
  const safeEndpoint = sanitizeUrl(endpoint || error?.config?.url || 'unknown');
  const httpMethod = String(method || error?.config?.method || 'GET').toUpperCase();
  const httpStatus = Number(status || error?.response?.status || 0);
  const safeCode = code || error?.response?.data?.code || error?.code || (httpStatus === 0 ? 'NETWORK_ERROR' : 'API_ERROR');
  const syntheticError = new Error(`API ${httpMethod} ${safeEndpoint} failed (${httpStatus || safeCode})`);

  return Sentry.withScope((scope) => {
    scope.setLevel(httpStatus >= 500 || httpStatus === 0 ? 'error' : 'warning');
    scope.setTag('app', 'mrs-solar');
    scope.setTag('service', 'mrs-solar-frontend');
    scope.setTag('environment', getFrontendEnvironment());
    scope.setTag('api.endpoint', safeEndpoint);
    scope.setTag('http.method', httpMethod);
    scope.setTag('http.status_code', String(httpStatus));

    scope.setContext('api_error', {
      endpoint: safeEndpoint,
      method: httpMethod,
      http_status: httpStatus,
      error_code: sanitizeString(String(safeCode)),
      retry_count: Number(retryCount) || 0,
      online: typeof navigator !== 'undefined' ? navigator.onLine : true
    });

    return Sentry.captureException(syntheticError);
  });
}

export function trackFrontendFailedLogin({ status = 401, reason = 'login_failed', code = '' } = {}) {
  const safeReason = sanitizeString(String(reason || 'login_failed'));
  return Sentry.withScope((scope) => {
    scope.setLevel('warning');
    scope.setTag('app', 'mrs-solar');
    scope.setTag('service', 'mrs-solar-frontend');
    scope.setTag('environment', getFrontendEnvironment());
    scope.setTag('category', 'auth');
    scope.setTag('auth.event', 'failed_login');
    scope.setTag('http.status_code', String(status));
    scope.setTag('api.endpoint', '/api/auth/login');

    scope.setContext('auth_attempt', {
      endpoint: '/api/auth/login',
      method: 'POST',
      http_status: Number(status),
      failure_reason: safeReason,
      error_code: sanitizeString(String(code || '')),
      password_captured: false
    });

    return Sentry.captureMessage(`Frontend failed login attempt (${safeReason})`, 'warning');
  });
}

export {
  Sentry,
  isSensitiveKeyName,
  sanitizeSentryEvent,
  sanitizeSentryBreadcrumb,
  sanitizeValue,
  sanitizeString,
  sanitizeUrl
};
