import posthog from 'posthog-js';
import { useState, useEffect } from 'react';
import api from './api.js';
import {
  ALLOWED_ANALYTICS_EVENTS,
  buildClientPseudonymousId,
  sanitizeAnalyticsPath,
  sanitizeAnalyticsProperties
} from './analyticsPrivacy.js';

const CONSENT_STORAGE_KEY = 'mrs_solar_analytics_consent';
const ANON_ID_STORAGE_KEY = 'mrs_solar_anon_session_id';

const DEFAULT_FLAG_MAP = {
  'solar-cloud-ai-insights': true,
  'referral-progressive-emi-waiver': true,
  'solar-cloud-offline-sync': true,
  'tneb-ai-bill-scanner': true,
  'worker-smart-proof-checklist': true
};

let posthogInitialized = false;
let currentFlagMap = { ...DEFAULT_FLAG_MAP };
const flagSubscribers = new Set();
const consentSubscribers = new Set();

export function hasPrivacySignalEnabled() {
  if (typeof navigator === 'undefined') return false;
  return (
    navigator.globalPrivacyControl === true ||
    navigator.doNotTrack === '1' ||
    navigator.doNotTrack === 'yes' ||
    (typeof window !== 'undefined' && window.doNotTrack === '1')
  );
}

export function getAnalyticsConsentStatus() {
  if (typeof localStorage === 'undefined') return 'pending';
  const saved = localStorage.getItem(CONSENT_STORAGE_KEY);
  if (saved === 'granted' || saved === 'denied') {
    return saved;
  }
  // Automatically honor browser Global Privacy Control / DNT if user hasn't explicitly opted in
  if (hasPrivacySignalEnabled()) {
    return 'denied';
  }
  return 'pending';
}

export function isAnalyticsAllowed() {
  return getAnalyticsConsentStatus() === 'granted';
}

function getOrCreateAnonId() {
  if (typeof localStorage === 'undefined') return 'ps_anon_ssr';
  let id = localStorage.getItem(ANON_ID_STORAGE_KEY);
  if (!id) {
    const rand =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : Math.random().toString(36).slice(2, 14);
    id = `ps_anon_${rand}`;
    localStorage.setItem(ANON_ID_STORAGE_KEY, id);
  }
  return id;
}

function notifyConsentListeners() {
  const status = getAnalyticsConsentStatus();
  consentSubscribers.forEach((cb) => {
    try {
      cb(status);
    } catch (_) {
      // ignore subscriber errors
    }
  });
}

function notifyFlagListeners() {
  flagSubscribers.forEach((cb) => {
    try {
      cb({ ...currentFlagMap });
    } catch (_) {
      // ignore subscriber errors
    }
  });
}

export function initPostHogClient() {
  const apiKey = (import.meta.env.VITE_POSTHOG_KEY || '').trim();
  const host = (import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com').trim();
  const allowed = isAnalyticsAllowed();

  if (!apiKey || posthogInitialized) {
    return posthogInitialized;
  }

  posthog.init(apiKey, {
    api_host: host,
    person_profiles: 'identified_only',
    autocapture: false, // Disabled strictly to protect passwords, OTPs, payment forms & PII
    capture_pageview: false, // Explicit manual sanitized route tracking only
    capture_pageleave: false,
    disable_session_recording: true, // Strictly disabled for customer financial/document privacy
    mask_all_text: true,
    mask_all_element_attributes: true,
    respect_dnt: true,
    opt_out_capturing_by_default: !allowed,
    persistence: allowed ? 'localStorage' : 'memory',
    sanitize_properties(properties) {
      return sanitizeAnalyticsProperties(properties);
    },
    loaded(ph) {
      if (!isAnalyticsAllowed()) {
        ph.opt_out_capturing();
      }
      ph.onFeatureFlags?.(() => {
        const phFlags = ph.featureFlags?.getFlags?.() || [];
        let changed = false;
        for (const fKey of phFlags) {
          const val = ph.isFeatureEnabled(fKey);
          if (typeof val === 'boolean' && currentFlagMap[fKey] !== val) {
            currentFlagMap[fKey] = val;
            changed = true;
          }
        }
        if (changed) notifyFlagListeners();
      });
    }
  });

  posthogInitialized = true;
  return true;
}

export function setAnalyticsConsent(decision, user = null) {
  const normalized = decision === 'granted' ? 'granted' : 'denied';
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(CONSENT_STORAGE_KEY, normalized);
  }

  if (normalized === 'granted') {
    initPostHogClient();
    if (posthogInitialized) {
      posthog.opt_in_capturing();
    }
    if (user?.role) {
      identifyAnalyticsUser(user);
    }
    trackEvent('analytics_consent_updated', { consent_status: 'granted' });
  } else {
    if (posthogInitialized) {
      posthog.opt_out_capturing();
      posthog.reset();
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ANON_ID_STORAGE_KEY);
    }
  }

  notifyConsentListeners();
  return normalized;
}

