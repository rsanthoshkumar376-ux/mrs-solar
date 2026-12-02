import * as Sentry from '@sentry/node';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  classifyLoginIdentifier,
  sanitizeData,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
  sanitizeString,
  sanitizeUrl
} from './utils/sentryScrubber.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config();

let globalHandlersRegistered = false;

export function getSentryEnvironment() {
  const explicit = process.env.SENTRY_ENVIRONMENT?.trim();
  if (explicit) return explicit;
  return process.env.NODE_ENV === 'production' ? 'production' : 'development';
}

export function createBackendSentryOptions(overrides = {}) {
  const environment = overrides.environment || getSentryEnvironment();
  const dsn = overrides.dsn !== undefined ? overrides.dsn : (process.env.SENTRY_DSN || '').trim();

  return {
    dsn: dsn || undefined,
    enabled: overrides.enabled !== undefined ? overrides.enabled : Boolean(dsn),
    environment,
    release:
      overrides.release ||
      process.env.SENTRY_RELEASE ||
      process.env.RENDER_GIT_COMMIT ||
      process.env.VERCEL_GIT_COMMIT_SHA ||
      'mrs-solar-backend@1.0.0',
    sendDefaultPii: false,
    tracesSampleRate:
      overrides.tracesSampleRate !== undefined
        ? overrides.tracesSampleRate
        : environment === 'production'
          ? 0.1
          : 0.25,
    initialScope: {
      tags: {
        app: 'mrs-solar',
        service: 'mrs-solar-backend',
        environment
      }
    },
    beforeSend(event, hint) {
      const originalErr = hint?.originalException;
      const derivedStatus =
        event.tags?.['http.status_code'] ||
        originalErr?.status ||
        originalErr?.statusCode ||
        (event.contexts?.api || event.request?.url ? 500 : undefined);

      if (derivedStatus !== undefined && event.exception) {
        event.tags = {
          ...(event.tags || {}),
          'http.status_code': String(derivedStatus)
        };
        if (event.contexts?.api) {
          event.contexts.api = {
            ...event.contexts.api,
            http_status: Number(derivedStatus)
          };
        }
      }

      if (event.request?.url && !event.tags?.['api.endpoint']) {
        const cleanEndpoint = sanitizeUrl(event.request.url);
        event.tags = { ...(event.tags || {}), 'api.endpoint': cleanEndpoint };
      }

      return sanitizeSentryEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return sanitizeSentryBreadcrumb(breadcrumb);
    },
    ...overrides
  };
}

export function initBackendSentry(overrides = {}) {
  const options = createBackendSentryOptions(overrides);
  Sentry.init(options);

  if (!globalHandlersRegistered) {
    globalHandlersRegistered = true;

    process.on('unhandledRejection', (reason) => {
      const error = reason instanceof Error ? reason : new Error(sanitizeString(String(reason || 'Unhandled Rejection')));
      captureBackendException(error, {
        tags: { mechanism: 'unhandledRejection' },
        extra: { type: 'process_unhandled_rejection' }
      });
      console.error('[Process unhandledRejection]:', sanitizeString(error.message));
    });

    process.on('uncaughtExceptionMonitor', (error, origin) => {
      captureBackendException(error, {
        tags: { mechanism: 'uncaughtException', origin: String(origin || 'uncaughtException') }
      });
      console.error('[Process uncaughtException]:', sanitizeString(error?.message || String(error)));
    });
  }

  return Sentry.isInitialized();
}

export function extractSafeRequestContext(req) {
  if (!req) return {};
  return {
    endpoint: sanitizeUrl(req.originalUrl || req.url || req.path || ''),
    routePath: req.route?.path ? sanitizeUrl(`${req.baseUrl || ''}${req.route.path}`) : undefined,
    method: req.method || 'UNKNOWN',
    requestId: req.requestId || undefined,
    userRole: req.user?.role || 'anonymous',
    turnstileVerified: Boolean(req.turnstile?.verified)
  };
}

export function captureBackendException(err, { req, status, endpoint, extra = {}, tags = {}, level = 'error' } = {}) {
  const safeReq = extractSafeRequestContext(req);
  const resolvedEndpoint = endpoint ? sanitizeUrl(endpoint) : safeReq.endpoint || 'unknown';
  const httpStatus = status || err?.status || err?.statusCode || 500;
  const errorObj = err instanceof Error ? err : new Error(sanitizeString(String(err || 'Backend error')));

  return Sentry.withScope((scope) => {
    scope.setLevel(level);
    scope.setTag('app', 'mrs-solar');
    scope.setTag('service', 'mrs-solar-backend');
    scope.setTag('environment', getSentryEnvironment());
    scope.setTag('http.method', safeReq.method || 'INTERNAL');
    scope.setTag('http.status_code', String(httpStatus));
    scope.setTag('api.endpoint', resolvedEndpoint);

    for (const [tKey, tVal] of Object.entries(tags)) {
      if (tVal !== undefined && tVal !== null) {
        scope.setTag(tKey, sanitizeString(String(tVal)));
      }
    }

    if (req?.user?.role) {
      scope.setUser({ role: String(req.user.role) });
    }

    scope.setContext('api', {
      endpoint: resolvedEndpoint,
      route: safeReq.routePath,
      method: safeReq.method,
      http_status: Number(httpStatus),
      request_id: safeReq.requestId,
      user_role: safeReq.userRole
    });

    if (extra && Object.keys(extra).length > 0) {
      scope.setExtras(sanitizeData(extra));
    }

    return Sentry.captureException(errorObj);
  });
}

export function trackFailedLoginAttempt({ req, identifier, reason, status = 401, role = 'unknown' } = {}) {
  const safeReq = extractSafeRequestContext(req);
  const { identifierType, identifierFingerprint } = classifyLoginIdentifier(identifier);
  const safeReason = sanitizeString(String(reason || 'authentication_failed'));

  return Sentry.withScope((scope) => {
    scope.setLevel('warning');
    scope.setTag('app', 'mrs-solar');
    scope.setTag('service', 'mrs-solar-backend');
    scope.setTag('environment', getSentryEnvironment());
    scope.setTag('category', 'auth');
    scope.setTag('auth.event', 'failed_login');
    scope.setTag('auth.reason', safeReason);
    scope.setTag('http.status_code', String(status));
    scope.setTag('api.endpoint', '/api/auth/login');

    scope.setContext('auth_attempt', {
      endpoint: '/api/auth/login',
      method: safeReq.method || 'POST',
      http_status: Number(status),
      failure_reason: safeReason,
      identifier_type: identifierType,
      identifier_fingerprint: identifierFingerprint,
      matched_role: role || 'unknown',
      turnstile_verified: Boolean(req?.turnstile?.verified),
      request_id: safeReq.requestId
    });

    return Sentry.captureMessage(`Failed login attempt (${safeReason})`, 'warning');
  });
}

export function setupExpressSentry(app) {
  Sentry.setupExpressErrorHandler(app);
}

// Auto-initialize immediately when imported at server/app startup
initBackendSentry();

export { Sentry, sanitizeSentryEvent, sanitizeData, sanitizeString, sanitizeUrl };
