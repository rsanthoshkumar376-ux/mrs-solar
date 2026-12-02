import crypto from 'crypto';
import { db } from '../database/db.js';

export const VALID_PAYOUT_PROVIDERS = ['sandbox', 'cashfree', 'razorpayx'];
export const VALID_PAYOUT_MODES = ['sandbox', 'live'];
export const UPI_VPA_REGEX = /^[a-zA-Z0-9._-]{2,128}@[a-zA-Z0-9.-]{2,64}$/;

/**
 * Derives a deterministic 256-bit key for AES-256-GCM encryption of sensitive beneficiary VPAs at rest.
 */
function getUpiEncryptionKey() {
  const rawSecret =
    process.env.UPI_ENCRYPTION_KEY ||
    process.env.ENCRYPTION_KEY ||
    process.env.JWT_SECRET ||
    'mrs_solari_secret_key_13579';
  return crypto.createHash('sha256').update(String(rawSecret)).digest();
}

export function normalizeVpa(rawVpa) {
  return String(rawVpa || '').trim().toLowerCase();
}

export function validateUpiVpaSyntax(rawVpa) {
  const clean = normalizeVpa(rawVpa);
  if (!UPI_VPA_REGEX.test(clean)) return { valid: false, reason: 'Invalid UPI ID format (expected handle@bank)' };
  const [userPart, handlePart] = clean.split('@');
  if (!userPart || userPart.length < 2 || !handlePart || handlePart.length < 2) {
    return { valid: false, reason: 'UPI ID must include valid username and bank handle' };
  }
  if (handlePart.includes('..') || userPart.includes('..')) {
    return { valid: false, reason: 'Malformed UPI handle' };
  }
  return { valid: true, normalized: clean };
}

/**
 * Masks UPI VPA cleanly for UI display and logs (e.g. karthik.solar@okaxis -> ka***ar@okaxis).
 */
export function maskUpiVpa(rawVpa) {
  const clean = normalizeVpa(rawVpa);
  if (!clean.includes('@')) return '****';
  const [user, handle] = clean.split('@');
  if (user.length <= 2) return `${user[0] || '*'}*@${handle}`;
  if (user.length <= 4) return `${user.slice(0, 1)}***@${handle}`;
  return `${user.slice(0, 2)}***${user.slice(-2)}@${handle}`;
}

export function hashUpiVpa(rawVpa) {
  return crypto.createHash('sha256').update(normalizeVpa(rawVpa)).digest('hex');
}

