const BLOCKED_PROPERTY_SEGMENTS = new Set([
  'password',
  'passwd',
  'pwd',
  'newpassword',
  'confirmpassword',
  'oldpassword',
  'currentpassword',
  'otp',
  'pin',
  'pincode',
  'utr',
  'utrnumber',
  'upi',
  'upiid',
  'bank',
  'bankname',
  'account',
  'accountnumber',
  'ifsc',
  'ifsccode',
  'card',
  'cardnumber',
  'cvv',
  'emi',
  'emiamount',
  'loan',
  'loanamount',
  'downpayment',
  'amount',
  'rupees',
  'inr',
  'price',
  'cost',
  'salary',
  'income',
  'aadhaar',
  'aadhar',
  'aadhaarnumber',
  'pan',
  'pannumber',
  'mobile',
  'mobileno',
  'mobilenumber',
  'alternatenumber',
  'phone',
  'phonenumber',
  'email',
  'gmail',
  'username',
  'fullname',
  'customername',
  'referredname',
  'referrername',
  'fathername',
  'mothername',
  'address',
  'installationaddress',
  'nominee',
  'nomineedetails',
  'tnebconsumernumber',
  'document',
  'documents',
  'doc',
  'docid',
  'receipt',
  'proof',
  'proofphoto',
  'evidenceurl',
  'photo',
  'image',
  'jwt',
  'token',
  'secret',
  'apikey',
  'signature',
  'turnstile',
  'turnstiletoken',
  'note',
  'notes',
  'description',
  'feedback',
  'reason',
  'message',
  'rawid'
]);

const JWT_REGEX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const BEARER_REGEX = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const INDIAN_MOBILE_REGEX = /(?<!\d)(?:\+?91[-.\s]?)?[6-9]\d{9}(?!\d)/g;
const AADHAAR_REGEX = /(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g;
const PAN_REGEX = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g;
const UPI_URI_REGEX = /\bupi:\/\/[^\s"']+/gi;
const PATH_TOKEN_REGEX = /(\/(?:invitation|reset-token|verify|documents\/view)\/)([^/?#\s]+)/gi;

export const ALLOWED_ANALYTICS_EVENTS = new Set([
  '$pageview',
  'website_visit',
  'page_navigation',
  'customer_portal_viewed',
  'customer_folder_switched',
  'customer_solar_cloud_viewed',
  'customer_solar_cloud_synced',
  'customer_calculator_opened',
  'customer_service_modal_opened',
  'customer_statement_viewed',
  'manager_dashboard_viewed',
  'manager_tab_switched',
  'manager_task_assigned',
  'manager_task_approved',
  'manager_task_rejected',
  'manager_referral_reviewed',
  'worker_dashboard_viewed',
  'worker_tab_switched',
  'worker_task_started',
  'worker_task_submitted',
  'worker_task_approved',
  'worker_task_rejected',
  'worker_attendance_punched',
  'referral_portal_visited',
  'referral_calculator_used',
  'referral_lead_submitted',
  'referral_submitted',
  'referral_conversion_confirmed',
  'referral_rejected',
  'installation_project_created',
  'installation_milestone_updated',
  'installation_milestone_completed',
  'installation_project_completed',
  'subsidy_milestone_updated',
  'feature_flag_evaluated',
  'feature_flag_updated',
  'feature_adopted',
  'user_journey_step',
  'analytics_consent_updated',
  'posthog_controlled_test'
]);

export function isBlockedAnalyticsKey(key) {
  if (!key || typeof key !== 'string') return true;
  const lower = key.toLowerCase();
  const collapsed = lower.replace(/[^a-z0-9]/g, '');

  if (BLOCKED_PROPERTY_SEGMENTS.has(lower) || BLOCKED_PROPERTY_SEGMENTS.has(collapsed)) {
    return true;
  }

  // Explicitly allow benign analytics metadata even if substrings look adjacent
  if (lower === 'has_referral_code' || lower === 'milestone_index' || lower === 'subsidy_stage') {
    return false;
  }

  const segments = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  for (const seg of segments) {
    if (BLOCKED_PROPERTY_SEGMENTS.has(seg)) {
      return true;
    }
  }

  return false;
}

export function sanitizeAnalyticsString(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(UPI_URI_REGEX, 'upi://[REDACTED]')
    .replace(BEARER_REGEX, 'Bearer [REDACTED_JWT]')
    .replace(JWT_REGEX, '[REDACTED_JWT]')
    .replace(PATH_TOKEN_REGEX, '$1[REDACTED]')
    .replace(EMAIL_REGEX, '[REDACTED_EMAIL]')
    .replace(PAN_REGEX, '[REDACTED_PAN]')
    .replace(AADHAAR_REGEX, '[REDACTED_AADHAAR]')
    .replace(INDIAN_MOBILE_REGEX, '[REDACTED_PHONE]')
    .slice(0, 180);
}

export function sanitizeAnalyticsPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '/';
  try {
    const parsed = new URL(rawPath, 'http://localhost');
    const safePath = parsed.pathname.replace(PATH_TOKEN_REGEX, '$1[REDACTED]');
    return safePath || '/';
  } catch {
    return sanitizeAnalyticsString(String(rawPath).split('?')[0]) || '/';
  }
}

export function sanitizeAnalyticsProperties(props = {}) {
  if (!props || typeof props !== 'object' || Array.isArray(props)) return {};
  const clean = {};

  for (const [key, val] of Object.entries(props)) {
    if (isBlockedAnalyticsKey(key)) continue;
    if (val === undefined || val === null) continue;

    if (typeof val === 'boolean' || typeof val === 'number') {
      if (typeof val === 'number' && !Number.isFinite(val)) continue;
      clean[key] = val;
    } else if (typeof val === 'string') {
      if (key === 'path' || key === 'pathname' || key === '$pathname' || key === 'current_url') {
        clean[key] = sanitizeAnalyticsPath(val);
      } else {
        clean[key] = sanitizeAnalyticsString(val);
      }
    } else if (Array.isArray(val)) {
      const safeArr = val
        .slice(0, 12)
        .filter((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
        .map((item) => (typeof item === 'string' ? sanitizeAnalyticsString(item) : item));
      if (safeArr.length > 0) clean[key] = safeArr;
    }
  }

  return clean;
}

/**
 * Deterministic pseudonymous hash safe for browser use (never leaks customer/worker ID or mobile).
 */
export function buildClientPseudonymousId(user) {
  if (!user || !user.role) return null;
  const role = String(user.role).toLowerCase().replace(/[^a-z]/g, '') || 'user';
  const source = `${role}:${user.customerId || user.employeeId || user.id || 'member'}`;

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < source.length; i++) {
    const ch = source.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `ps_${role}_${part1}${part2}`;
}