export function subscribeAnalyticsConsent(listener) {
  consentSubscribers.add(listener);
  return () => consentSubscribers.delete(listener);
}

export function identifyAnalyticsUser(user) {
  if (!isAnalyticsAllowed() || !user?.role) return;
  initPostHogClient();
  const pseudoId = buildClientPseudonymousId(user);
  if (!pseudoId) return;

  if (posthogInitialized) {
    posthog.identify(pseudoId, {
      role: String(user.role),
      environment: import.meta.env.MODE === 'production' ? 'production' : 'development',
      app_area: `${user.role}_portal`
    });
  }
}

export function resetAnalyticsUser() {
  if (posthogInitialized) {
    posthog.reset();
  }
}

export function trackEvent(eventName, rawProps = {}) {
  if (!isAnalyticsAllowed()) return false;
  if (!ALLOWED_ANALYTICS_EVENTS.has(eventName)) return false;

  const storedUserRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('mrs_solar_user') : null;
  let storedUser = null;
  try {
    storedUser = storedUserRaw ? JSON.parse(storedUserRaw) : null;
  } catch (_) {
    storedUser = null;
  }

  const pseudoId = storedUser?.role ? buildClientPseudonymousId(storedUser) : getOrCreateAnonId();
  const safeProps = sanitizeAnalyticsProperties({
    ...rawProps,
    role: rawProps.role || storedUser?.role || 'public',
    environment: import.meta.env.MODE === 'production' ? 'production' : 'development',
    app_surface: 'web'
  });

  if (posthogInitialized) {
    posthog.capture(eventName, safeProps);
  }

  // Dual-persist privacy-safe aggregated product event for Owner-only Product Analytics Dashboard
  api
    .post('/analytics/event', {
      event: eventName,
      distinctId: pseudoId,
      properties: safeProps
    })
    .catch(() => {
      // Analytics must never interrupt normal portal navigation
    });

  return true;
}

export function trackPageNavigation(pathname, search = '', userRole = null) {
  if (!isAnalyticsAllowed()) return false;
  const safePath = sanitizeAnalyticsPath(pathname);
  const params = new URLSearchParams(search || '');
  const hasReferralCode = Boolean(params.get('ref') || params.get('code') || params.get('referral'));
  const tab = params.get('tab') || params.get('folder') || '';

  let portalSection = 'public';
  if (safePath.startsWith('/admin')) portalSection = 'owner_admin';
  else if (safePath.startsWith('/manager')) portalSection = 'manager';
  else if (safePath.startsWith('/worker')) portalSection = 'worker';
  else if (safePath.startsWith('/customer')) portalSection = 'customer';
  else if (safePath.startsWith('/referral') || safePath.startsWith('/refer') || safePath.startsWith('/join')) {
    portalSection = 'referral_portal';
  }

  trackEvent('$pageview', {
    $pathname: safePath,
    portal_section: portalSection,
    active_view: tab || undefined,
    has_referral_code: hasReferralCode || undefined,
    role: userRole || 'public'
  });

  trackEvent('page_navigation', {
    path: safePath,
    portal_section: portalSection,
    active_view: tab || undefined,
    role: userRole || 'public'
  });

  return true;
}

export async function refreshFeatureFlags() {
  try {
    const res = await api.get('/analytics/flags');
    const serverFlags = res.data?.flags;
    if (serverFlags && typeof serverFlags === 'object') {
      currentFlagMap = { ...DEFAULT_FLAG_MAP, ...serverFlags };
      notifyFlagListeners();
    }
  } catch (_) {
    // Fall back gracefully to defaults
  }
  return currentFlagMap;
}

export function isFeatureFlagEnabled(flagKey, defaultValue = true) {
  if (posthogInitialized) {
    const phVal = posthog.isFeatureEnabled(flagKey);
    if (typeof phVal === 'boolean') return phVal;
  }
  if (Object.prototype.hasOwnProperty.call(currentFlagMap, flagKey)) {
    return Boolean(currentFlagMap[flagKey]);
  }
  return defaultValue;
}

export function useFeatureFlag(flagKey, defaultValue = true) {
  const [enabled, setEnabled] = useState(() => isFeatureFlagEnabled(flagKey, defaultValue));

  useEffect(() => {
    const update = (map) => {
      const next =
        posthogInitialized && typeof posthog.isFeatureEnabled(flagKey) === 'boolean'
          ? posthog.isFeatureEnabled(flagKey)
          : Object.prototype.hasOwnProperty.call(map, flagKey)
            ? Boolean(map[flagKey])
            : defaultValue;
      setEnabled(next);
    };

    flagSubscribers.add(update);
    update(currentFlagMap);
    return () => {
      flagSubscribers.delete(update);
    };
  }, [flagKey, defaultValue]);

  return enabled;
}

export { posthog };