export function encryptUpiVpa(rawVpa) {
  const key = getUpiEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const clean = normalizeVpa(rawVpa);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptUpiVpa(payload) {
  if (!payload || typeof payload !== 'string' || !payload.includes(':')) return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  const [ivHex, tagHex, dataHex] = parts;
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getUpiEncryptionKey(),
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

/**
 * Loads non-secret public view + backend-only credentials for Payout Provider configuration.
 * Secrets are never returned by public/API serializer helpers.
 */
export async function getPayoutProviderConfig() {
  let dbCfg = null;
  try {
    dbCfg = await db.findOne('settings', { key: 'payout_provider' });
  } catch {}

  const providerRaw = String(dbCfg?.provider || process.env.PAYOUT_PROVIDER || 'sandbox').toLowerCase();
  const provider = VALID_PAYOUT_PROVIDERS.includes(providerRaw) ? providerRaw : 'sandbox';

  const modeRaw = String(dbCfg?.mode || process.env.PAYOUT_MODE || 'sandbox').toLowerCase();
  const mode = VALID_PAYOUT_MODES.includes(modeRaw) ? modeRaw : 'sandbox';

  const cashfreeClientId = (dbCfg?.cashfreeClientId || process.env.CASHFREE_CLIENT_ID || '').trim();
  const cashfreeClientSecret = (dbCfg?.cashfreeClientSecret || process.env.CASHFREE_CLIENT_SECRET || '').trim();
  const cashfreeWebhookSecret = (dbCfg?.cashfreeWebhookSecret || process.env.CASHFREE_WEBHOOK_SECRET || cashfreeClientSecret).trim();

  const razorpayxKeyId = (dbCfg?.razorpayxKeyId || process.env.RAZORPAYX_KEY_ID || '').trim();
  const razorpayxKeySecret = (dbCfg?.razorpayxKeySecret || process.env.RAZORPAYX_KEY_SECRET || '').trim();
  const razorpayxAccountNumber = (dbCfg?.razorpayxAccountNumber || process.env.RAZORPAYX_ACCOUNT_NUMBER || '').trim();
  const razorpayxWebhookSecret = (dbCfg?.razorpayxWebhookSecret || process.env.RAZORPAYX_WEBHOOK_SECRET || '').trim();

  const sandboxWebhookSecret = (
    dbCfg?.sandboxWebhookSecret ||
    process.env.PAYOUT_WEBHOOK_SECRET ||
    process.env.JWT_SECRET ||
    'mrs_solari_secret_key_13579'
  ).trim();

  const sandboxBalance = Number(
    dbCfg?.sandboxBalance !== undefined
      ? dbCfg.sandboxBalance
      : process.env.SANDBOX_PAYOUT_BALANCE ?? 500000
  );

  const hasCashfreeCreds = Boolean(cashfreeClientId && cashfreeClientSecret);
  const hasRazorpayxCreds = Boolean(razorpayxKeyId && razorpayxKeySecret && razorpayxAccountNumber);

  const effectiveLiveReady =
    mode === 'live' &&
    ((provider === 'cashfree' && hasCashfreeCreds) ||
      (provider === 'razorpayx' && hasRazorpayxCreds));

  return {
    provider,
    mode,
    effectiveChannel: effectiveLiveReady ? provider : 'sandbox',
    sandboxBalance: Number.isFinite(sandboxBalance) ? sandboxBalance : 500000,
    hasCashfreeCreds,
    hasRazorpayxCreds,
    effectiveLiveReady,
    autoSettleSandbox: dbCfg?.autoSettleSandbox !== false,
    cashfreeClientId,
    cashfreeClientSecret,
    cashfreeWebhookSecret,
    razorpayxKeyId,
    razorpayxKeySecret,
    razorpayxAccountNumber,
    razorpayxWebhookSecret,
    sandboxWebhookSecret
  };
}

export function sanitizePayoutConfigForFrontend(cfg) {
  return {
    provider: cfg.provider,
    mode: cfg.mode,
    effectiveChannel: cfg.effectiveChannel,
    sandboxBalance: cfg.sandboxBalance,
    hasCashfreeCreds: cfg.hasCashfreeCreds,
    hasRazorpayxCreds: cfg.hasRazorpayxCreds,
    effectiveLiveReady: cfg.effectiveLiveReady,
    autoSettleSandbox: cfg.autoSettleSandbox,
    onboardingRequirements: {
      cashfree: {
        name: 'Cashfree Payouts V2',
        upiSupported: true,
        apiFlow: 'VPA Validation (/payout/validation/upiDetails) + Direct UPI Transfer (/payout/transfers)',
        typicalFeeRange: '₹3 – ₹15 per payout + taxes (volume tiered)',
        onboarding: 'Business KYC/KYB (PAN, GST/Udyam, Corporate Bank Account, Webhook Secret)'
      },
      razorpayx: {
        name: 'RazorpayX Payouts',
        upiSupported: true,
        apiFlow: 'Contact -> VPA Fund Account -> FAV Validation (/v1/fund_accounts/validations) -> Payout (/v1/payouts with X-Payout-Idempotency)',
        typicalFeeRange: '₹2 – ₹9 per UPI payout + 18% GST',
        onboarding: 'Full RazorpayX Current Account & KYB Verification (Note: RazorpayX Lite restricted for new merchants)'
      }
    }
  };
}

function getCashfreeBaseUrl(mode) {
  return mode === 'live' ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com';
}

/**
 * Verifies beneficiary UPI ID (VPA) via Sandbox simulation or Live Cashfree/RazorpayX APIs.
 */
export async function verifyUpiBeneficiary({
  vpa,
  fullName,
  phone,
  email,
  employeeId,
  config = null
}) {
  const cfg = config || (await getPayoutProviderConfig());
  const syntax = validateUpiVpaSyntax(vpa);
  if (!syntax.valid) {
    return { verified: false, status: 'FAILED', reason: syntax.reason, provider: cfg.effectiveChannel };
  }
  const normalizedVpa = syntax.normalized;
  const userHandle = normalizedVpa.split('@')[0];

  // Explicit simulated error VPAs even in sandbox or testing
  if (userHandle.startsWith('invalid') || userHandle.startsWith('fail') || userHandle.startsWith('bad')) {
    return {
      verified: false,
      status: 'FAILED',
      provider: cfg.effectiveChannel,
      reason: 'Beneficiary VPA not registered or inactive at NPCI / bank switch'
    };
  }

  // Live Cashfree VPA Validation
  if (cfg.effectiveChannel === 'cashfree' && cfg.hasCashfreeCreds) {
    try {
      const res = await fetch(`${getCashfreeBaseUrl(cfg.mode)}/payout/v1.2/validation/vpa`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-client-id': cfg.cashfreeClientId,
          'x-client-secret': cfg.cashfreeClientSecret,
          'x-api-version': '2024-01-01'
        },
        body: JSON.stringify({
          vpa: normalizedVpa,
          name: fullName || employeeId,
          email: email || 'payouts@mrssolar.in',
          phone: phone || '9999999999',
          transfer_id: `VPA_${employeeId}_${Date.now()}`
        })
      });
      const json = await res.json().catch(() => ({}));
      const ok = res.ok && String(json.status || json.account_status || '').toUpperCase() === 'VALID';
      return {
        verified: ok,
        status: ok ? 'VERIFIED' : 'FAILED',
        provider: 'cashfree',
        verifiedName: json.name_at_bank || json.name || fullName,
        transferToken: json.transfer_token || null,
        providerReference: json.reference_id || `CF-VPA-${Date.now()}`,
        reason: ok ? 'VPA verified by Cashfree Payouts V2' : json.message || 'Cashfree VPA verification declined'
      };
    } catch (err) {
      return { verified: false, status: 'FAILED', provider: 'cashfree', reason: err.message };
    }
  }

  // Live RazorpayX Contact + VPA Fund Account Creation + Validation
  if (cfg.effectiveChannel === 'razorpayx' && cfg.hasRazorpayxCreds) {
    const authHeader = `Basic ${Buffer.from(`${cfg.razorpayxKeyId}:${cfg.razorpayxKeySecret}`).toString('base64')}`;
    try {
      const contactRes = await fetch('https://api.razorpay.com/v1/contacts', {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: fullName || employeeId,
          email: email || `${employeeId.toLowerCase()}@mrssolar.in`,
          contact: phone || '9999999999',
          type: 'employee',
          reference_id: employeeId
        })
      });
      const contact = await contactRes.json();
      if (!contactRes.ok || !contact.id) {
        return { verified: false, status: 'FAILED', provider: 'razorpayx', reason: contact.error?.description || 'Failed creating RazorpayX contact' };
      }

      const faRes = await fetch('https://api.razorpay.com/v1/fund_accounts', {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contact_id: contact.id,
          account_type: 'vpa',
          vpa: { address: normalizedVpa }
        })
      });
      const fa = await faRes.json();
      if (!faRes.ok || !fa.id) {
        return { verified: false, status: 'FAILED', provider: 'razorpayx', reason: fa.error?.description || 'Invalid VPA Fund Account' };
      }

      const valRes = await fetch('https://api.razorpay.com/v1/fund_accounts/validations', {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account_number: cfg.razorpayxAccountNumber,
          fund_account: { id: fa.id },
          currency: 'INR',
          notes: { employeeId }
        })
      });
      const valJson = await valRes.json();
      const verified = valRes.ok && (valJson.results?.account_status === 'active' || valJson.status === 'completed' || valJson.status === 'created');
      return {
        verified,
        status: verified ? 'VERIFIED' : 'FAILED',
        provider: 'razorpayx',
        verifiedName: valJson.results?.registered_name || fullName,
        contactId: contact.id,
        fundAccountId: fa.id,
        providerReference: valJson.id || fa.id,
        reason: verified ? 'VPA Fund Account created & validated via RazorpayX' : valJson.error?.description || 'RazorpayX validation failed'
      };
    } catch (err) {
      return { verified: false, status: 'FAILED', provider: 'razorpayx', reason: err.message };
    }
  }

  // Sandbox Mode Verification (deterministic realistic provider mock)
  return {
    verified: true,
    status: 'VERIFIED',
    provider: 'sandbox',
    verifiedName: fullName || userHandle.toUpperCase(),
    providerReference: `SBX-VPA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    reason: 'UPI VPA verified in MRS SOLAR Payout Sandbox'
  };
}

/**
 * Checks business payout account available balance prior to dispatching salaries.
 */
export async function getCompanyPayoutBalance(config = null) {
  const cfg = config || (await getPayoutProviderConfig());

  if (cfg.effectiveChannel === 'cashfree' && cfg.hasCashfreeCreds) {
    try {
      const res = await fetch(`${getCashfreeBaseUrl(cfg.mode)}/payout/v1/getBalance`, {
        headers: {
          'x-client-id': cfg.cashfreeClientId,
          'x-client-secret': cfg.cashfreeClientSecret
        }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.data?.availableBalance !== undefined) {
        return { ok: true, availableBalance: Number(data.data.availableBalance), provider: 'cashfree', currency: 'INR' };
      }
    } catch {}
  }

  if (cfg.effectiveChannel === 'razorpayx' && cfg.hasRazorpayxCreds) {
    try {
      const authHeader = `Basic ${Buffer.from(`${cfg.razorpayxKeyId}:${cfg.razorpayxKeySecret}`).toString('base64')}`;
      const res = await fetch(`https://api.razorpay.com/v1/balances?account_number=${encodeURIComponent(cfg.razorpayxAccountNumber)}`, {
        headers: { Authorization: authHeader }
      });
      const data = await res.json().catch(() => ({}));
      const balPaise = data?.items?.[0]?.balance ?? data?.balance;
      if (res.ok && balPaise !== undefined) {
        return { ok: true, availableBalance: Number(balPaise) / 100, provider: 'razorpayx', currency: 'INR' };
      }
    } catch {}
  }

  return {
    ok: true,
    availableBalance: Number(cfg.sandboxBalance ?? 500000),
    provider: cfg.effectiveChannel,
    currency: 'INR'
  };
}

