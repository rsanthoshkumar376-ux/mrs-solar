import crypto from 'crypto';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes replay protection window
const MAX_CACHED_TOKENS = 10000;
const MAX_TOKEN_LENGTH = 2048;

const usedTokenCache = new Map();
const inFlightTokenHashes = new Set();

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function pruneExpiredTokens(now = Date.now()) {
  for (const [hash, expiresAt] of usedTokenCache.entries()) {
    if (expiresAt <= now) {
      usedTokenCache.delete(hash);
    }
  }
  while (usedTokenCache.size > MAX_CACHED_TOKENS) {
    const oldestKey = usedTokenCache.keys().next().value;
    if (!oldestKey) break;
    usedTokenCache.delete(oldestKey);
  }
}

function clearUsedTokenCache() {
  usedTokenCache.clear();
  inFlightTokenHashes.clear();
}

function extractTurnstileToken(req) {
  const headerToken = req.headers?.['x-turnstile-token'];
  const bodyToken = req.body?.turnstileToken;
  const cfFieldToken = req.body?.['cf-turnstile-response'];

  const raw = headerToken ?? bodyToken ?? cfFieldToken;
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    return { invalidType: true };
  }
  return raw.trim();
}

function extractClientIp(req) {
  const cfConnectingIp = req.headers?.['cf-connecting-ip'];
  if (typeof cfConnectingIp === 'string' && cfConnectingIp.trim()) {
    return cfConnectingIp.trim();
  }
  const forwardedFor = req.headers?.['x-forwarded-for'];
  if (typeof forwardedFor === 'string' && forwardedFor.trim()) {
    return forwardedFor.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || undefined;
}

function sendTurnstileError(res, status, message, code, extra = {}) {
  return res.status(status).json({
    error: message,
    message,
    code,
    turnstileRequired: true,
    ...extra
  });
}

function mapCloudflareError(errorCodes = []) {
  const codes = Array.isArray(errorCodes) ? errorCodes : [];

  if (codes.includes('missing-input-secret') || codes.includes('invalid-input-secret')) {
    return {
      status: 500,
      code: 'TURNSTILE_SERVER_ERROR',
      message: 'Security verification service is misconfigured. Please contact support.',
      turnstileReset: false
    };
  }

  if (codes.includes('timeout-or-duplicate')) {
    return {
      status: 403,
      code: 'TURNSTILE_TOKEN_EXPIRED',
      message: 'Security verification expired or was already used. Please verify again.',
      turnstileReset: true
    };
  }

  if (codes.includes('missing-input-response') || codes.includes('invalid-input-response')) {
    return {
      status: 403,
      code: 'TURNSTILE_INVALID_TOKEN',
      message: 'Security verification token is invalid. Please complete the check again.',
      turnstileReset: true
    };
  }

  if (codes.includes('bad-request')) {
    return {
      status: 400,
      code: 'TURNSTILE_BAD_REQUEST',
      message: 'Unable to validate security verification request. Please try again.',
      turnstileReset: true
    };
  }

  return {
    status: 403,
    code: 'TURNSTILE_VERIFICATION_FAILED',
    message: 'Security verification failed. Please complete the check and try again.',
    turnstileReset: true
  };
}

/**
 * Verifies a Cloudflare Turnstile token against Cloudflare's Siteverify API.
 */
async function verifyTokenWithCloudflare({
  token,
  secretKey,
  remoteip,
  idempotencyKey,
  fetchFn = globalThis.fetch
}) {
  if (typeof fetchFn !== 'function') {
    throw new Error('Fetch implementation is unavailable for Turnstile siteverify.');
  }

  const formBody = new URLSearchParams();
  formBody.append('secret', secretKey);
  formBody.append('response', token);
  if (remoteip) {
    formBody.append('remoteip', remoteip);
  }
  if (idempotencyKey) {
    formBody.append('idempotency_key', idempotencyKey);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetchFn(SITEVERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: formBody.toString(),
      signal: controller.signal
    });

    if (!response.ok) {
      return {
        success: false,
        httpStatus: response.status,
        'error-codes': ['internal-error']
      };
    }

    return await response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Factory creating an Express middleware that enforces Cloudflare Turnstile verification.
 */
function createTurnstileMiddleware(options = {}) {
  const getSecretKey = () =>
    options.secretKey !== undefined ? options.secretKey : process.env.TURNSTILE_SECRET_KEY;

  const getExpectedHostnames = () => {
    const raw = options.expectedHostname !== undefined
      ? options.expectedHostname
      : process.env.TURNSTILE_EXPECTED_HOSTNAME;
    if (!raw || typeof raw !== 'string') return [];
    return raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
  };

  return async function turnstileVerificationMiddleware(req, res, next) {
    const secretKey = typeof getSecretKey() === 'string' ? getSecretKey().trim() : '';
    if (!secretKey) {
      return sendTurnstileError(
        res,
        503,
        'Security verification is not configured on the server. Please try again later.',
        'TURNSTILE_NOT_CONFIGURED'
      );
    }

    const token = extractTurnstileToken(req);
    if (token && typeof token === 'object' && token.invalidType) {
      return sendTurnstileError(
        res,
        400,
        'Invalid security verification token format. Please try again.',
        'TURNSTILE_INVALID_TOKEN',
        { turnstileReset: true }
      );
    }

    if (!token) {
      return sendTurnstileError(
        res,
        400,
        'Please complete the security verification check before submitting.',
        'TURNSTILE_MISSING_TOKEN'
      );
    }

    if (token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {
      return sendTurnstileError(
        res,
        400,
        'Invalid security verification token. Please refresh and try again.',
        'TURNSTILE_INVALID_TOKEN',
        { turnstileReset: true }
      );
    }

    const now = Date.now();
    pruneExpiredTokens(now);
    const tokenHash = hashToken(token);

    if (usedTokenCache.has(tokenHash) || inFlightTokenHashes.has(tokenHash)) {
      return sendTurnstileError(
        res,
        403,
        'This security verification token has already been used. Please verify again.',
        'TURNSTILE_TOKEN_REUSED',
        { turnstileReset: true }
      );
    }

    inFlightTokenHashes.add(tokenHash);

    try {
      const result = await verifyTokenWithCloudflare({
        token,
        secretKey,
        remoteip: extractClientIp(req),
        idempotencyKey: crypto.randomUUID ? crypto.randomUUID() : undefined,
        fetchFn: options.fetchFn || globalThis.fetch
      });

      if (!result || result.success !== true) {
        const errorCodes = result?.['error-codes'] || [];
        if (errorCodes.includes('timeout-or-duplicate')) {
          usedTokenCache.set(tokenHash, Date.now() + TOKEN_TTL_MS);
        }
        const mapped = mapCloudflareError(errorCodes);
        return sendTurnstileError(res, mapped.status, mapped.message, mapped.code, {
          turnstileReset: mapped.turnstileReset
        });
      }

      // Mark verified token as consumed immediately to prevent local replay attacks
      usedTokenCache.set(tokenHash, Date.now() + TOKEN_TTL_MS);

      const expectedHostnames = getExpectedHostnames();
      if (expectedHostnames.length > 0 && result.hostname) {
        const verifiedHost = String(result.hostname).trim().toLowerCase();
        if (!expectedHostnames.includes(verifiedHost)) {
          return sendTurnstileError(
            res,
            403,
            'Security verification hostname mismatch. Please reload the page and try again.',
            'TURNSTILE_HOSTNAME_MISMATCH',
            { turnstileReset: true }
          );
        }
      }

      if (options.expectedAction && result.action && result.action !== options.expectedAction) {
        return sendTurnstileError(
          res,
          403,
          'Security verification action mismatch. Please try again.',
          'TURNSTILE_ACTION_MISMATCH',
          { turnstileReset: true }
        );
      }

      req.turnstile = {
        verified: true,
        challenge_ts: result.challenge_ts || null,
        hostname: result.hostname || null,
        action: result.action || null
      };

      return next();
    } catch (err) {
      console.error('[Turnstile] Verification error:', err?.message || err);
      return sendTurnstileError(
        res,
        503,
        'Security verification service timed out or is unreachable. Please try again.',
        'TURNSTILE_UNAVAILABLE',
        { turnstileReset: true }
      );
    } finally {
      inFlightTokenHashes.delete(tokenHash);
    }
  };
}

const verifyTurnstile = createTurnstileMiddleware();

export {
  SITEVERIFY_URL,
  verifyTurnstile,
  createTurnstileMiddleware,
  verifyTokenWithCloudflare,
  clearUsedTokenCache,
  extractTurnstileToken
};
