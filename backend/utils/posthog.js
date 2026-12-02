import { PostHog } from 'posthog-node';
import crypto from 'crypto';
import { db } from '../database/db.js';
import {
  ALLOWED_ANALYTICS_EVENTS,
  sanitizeAnalyticsPath,
  sanitizeAnalyticsProperties
} from './analyticsPrivacy.js';

const POSTHOG_KEY = (process.env.POSTHOG_PROJECT_API_KEY || process.env.POSTHOG_API_KEY || '').trim();
const POSTHOG_HOST = (process.env.POSTHOG_HOST || 'https://us.i.posthog.com').trim();
const PSEUDONYM_SALT = process.env.POSTHOG_PSEUDONYM_SALT || process.env.JWT_SECRET || 'mrs_solar_posthog_pseudo_salt_2026';

let posthogClient = null;
if (POSTHOG_KEY) {
  posthogClient = new PostHog(POSTHOG_KEY, {
    host: POSTHOG_HOST,
    flushAt: 10,
    flushInterval: 5000
  });
}

export const DEFAULT_FEATURE_FLAGS = [
  {
    key: 'solar-cloud-ai-insights',
    name: 'Solar Cloud AI Analytics',
    description: 'AI generation forecasting, monthly savings estimates, and low-output drop alerts in Solar Cloud.',
    enabled: true,
    rolloutPercentage: 100,
    targetRoles: ['admin', 'manager', 'customer']
  },
  {
    key: 'referral-progressive-emi-waiver',
    name: 'Progressive Referral EMI Waiver',
    description: 'Tiered ₹1,000 -> ₹2,500 EMI deduction rewards in Referral Portal & Owner/Manager confirmations.',
    enabled: true,
    rolloutPercentage: 100,
    targetRoles: ['admin', 'manager', 'customer']
  },
  {
    key: 'solar-cloud-offline-sync',
    name: 'Solar Cloud Offline Queue Sync',
    description: 'Browser & Android offline generation caching with automatic reconnection sync.',
    enabled: true,
    rolloutPercentage: 100,
    targetRoles: ['admin', 'manager', 'customer']
  },
  {
    key: 'tneb-ai-bill-scanner',
    name: 'AI TNEB Bill OCR Scanner',
    description: 'Gemini OCR electricity bill scan for instant system capacity sizing in portals.',
    enabled: true,
    rolloutPercentage: 80,
    targetRoles: ['admin', 'manager', 'customer', 'public']
  },
  {
    key: 'worker-smart-proof-checklist',
    name: 'Worker Task Completion Telemetry',
    description: 'Structured field task submission & installation milestone progress insights.',
    enabled: true,
    rolloutPercentage: 100,
    targetRoles: ['admin', 'manager', 'worker']
  }
];

export function createPseudonymousId(userOrRef, roleOverride = null) {
  if (!userOrRef && !roleOverride) return 'ps_anon_system';
  const role = String(
    (typeof userOrRef === 'object' ? userOrRef?.role : null) || roleOverride || 'anon'
  )
    .toLowerCase()
    .replace(/[^a-z_]/g, '');

  const rawIdentifier =
    typeof userOrRef === 'object'
      ? userOrRef?.customerId || userOrRef?.employeeId || userOrRef?._id || userOrRef?.id || userOrRef?.username || 'system'
      : String(userOrRef);

  // If caller already supplies a valid ps_* pseudonymous identifier, keep it safely
  if (/^ps_[a-z]+_[a-f0-9]{8,24}$/i.test(rawIdentifier)) {
    return rawIdentifier;
  }

  const hash = crypto
    .createHmac('sha256', PSEUDONYM_SALT)
    .update(`${role}:${String(rawIdentifier).toLowerCase()}`)
    .digest('hex')
    .slice(0, 14);

  return `ps_${role || 'user'}_${hash}`;
}

export function isRequestConsentDenied(req) {
  if (!req || !req.headers) return false;
  const consentHdr = String(req.headers['x-analytics-consent'] || '').toLowerCase();
  const dnt = String(req.headers['dnt'] || '');
  const gpc = String(req.headers['sec-gpc'] || '').toLowerCase();
  if (consentHdr === 'denied' || consentHdr === 'false') return true;
  if ((dnt === '1' || gpc === '1' || gpc === 'true') && consentHdr !== 'granted') return true;
  return false;
}

export async function ensureFeatureFlagsSeeded() {
  const existing = (await db.find('feature_flags')) || [];
  const existingByKey = new Map(existing.map((f) => [f.key, f]));
  const result = [];

  for (const def of DEFAULT_FEATURE_FLAGS) {
    if (existingByKey.has(def.key)) {
      result.push(existingByKey.get(def.key));
    } else {
      const created = await db.create('feature_flags', {
        _id: `flag_${def.key}`,
        ...def,
        updatedBy: 'system',
        updatedAt: new Date().toISOString()
      });
      result.push(created);
    }
  }

  return result;
}