/**
 * Dispatches a single UPI payout transaction via Sandbox / Cashfree V2 / RazorpayX.
 * Guarantees idempotency keys & never fakes success on pending/failed transfers.
 */
export async function initiateUpiPayout({
  transactionId,
  idempotencyKey,
  vpa,
  beneficiaryName,
  employeeId,
  fundAccountId = null,
  amountInr,
  month,
  config = null,
  requireAsyncWebhook = false
}) {
  const cfg = config || (await getPayoutProviderConfig());
  const normalizedVpa = normalizeVpa(vpa);
  const syntax = validateUpiVpaSyntax(normalizedVpa);
  if (!syntax.valid) {
    return {
      status: 'FAILED',
      provider: cfg.effectiveChannel,
      failureCode: 'INVALID_VPA',
      failureReason: syntax.reason,
      providerConfirmed: false
    };
  }

  // Live Cashfree Transfers V2
  if (cfg.effectiveChannel === 'cashfree' && cfg.hasCashfreeCreds) {
    try {
      const res = await fetch(`${getCashfreeBaseUrl(cfg.mode)}/payout/transfers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-client-id': cfg.cashfreeClientId,
          'x-client-secret': cfg.cashfreeClientSecret,
          'x-api-version': '2024-01-01',
          'x-idempotency-key': idempotencyKey
        },
        body: JSON.stringify({
          transfer_id: transactionId,
          transfer_amount: Number(amountInr),
          transfer_mode: 'upi',
          beneficiary_details: {
            beneficiary_name: beneficiaryName || employeeId,
            beneficiary_vpa: normalizedVpa
          },
          remarks: `MRS SOLAR Salary ${month}`
        })
      });
      const json = await res.json().catch(() => ({}));
      const rawStatus = String(json.status || '').toUpperCase();
      if (!res.ok) {
        return {
          status: 'FAILED',
          provider: 'cashfree',
          providerPayoutId: json.cf_transfer_id || null,
          failureCode: json.code || `HTTP_${res.status}`,
          failureReason: json.message || 'Cashfree transfer rejected',
          providerConfirmed: false
        };
      }
      if (rawStatus === 'SUCCESS') {
        return {
          status: 'SUCCESS',
          provider: 'cashfree',
          providerPayoutId: json.cf_transfer_id || transactionId,
          utr: json.transfer_utr || `CFUTR${Date.now()}`,
          providerConfirmed: true
        };
      }
      return {
        status: 'PROCESSING',
        provider: 'cashfree',
        providerPayoutId: json.cf_transfer_id || transactionId,
        utr: null,
        providerConfirmed: false
      };
    } catch (err) {
      return {
        status: 'FAILED',
        provider: 'cashfree',
        failureCode: 'NETWORK_ERROR',
        failureReason: err.message,
        providerConfirmed: false
      };
    }
  }

  // Live RazorpayX Payouts
  if (cfg.effectiveChannel === 'razorpayx' && cfg.hasRazorpayxCreds) {
    try {
      const authHeader = `Basic ${Buffer.from(`${cfg.razorpayxKeyId}:${cfg.razorpayxKeySecret}`).toString('base64')}`;
      if (!fundAccountId) {
        return {
          status: 'FAILED',
          provider: 'razorpayx',
          failureCode: 'MISSING_FUND_ACCOUNT',
          failureReason: 'Verify worker UPI via RazorpayX first to attach a Fund Account ID',
          providerConfirmed: false
        };
      }
      const res = await fetch('https://api.razorpay.com/v1/payouts', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
          'X-Payout-Idempotency': idempotencyKey
        },
        body: JSON.stringify({
          account_number: cfg.razorpayxAccountNumber,
          fund_account_id: fundAccountId,
          amount: Math.round(Number(amountInr) * 100),
          currency: 'INR',
          mode: 'UPI',
          purpose: 'salary',
          queue_if_low_balance: false,
          reference_id: transactionId,
          narration: `MRS SOLAR Salary ${month}`
        })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          status: 'FAILED',
          provider: 'razorpayx',
          failureCode: json.error?.code || `HTTP_${res.status}`,
          failureReason: json.error?.description || 'RazorpayX payout creation failed',
          providerConfirmed: false
        };
      }
      const st = String(json.status || '').toLowerCase();
      if (st === 'processed') {
        return {
          status: 'SUCCESS',
          provider: 'razorpayx',
          providerPayoutId: json.id,
          utr: json.utr || `RZP${Date.now()}`,
          providerConfirmed: true
        };
      }
      return {
        status: 'PROCESSING',
        provider: 'razorpayx',
        providerPayoutId: json.id,
        utr: null,
        providerConfirmed: false
      };
    } catch (err) {
      return {
        status: 'FAILED',
        provider: 'razorpayx',
        failureCode: 'NETWORK_ERROR',
        failureReason: err.message,
        providerConfirmed: false
      };
    }
  }

  // Sandbox Provider Execution
  const userHandle = normalizedVpa.split('@')[0];
  if (userHandle.startsWith('fail') || userHandle.startsWith('invalid') || userHandle.startsWith('reject')) {
    return {
      status: 'FAILED',
      provider: 'sandbox',
      providerPayoutId: `SBX-PAY-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      failureCode: 'BENEFICIARY_BANK_REJECTED',
      failureReason: 'Simulated NPCI/Bank rejection for failed VPA test scenario',
      providerConfirmed: false
    };
  }

  if (userHandle.startsWith('reverse')) {
    return {
      status: 'REVERSED',
      provider: 'sandbox',
      providerPayoutId: `SBX-PAY-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      failureCode: 'BANK_REVERSAL',
      failureReason: 'Payout reversed by destination bank',
      providerConfirmed: false
    };
  }

  if (requireAsyncWebhook || userHandle.startsWith('pending') || !cfg.autoSettleSandbox) {
    return {
      status: 'PROCESSING',
      provider: 'sandbox',
      providerPayoutId: `SBX-PAY-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      utr: null,
      providerConfirmed: false
    };
  }

  // Confirmed immediate sandbox UPI settlement with realistic UTR
  return {
    status: 'SUCCESS',
    provider: 'sandbox',
    providerPayoutId: `SBX-PAY-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    utr: `UTR${Date.now().toString().slice(-8)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    providerConfirmed: true
  };
}

/**
 * Cryptographic HMAC-SHA256 webhook signature verifier supporting Cashfree, RazorpayX & Sandbox.
 */
export async function verifyPayoutWebhookSignature({
  provider = 'sandbox',
  rawBody = '',
  headers = {}
}) {
  const cfg = await getPayoutProviderConfig();
  const normProvider = String(provider || cfg.effectiveChannel || 'sandbox').toLowerCase();
  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    lowerHeaders[String(k).toLowerCase()] = String(v || '');
  }

  if (!rawBody) {
    return { valid: false, statusCode: 400, error: 'Missing raw webhook payload body' };
  }

  if (normProvider === 'cashfree') {
    const signature = lowerHeaders['x-webhook-signature'];
    const timestamp = lowerHeaders['x-webhook-timestamp'];
    const secret = cfg.cashfreeWebhookSecret;
    if (!signature || !timestamp || !secret) {
      return { valid: false, statusCode: 401, error: 'Missing Cashfree webhook signature headers or secret' };
    }
    const expected = crypto.createHmac('sha256', secret).update(`${timestamp}${rawBody}`).digest('base64');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature, 'utf8');
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    return valid
      ? { valid: true, provider: 'cashfree' }
      : { valid: false, statusCode: 401, error: 'Invalid Cashfree webhook signature' };
  }

  if (normProvider === 'razorpayx') {
    const signature = lowerHeaders['x-razorpay-signature'];
    const secret = cfg.razorpayxWebhookSecret;
    if (!signature || !secret) {
      return { valid: false, statusCode: 401, error: 'Missing RazorpayX signature header or webhook secret' };
    }
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature, 'utf8');
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    return valid
      ? { valid: true, provider: 'razorpayx' }
      : { valid: false, statusCode: 401, error: 'Invalid RazorpayX webhook signature' };
  }

  // Sandbox webhook verification via x-mrs-payout-signature (HMAC-SHA256 hex)
  const signature = lowerHeaders['x-mrs-payout-signature'] || lowerHeaders['x-webhook-signature'];
  const secret = cfg.sandboxWebhookSecret;
  if (!signature || !secret) {
    return { valid: false, statusCode: 401, error: 'Missing webhook signature header' };
  }
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  return valid
    ? { valid: true, provider: 'sandbox' }
    : { valid: false, statusCode: 401, error: 'Invalid sandbox webhook signature' };
}
