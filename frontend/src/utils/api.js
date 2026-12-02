import axios from 'axios';
import { captureApiError, trackFrontendFailedLogin } from './sentry.js';

// Auto-detect origin so API calls automatically match current host & port (laptop, mobile, or cloud)
const API_BASE_URL = `${window.location.origin}/api`;

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 20000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request Interceptor: Attach JWT Token & Privacy Analytics Consent Preference
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('mrs_solar_token');
    if (token) {
      config.headers['Authorization'] = `Bearer ${token}`;
    }
    const savedConsent = localStorage.getItem('mrs_solar_analytics_consent');
    const privacySignal =
      typeof navigator !== 'undefined' &&
      (navigator.globalPrivacyControl === true || navigator.doNotTrack === '1' || window.doNotTrack === '1');
    const consentHeader = savedConsent === 'granted' ? 'granted' : (savedConsent === 'denied' || privacySignal ? 'denied' : 'pending');
    config.headers['X-Analytics-Consent'] = consentHeader;
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response Interceptor: Catch auth errors, auto-retry cold starts, and report sanitized API diagnostics to Sentry
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const { config, response } = error;
    const isLoginRequest = Boolean(config?.url && config.url.includes('/auth/login'));

    if (response && response.status === 401) {
      // Track failed login attempt without capturing passwords or customer PII
      if (isLoginRequest) {
        trackFrontendFailedLogin({
          status: 401,
          reason: response.data?.code || 'invalid_credentials',
          code: response.data?.code || 'AUTH_401'
        });
      } else {
        // Do not trigger 'auth-expired' on login attempts — show the real credential error instead
        localStorage.removeItem('mrs_solar_token');
        localStorage.removeItem('mrs_solar_user');
        window.dispatchEvent(new Event('auth-expired'));
      }
      return Promise.reject(error);
    }

    // Auto-retry network errors or 502/503/504 gateway timeouts (up to 3 retries)
    if (config && (!response || (response.status >= 500 && response.status <= 504))) {
      config.__retryCount = config.__retryCount || 0;
      if (config.__retryCount < 3) {
        config.__retryCount += 1;
        const delay = config.__retryCount * 1500;
        await new Promise((resolve) => setTimeout(resolve, delay));
        return api(config);
      }
    }

    // Track failed login caused by Turnstile rejection / inactive account / server error
    if (isLoginRequest && response && response.status >= 400) {
      trackFrontendFailedLogin({
        status: response.status,
        reason: response.data?.code || (response.status === 403 ? 'forbidden_or_turnstile' : 'login_request_error'),
        code: response.data?.code || `HTTP_${response.status}`
      });
    }

    // Normalize Zod backend VALIDATION_ERROR responses into clear multi-field user messages
    if (
      response &&
      response.status === 400 &&
      response.data?.code === 'VALIDATION_ERROR' &&
      Array.isArray(response.data?.errors) &&
      response.data.errors.length > 0
    ) {
      error.validationErrors = response.data.errors;
      const messages = response.data.errors
        .map((item) => item?.message)
        .filter(Boolean);
      const uniqueMessages = [...new Set(messages)];
      if (uniqueMessages.length > 1) {
        const preview = uniqueMessages.slice(0, 3).join(' • ');
        const remainder = uniqueMessages.length - 3;
        response.data.message = remainder > 0 ? `${preview} (+${remainder} more)` : preview;
      } else if (uniqueMessages.length === 1) {
        response.data.message = uniqueMessages[0];
      }
    }

    // Report final network failures, 5xx errors, and unexpected 403/404 API faults to Sentry
    const status = response?.status || 0;
    if (!response || status >= 500 || (status === 403 && !isLoginRequest) || status === 404) {
      captureApiError(error, {
        endpoint: config?.url || 'unknown',
        method: config?.method || 'GET',
        status,
        code: response?.data?.code || error.code,
        retryCount: config?.__retryCount || 0
      });
    }

    return Promise.reject(error);
  }
);

export function extractValidationError(error, fallback = 'Please check the highlighted input values and try again.') {
  const data = error?.response?.data;
  if (data?.message) return data.message;
  if (Array.isArray(data?.errors) && data.errors.length > 0) {
    return data.errors.map((e) => e.message).filter(Boolean).join(' • ') || fallback;
  }
  return error?.message || fallback;
}

export default api;
export { API_BASE_URL };
