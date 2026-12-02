import crypto from 'crypto';

const SENSITIVE_KEY_SEGMENTS = new Set([
  'password',
  'passwd',
  'pwd',
  'newpassword',
  'confirmpassword',
  'oldpassword',
  'currentpassword',
  'passcode',
  'jwt',
  'authorization',
  'cookie',
  'cookies',
  'secret',
  'apikey',
  'otp',
  'pin',
  'pincode',
  'aadhaar',
  'aadhar',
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
  'accountnumber',
  'ifsc',
  'ifsccode',
  'nominee',
  'nomineedetails',
  'bankname',
  'tnebconsumernumber',
  'turnstiletoken',
  'dsn',
  'credential',
  'credentials'
]);

const SENSITIVE_EXACT_KEYS = new Set([
  'token',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'id_token',
  'idtoken',
  'resettoken',
  'invitationtoken',
  'cf-turnstile-response',
  'x-turnstile-token',
  'x-cron-secret',
  'cron_secret',
  'mysql_url',
  'mongodb_uri',
  'document_encryption_key',
  'email_pass',
  'email_user',
  'smtp_pass',
  'jwt_secret',
  'turnstile_secret_key',
  'sentry_auth_token',
  'gemini_api_key',
  's3_secret_access_key',
  'cloudinary_api_secret',
  'set-cookie'
]);