export function evaluateFlagForActor(flag, { distinctId = 'ps_anon', role = 'public' } = {}) {
  if (!flag || !flag.enabled) return false;

  const targetRoles = Array.isArray(flag.targetRoles) ? flag.targetRoles : [];
  if (targetRoles.length > 0 && !targetRoles.includes('all')) {
    const normalizedRole = role || 'public';
    const allowPublicFallback = normalizedRole === 'public' && targetRoles.includes('customer');
    if (!targetRoles.includes(normalizedRole) && !allowPublicFallback) {
      return false;
    }
  }

  const pct = Math.max(0, Math.min(100, Number(flag.rolloutPercentage ?? 100)));
  if (pct <= 0) return false;
  if (pct >= 100) return true;

  const bucketHex = crypto
    .createHash('sha256')
    .update(`${flag.key}:${distinctId}`)
    .digest('hex')
    .slice(0, 8);
  const bucket = parseInt(bucketHex, 16) % 100;
  return bucket < pct;
}

export async function getEvaluatedFlagsForActor({ distinctId = 'ps_anon', role = 'public' } = {}) {
  const flagRecords = await ensureFeatureFlagsSeeded();
  const flags = {};

  for (const flag of flagRecords) {
    flags[flag.key] = evaluateFlagForActor(flag, { distinctId, role });
  }

  // Merge live PostHog Cloud flags if POSTHOG_PROJECT_API_KEY is configured
  if (posthogClient && typeof posthogClient.getAllFlags === 'function') {
    try {
      const cloudFlags = await Promise.race([
        posthogClient.getAllFlags(distinctId, {
          personProperties: { role }
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('flag_timeout')), 1200))
      ]);
      if (cloudFlags && typeof cloudFlags === 'object') {
        for (const [k, v] of Object.entries(cloudFlags)) {
          if (typeof v === 'boolean') flags[k] = v;
        }
      }
    } catch (_) {
      // Fall back safely to DB rollout flags
    }
  }

  return { flags, records: flagRecords };
}

export async function trackBackendAnalytics({
  event,
  user = null,
  req = null,
  distinctId = null,
  properties = {},
  skipConsentCheck = false
}) {
  if (!ALLOWED_ANALYTICS_EVENTS.has(event)) {
    return { tracked: false, reason: 'disallowed_event' };
  }

  if (!skipConsentCheck && isRequestConsentDenied(req)) {
    return { tracked: false, reason: 'consent_denied' };
  }

  const actor = user || req?.user || null;
  const role = actor?.role || properties.role || 'public';
  const pseudoId = distinctId && /^ps_[a-z]+_[a-z0-9]{4,32}$/i.test(distinctId)
    ? distinctId
    : createPseudonymousId(actor || req?.requestId || 'system', role);

  const safeProperties = sanitizeAnalyticsProperties({
    ...properties,
    role,
    environment: process.env.NODE_ENV === 'production' ? 'production' : 'development',
    path: properties.path ? sanitizeAnalyticsPath(properties.path) : undefined
  });

  if (posthogClient) {
    try {
      posthogClient.capture({
        distinctId: pseudoId,
        event,
        properties: {
          ...safeProperties,
          $ip: null // Never store raw user IP address
        }
      });
    } catch (err) {
      console.warn('[PostHog] Capture warning:', err?.message);
    }
  }

  try {
    const existing = (await db.find('analytics_events')) || [];
    // Cap stored raw analytics history at 1,500 most recent events to protect DB storage
    if (existing.length > 1500) {
      const sorted = [...existing].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
      const toRemove = sorted.slice(0, existing.length - 1400);
      await Promise.all(toRemove.map((rec) => db.deleteOne('analytics_events', { _id: rec._id }).catch(() => {})));
    }

    const record = await db.create('analytics_events', {
      event,
      distinctId: pseudoId,
      role: String(role),
      properties: safeProperties,
      source: req ? 'client_or_api' : 'backend_domain',
      timestamp: new Date().toISOString()
    });

    return { tracked: true, eventId: record._id, distinctId: pseudoId };
  } catch (err) {
    console.warn('[Analytics DB] Persistence warning:', err?.message);
    return { tracked: false, reason: 'db_error' };
  }
}

export function getPostHogStatus() {
  return {
    cloudConfigured: Boolean(POSTHOG_KEY),
    host: POSTHOG_HOST,
    environment: process.env.NODE_ENV === 'production' ? 'production' : 'development'
  };
}

export async function shutdownPostHog() {
  if (posthogClient && typeof posthogClient.shutdown === 'function') {
    try {
      await posthogClient.shutdown();
    } catch (_) {
      // ignore shutdown timeout
    }
  }
}