const JWT_REGEX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const BEARER_REGEX = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const INDIAN_MOBILE_REGEX = /(?<!\d)(?:\+?91[-.\s]?)?[6-9]\d{9}(?!\d)/g;
const AADHAAR_REGEX = /(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g;
const PAN_REGEX = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g;
const DB_URI_CRED_REGEX = /\b((?:mysql|mongodb(?:\+srv)?|postgres(?:ql)?|redis):\/\/)([^:\s/]+):([^@\s]+)@/gi;
const QUERY_SECRET_REGEX = /([?&](?:token|access_token|password|otp|secret|key|apikey|api_key|email|mobile|phone|turnstileToken)=)([^&#\s]+)/gi;
const PATH_TOKEN_REGEX = /(\/(?:invitation|reset-token|verify)\/)([^/?#\s]+)/gi;

export function isSensitiveKeyName(key) {
  if (!key || typeof key !== 'string') return false;
  const lower = key.toLowerCase();
  const collapsed = lower.replace(/[^a-z0-9]/g, '');
  if (SENSITIVE_EXACT_KEYS.has(lower) || SENSITIVE_EXACT_KEYS.has(collapsed)) return true;
  if (SENSITIVE_KEY_SEGMENTS.has(collapsed)) return true;

  const segments = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  for (const seg of segments) {
    if (SENSITIVE_KEY_SEGMENTS.has(seg)) {
      return true;
    }
  }

  // Catch compound token fields like turnstileToken / resetToken while allowing boolean metadata like tokenValid
  if (segments.includes('token') && !lower.includes('valid') && !lower.includes('required') && !lower.includes('reset')) {
    return true;
  }

  return false;
}

export function sanitizeString(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(DB_URI_CRED_REGEX, '$1[REDACTED]:[REDACTED]@')
    .replace(BEARER_REGEX, 'Bearer [REDACTED_JWT]')
    .replace(JWT_REGEX, '[REDACTED_JWT]')
    .replace(QUERY_SECRET_REGEX, '$1[REDACTED]')
    .replace(PATH_TOKEN_REGEX, '$1[REDACTED]')
    .replace(EMAIL_REGEX, '[REDACTED_EMAIL]')
    .replace(PAN_REGEX, '[REDACTED_PAN]')
    .replace(AADHAAR_REGEX, '[REDACTED_AADHAAR]')
    .replace(INDIAN_MOBILE_REGEX, '[REDACTED_PHONE]');
}

export function sanitizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  try {
    const isAbsolute = /^https?:\/\//i.test(rawUrl);
    const parsed = new URL(rawUrl, 'http://localhost');
    const safePath = parsed.pathname.replace(PATH_TOKEN_REGEX, '$1[REDACTED]');
    return isAbsolute ? `${parsed.origin}${safePath}` : safePath;
  } catch {
    return sanitizeString(String(rawUrl).split('?')[0]);
  }
}

export function sanitizeData(input, depth = 0, seen = new WeakSet()) {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return sanitizeString(input);
  if (typeof input !== 'object') return input;

  if (input instanceof Date) return input.toISOString();
  if (input instanceof Error) {
    return {
      name: input.name,
      message: sanitizeString(input.message || '')
    };
  }

  if (depth >= 6) return '[MaxDepthTruncated]';
  if (seen.has(input)) return '[Circular]';
  seen.add(input);

  if (Array.isArray(input)) {
    return input.slice(0, 50).map((item) => sanitizeData(item, depth + 1, seen));
  }

  const out = {};
  for (const [key, val] of Object.entries(input)) {
    if (isSensitiveKeyName(key) && typeof val !== 'boolean') {
      out[key] = '[REDACTED]';
    } else if (key === 'url' || key === 'targetUrl') {
      out[key] = sanitizeUrl(val);
    } else {
      out[key] = sanitizeData(val, depth + 1, seen);
    }
  }
  return out;
}

export function classifyLoginIdentifier(rawIdentifier) {
  const value = String(rawIdentifier || '').trim();
  if (!value) {
    return { identifierType: 'empty', identifierFingerprint: null };
  }

  const digest = crypto.createHash('sha256').update(value.toLowerCase()).digest('hex').slice(0, 10);
  const digitsOnly = value.replace(/\D/g, '');

  let identifierType = 'username';
  if (value.includes('@')) {
    identifierType = 'email';
  } else if (/^sol[-_]?\d+/i.test(value)) {
    identifierType = 'customer_id';
  } else if (/^(emp|mgr)[-_]?\d+/i.test(value)) {
    identifierType = 'employee_id';
  } else if (digitsOnly.length >= 8) {
    identifierType = 'mobile_number';
  }

  return {
    identifierType,
    identifierFingerprint: digest
  };
}

export function sanitizeSentryBreadcrumb(breadcrumb) {
  if (!breadcrumb || typeof breadcrumb !== 'object') return breadcrumb;
  const copy = { ...breadcrumb };

  if (copy.category === 'ui.input') {
    copy.message = '[InputMasked]';
    delete copy.data;
    return copy;
  }

  if (copy.message) {
    copy.message = sanitizeString(copy.message);
  }
  if (copy.data) {
    const cleanData = sanitizeData(copy.data);
    if (cleanData.url) cleanData.url = sanitizeUrl(cleanData.url);
    copy.data = cleanData;
  }
  return copy;
}

export function sanitizeSentryEvent(event) {
  if (!event || typeof event !== 'object') return event;

  if (event.message) {
    event.message = sanitizeString(event.message);
  }

  if (event.user && typeof event.user === 'object') {
    const safeUser = {};
    if (event.user.role) safeUser.role = String(event.user.role);
    if (event.user.segment) safeUser.segment = String(event.user.segment);
    event.user = Object.keys(safeUser).length > 0 ? safeUser : undefined;
  }

  if (event.request && typeof event.request === 'object') {
    event.request = { ...event.request };
    if (event.request.url) event.request.url = sanitizeUrl(event.request.url);
    delete event.request.cookies;
    delete event.request.query_string;

    if (event.request.headers && typeof event.request.headers === 'object') {
      const cleanHeaders = {};
      for (const [hKey, hVal] of Object.entries(event.request.headers)) {
        cleanHeaders[hKey] = isSensitiveKeyName(hKey) ? '[REDACTED]' : sanitizeString(String(hVal));
      }
      event.request.headers = cleanHeaders;
    }

    if (event.request.data !== undefined) {
      if (typeof event.request.data === 'string') {
        try {
          event.request.data = sanitizeData(JSON.parse(event.request.data));
        } catch {
          event.request.data = sanitizeString(event.request.data);
        }
      } else {
        event.request.data = sanitizeData(event.request.data);
      }
    }
  }

  if (event.exception?.values && Array.isArray(event.exception.values)) {
    event.exception.values = event.exception.values.map((ex) => ({
      ...ex,
      value: ex?.value ? sanitizeString(ex.value) : ex?.value
    }));
  }

  if (event.extra) {
    event.extra = sanitizeData(event.extra);
  }

  if (event.contexts) {
    event.contexts = sanitizeData(event.contexts);
  }

  if (event.tags) {
    event.tags = sanitizeData(event.tags);
  }

  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs.map(sanitizeSentryBreadcrumb);
  }

  return event;
}
