import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { Resend } from 'resend';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import dns from 'dns';
import { db } from '../database/db.js';
import {
  renderAccountActivatedTemplate,
  renderAvailabilityAlertTemplate,
  renderCustomerInvitationTemplate,
  renderEmiDueReminderTemplate,
  renderEmiOverdueTemplate,
  renderInstallationUpdateTemplate,
  renderPasswordChangedTemplate,
  renderPasswordResetTemplate,
  renderPaymentReceiptTemplate,
  renderWorkerInvitationTemplate
} from './emailTemplates.js';

// Force IPv4 first to prevent ENETUNREACH errors on cloud hosts
if (dns.setDefaultResultOrder) {
  dns.setDefaultResultOrder('ipv4first');
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env') });
dotenv.config();

export const VALID_EMAIL_PROVIDERS = ['auto', 'resend', 'gmail', 'relay', 'brevo'];

const EMAIL_LOG_COLLECTION = 'email_notifications';
const MAX_EMAIL_LOGS = 500;
const inFlightDeliveries = new Map();

function normalizeProvider(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'smtp' || val === 'nodemailer' || val === 'gmail_smtp') return 'gmail';
  if (VALID_EMAIL_PROVIDERS.includes(val)) return val;
  return 'auto';
}

function sanitizeIdempotencyKey(rawKey) {
  if (!rawKey) return `eml-${crypto.randomUUID()}`;
  return String(rawKey)
    .trim()
    .replace(/[^a-zA-Z0-9._:/@-]/g, '_')
    .slice(0, 250);
}

function formatProviderDisplayName(channelKey) {
  switch (channelKey) {
    case 'resend':
      return 'Resend HTTPS API';
    case 'relay':
      return 'Google Apps Script HTTPS Relay';
    case 'brevo':
      return 'Brevo HTTPS API';
    case 'gmail':
    default:
      return 'Direct Gmail SMTP';
  }
}

function redactSensitiveText(text) {
  if (!text) return '';
  return String(text)
    .replace(/re_[A-Za-z0-9_]{8,}/g, '[REDACTED_RESEND_KEY]')
    .replace(/xkeysib-[A-Za-z0-9-]{8,}/g, '[REDACTED_BREVO_KEY]')
    .replace(/whsec_[A-Za-z0-9+/=]{6,}/g, '[REDACTED_WEBHOOK_SECRET]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 400);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getAppBaseUrl(baseUrl) {
  return (baseUrl || process.env.APP_URL || process.env.FRONTEND_URL || 'https://mrs-solar-yj6e.vercel.app').replace(/\/$/, '');
}

/**
 * Retrieve dynamic email configurations from database settings with process.env override/fallback.
 */
export async function getEmailConfig({ providerOverride } = {}) {
  let dbConfig = null;
  try {
    dbConfig = await db.findOne('settings', { key: 'email' });
  } catch {
    // Database query fallback
  }

  const relayUrl = (dbConfig?.relayUrl || process.env.GMAIL_RELAY_URL || '').trim();
  const brevoApiKey = (dbConfig?.brevoApiKey || process.env.BREVO_API_KEY || '').trim();
  const resendApiKey = (dbConfig?.resendApiKey || process.env.RESEND_API_KEY || '').trim();
  const resendFromEmail = (
    dbConfig?.resendFromEmail ||
    process.env.RESEND_FROM_EMAIL ||
    'MRS Associates Solar <onboarding@resend.dev>'
  ).trim();
  const senderEmail = (dbConfig?.senderEmail || process.env.EMAIL_USER || 'mrsassociates19@gmail.com').trim();
  const rawPass = process.env.EMAIL_PASS || process.env.GMAIL_APP_PASSWORD || 'vapjyjdezglprkbp';
  const senderPass = typeof rawPass === 'string' ? rawPass.replace(/\s+/g, '') : 'vapjyjdezglprkbp';
  const hasGmailPassConfigured = Boolean((process.env.EMAIL_PASS || process.env.GMAIL_APP_PASSWORD || '').trim());

  const envProvider = process.env.EMAIL_PROVIDER ? normalizeProvider(process.env.EMAIL_PROVIDER) : '';
  const dbProvider = dbConfig?.provider ? normalizeProvider(dbConfig.provider) : '';
  const selectedProvider = normalizeProvider(
    providerOverride || envProvider || dbProvider || 'auto'
  );

  const fallbackEnabled =
    process.env.EMAIL_FALLBACK_ENABLED !== 'false' && dbConfig?.fallbackEnabled !== false;

  const channelPlan = resolveChannelPlan({
    selectedProvider,
    fallbackEnabled,
    relayUrl,
    resendApiKey,
    brevoApiKey
  });

  const primaryChannel = channelPlan[0] || 'gmail';
  const activeMethod = formatProviderDisplayName(primaryChannel);

  return {
    selectedProvider,
    fallbackEnabled,
    channelPlan,
    relayUrl,
    brevoApiKey,
    resendApiKey,
    resendFromEmail,
    resendWebhookSecretConfigured: Boolean((process.env.RESEND_WEBHOOK_SECRET || '').trim()),
    senderEmail,
    senderPass,
    hasGmailPassConfigured,
    activeMethod
  };
}

export function resolveChannelPlan({
  selectedProvider = 'auto',
  fallbackEnabled = true,
  relayUrl = '',
  resendApiKey = '',
  brevoApiKey = ''
} = {}) {
  const availableOptional = [];
  if (resendApiKey) availableOptional.push('resend');
  if (relayUrl) availableOptional.push('relay');
  if (brevoApiKey) availableOptional.push('brevo');

  let plan = [];

  if (selectedProvider === 'resend') {
    plan.push('resend');
    if (fallbackEnabled) {
      if (relayUrl) plan.push('relay');
      if (brevoApiKey) plan.push('brevo');
      plan.push('gmail');
    }
  } else if (selectedProvider === 'gmail') {
    if (relayUrl) plan.push('relay');
    plan.push('gmail');
    if (fallbackEnabled) {
      if (resendApiKey) plan.push('resend');
      if (brevoApiKey) plan.push('brevo');
    }
  } else if (selectedProvider === 'relay') {
    if (relayUrl) plan.push('relay');
    if (fallbackEnabled) {
      if (resendApiKey) plan.push('resend');
      if (brevoApiKey) plan.push('brevo');
      plan.push('gmail');
    }
  } else if (selectedProvider === 'brevo') {
    if (brevoApiKey) plan.push('brevo');
    if (fallbackEnabled) {
      if (resendApiKey) plan.push('resend');
      if (relayUrl) plan.push('relay');
      plan.push('gmail');
    }
  } else {
    // 'auto' mode: HTTPS relays / APIs first, Direct Gmail SMTP preserved as reliable fallback
    if (relayUrl) plan.push('relay');
    if (resendApiKey) plan.push('resend');
    if (brevoApiKey) plan.push('brevo');
    plan.push('gmail');
  }

  return Array.from(new Set(plan));
}

/**
 * Sends email via Google Apps Script Web App HTTPS Relay (Port 443)
 */
async function sendViaGoogleRelay(relayUrl, mailOptions) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(relayUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: mailOptions.to,
        subject: mailOptions.subject,
        html: mailOptions.html,
        name: 'MRS ASSOCIATES SOLAR'
      }),
      redirect: 'follow',
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (res.ok && (data.success || text.includes('success'))) {
      return {
        success: true,
        providerKey: 'relay',
        method: 'Google Apps Script HTTPS Relay',
        messageId: data.messageId || `RELAY-${Date.now()}`
      };
    }

    const err = new Error(
      text.includes('Terms of Service')
        ? 'Google Apps Script URL restricted. Falling back to next mail channel.'
        : data.error || `Relay returned status ${res.status}: ${text.slice(0, 120)}`
    );
    err.retryable = res.status >= 500 || res.status === 429;
    throw err;
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('Google Apps Script relay timed out after 12s');
      timeoutErr.retryable = true;
      throw timeoutErr;
    }
    if (err.retryable === undefined) err.retryable = true;
    throw err;
  }
}

/**
 * Sends email via Brevo HTTP API (Port 443)
 */
async function sendViaBrevo(apiKey, senderEmail, mailOptions) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'api-key': apiKey
      },
      body: JSON.stringify({
        sender: { name: 'MRS Associates Solar', email: senderEmail || 'mrsassociates19@gmail.com' },
        to: [{ email: mailOptions.to }],
        subject: mailOptions.subject,
        htmlContent: mailOptions.html,
        textContent: mailOptions.text || undefined
      }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    const data = await res.json().catch(() => ({}));
    if (res.status === 201 || res.status === 200) {
      return {
        success: true,
        providerKey: 'brevo',
        method: 'Brevo HTTPS API',
        messageId: data.messageId || `BREVO-${Date.now()}`
      };
    }

    const err = new Error(data.message || `Brevo returned HTTP ${res.status}`);
    err.statusCode = res.status;
    err.retryable = res.status === 429 || res.status >= 500;
    throw err;
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.retryable === undefined) err.retryable = true;
    throw err;
  }
}

/**
 * Sends email via official Resend SDK / HTTPS API with Idempotency-Key support.
 */
async function sendViaResend(apiKey, mailOptions, config, meta = {}) {
  if (!apiKey) {
    const missingErr = new Error('RESEND_API_KEY is not configured');
    missingErr.statusCode = 401;
    missingErr.retryable = false;
    throw missingErr;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  const fromAddress =
    mailOptions.resendFrom ||
    config.resendFromEmail ||
    'MRS Associates Solar <onboarding@resend.dev>';

  const payload = {
    from: fromAddress,
    to: Array.isArray(mailOptions.to) ? mailOptions.to : [mailOptions.to],
    subject: mailOptions.subject,
    html: mailOptions.html
  };
  if (mailOptions.text) payload.text = mailOptions.text;
  if (config.senderEmail && config.senderEmail.includes('@')) {
    payload.replyTo = config.senderEmail;
  }
  if (meta.templateType) {
    payload.tags = [
      { name: 'template', value: String(meta.templateType).toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 64) }
    ];
  }

  const requestOptions = {
    signal: controller.signal
  };
  if (meta.idempotencyKey) {
    requestOptions.idempotencyKey = sanitizeIdempotencyKey(meta.idempotencyKey);
  }

  try {
    let data = null;
    let error = null;

    if (typeof meta.resendFetchFn === 'function') {
      const headers = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      };
      if (requestOptions.idempotencyKey) {
        headers['Idempotency-Key'] = requestOptions.idempotencyKey;
      }
      const res = await meta.resendFetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const parsed = await res.json().catch(() => ({}));
      if (res.ok) {
        data = parsed;
      } else {
        error = { statusCode: res.status, message: parsed.message || `Resend returned HTTP ${res.status}` };
      }
    } else {
      const resendClient = new Resend(apiKey);
      const response = await resendClient.emails.send(payload, requestOptions);
      data = response?.data || null;
      error = response?.error || null;
    }

    clearTimeout(timeoutId);

    if (error) {
      const statusCode = Number(error.statusCode) || 0;
      const err = new Error(error.message || `Resend returned HTTP ${statusCode || 'error'}`);
      err.statusCode = statusCode;
      err.retryable = !statusCode || statusCode === 429 || statusCode >= 500;
      throw err;
    }

    return {
      success: true,
      providerKey: 'resend',
      method: 'Resend HTTPS API',
      messageId: data?.id || `RESEND-${Date.now()}`
    };
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('Resend API request timed out after 10s');
      timeoutErr.retryable = true;
      throw timeoutErr;
    }
    if (err.retryable === undefined) {
      err.retryable = !err.statusCode || err.statusCode === 429 || err.statusCode >= 500;
    }
    throw err;
  }
}

/**
 * Sends email via Direct SMTP (Gmail Nodemailer) with short timeouts so it never hangs.
 */
async function sendViaDirectSmtp(mailOptions, config, meta = {}) {
  if (typeof meta.smtpTransportFn === 'function') {
    const info = await meta.smtpTransportFn(mailOptions, config);
    return {
      success: true,
      providerKey: 'gmail',
      method: 'Direct Gmail SMTP (Mock/Injected)',
      messageId: info?.messageId || `SMTP-${Date.now()}`
    };
  }

  const attempts = [
    { port: 465, secure: true, name: 'Port 465 SSL' },
    { port: 587, secure: false, name: 'Port 587 TLS' }
  ];

  let lastErr = null;
  for (const tier of attempts) {
    try {
      const transporter = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: tier.port,
        secure: tier.secure,
        family: 4,
        auth: { user: config.senderEmail, pass: config.senderPass },
        connectionTimeout: 4000,
        greetingTimeout: 4000,
        socketTimeout: 5000,
        tls: { rejectUnauthorized: false }
      });

      const info = await transporter.sendMail({
        from: mailOptions.from || `"MRS Associates Solar" <${config.senderEmail}>`,
        to: mailOptions.to,
        subject: mailOptions.subject,
        html: mailOptions.html,
        text: mailOptions.text
      });
      return {
        success: true,
        providerKey: 'gmail',
        method: `Direct Gmail SMTP (${tier.name})`,
        messageId: info.messageId || `SMTP-${Date.now()}`
      };
    } catch (err) {
      lastErr = err;
      console.warn(`[Email] Direct SMTP attempt (${tier.name}) error:`, err.message);
    }
  }

  let errMsg = lastErr ? lastErr.message : 'SMTP connection failed';
  if (errMsg.includes('timeout') || errMsg.includes('ETIMEDOUT') || errMsg.includes('ESOCKETTIMEDOUT') || errMsg.includes('ENETUNREACH')) {
    errMsg = 'Cloud host blocked outbound SMTP (Ports 465/587). Use Resend API, Brevo API, or Google Apps Script Relay.';
  } else if (errMsg.includes('534-5.7.9') || errMsg.includes('Invalid login') || errMsg.includes('Username and Password not accepted')) {
    errMsg = 'Google blocked SMTP login: 16-character Gmail App Password required.';
  }

  const smtpErr = new Error(errMsg);
  smtpErr.retryable = false; // Both 465 and 587 were already tried
  throw smtpErr;
}

async function upsertEmailDeliveryLog(logData) {
  try {
    const existingByLogId = logData.logId
      ? await db.findOne(EMAIL_LOG_COLLECTION, { logId: logData.logId }).catch(() => null)
      : null;

    if (existingByLogId && existingByLogId._id) {
      await db.updateOne(EMAIL_LOG_COLLECTION, { _id: existingByLogId._id }, logData);
    } else {
      await db.create(EMAIL_LOG_COLLECTION, logData);

      // Keep collection bounded cleanly
      const allLogs = await db.find(EMAIL_LOG_COLLECTION).catch(() => []);
      if (Array.isArray(allLogs) && allLogs.length > MAX_EMAIL_LOGS) {
        const overflow = [...allLogs]
          .sort((a, b) => new Date(a.sentAt || 0) - new Date(b.sentAt || 0))
          .slice(0, allLogs.length - MAX_EMAIL_LOGS);
        await Promise.all(
          overflow.map((row) => db.deleteOne(EMAIL_LOG_COLLECTION, { _id: row._id }).catch(() => {}))
        );
      }
    }
  } catch (logErr) {
    console.warn('[Email] Could not persist delivery log:', logErr?.message);
  }
}

/**
 * Universal dispatcher with:
 * - Active provider selection (`EMAIL_PROVIDER` / DB `settings.email.provider`)
 * - Preserved Gmail fallback
 * - Retries with Resend Idempotency-Key + local deduplication (prevents duplicate emails)
 * - Delivery status and failure logging in `email_notifications`
 */
export async function sendEmail(mailOptions, description = 'Email', meta = {}) {
  const targetEmail = String(Array.isArray(mailOptions?.to) ? mailOptions.to[0] : mailOptions?.to || '')
    .trim()
    .toLowerCase();

  if (!targetEmail || !targetEmail.includes('@')) {
    return { success: false, error: 'Valid recipient email address is required' };
  }

  const idempotencyKey = sanitizeIdempotencyKey(meta.idempotencyKey || meta.dedupeKey);
  const allowDuplicate = Boolean(meta.allowDuplicate);

  // 1. Check persisted idempotency record first (never send duplicate after success!)
  if (!allowDuplicate && (meta.idempotencyKey || meta.dedupeKey)) {
    try {
      const allLogs = await db.find(EMAIL_LOG_COLLECTION);
      const alreadySent = (allLogs || []).find(
        (l) =>
          l.idempotencyKey === idempotencyKey &&
          ['sent', 'delivered'].includes(String(l.deliveryStatus || '').toLowerCase())
      );
      if (alreadySent) {
        return {
          success: true,
          deduplicated: true,
          skippedDuplicate: true,
          providerKey: alreadySent.providerUsed,
          method: alreadySent.method || formatProviderDisplayName(alreadySent.providerUsed),
          messageId: alreadySent.providerMessageId,
          logId: alreadySent.logId
        };
      }
    } catch {}
  }

  // 2. Coalesce concurrent calls using the same idempotencyKey
  if (!allowDuplicate && (meta.idempotencyKey || meta.dedupeKey) && inFlightDeliveries.has(idempotencyKey)) {
    const existingResult = await inFlightDeliveries.get(idempotencyKey);
    return {
      ...existingResult,
      deduplicated: true,
      skippedDuplicate: Boolean(existingResult?.success)
    };
  }

  const runDelivery = async () => {
    const config = await getEmailConfig({ providerOverride: meta.providerOverride });
    const channelPlan = resolveChannelPlan({
      selectedProvider: meta.providerOverride ? normalizeProvider(meta.providerOverride) : config.selectedProvider,
      fallbackEnabled: meta.fallbackEnabled !== undefined ? Boolean(meta.fallbackEnabled) : config.fallbackEnabled,
      relayUrl: config.relayUrl,
      resendApiKey: config.resendApiKey,
      brevoApiKey: config.brevoApiKey
    });

    const maxRetries =
      meta.maxRetries !== undefined
        ? Math.max(0, Number(meta.maxRetries))
        : Math.max(0, Number(process.env.EMAIL_MAX_RETRIES ?? 2));
    const retryDelayMs =
      meta.retryDelayMs !== undefined
        ? Math.max(0, Number(meta.retryDelayMs))
        : Math.max(0, Number(process.env.EMAIL_RETRY_BASE_MS ?? 350));

    const errors = [];
    const attempts = [];
    const logId = meta.existingLogId || `EML-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const nowIso = new Date().toISOString();

    let finalResult = null;
    let primaryChannel = channelPlan[0] || 'gmail';

    for (let cIdx = 0; cIdx < channelPlan.length; cIdx++) {
      const channel = channelPlan[cIdx];
      const maxChannelAttempts = channel === 'gmail' ? 1 : 1 + maxRetries;

      for (let attemptNum = 1; attemptNum <= maxChannelAttempts; attemptNum++) {
        const startedAt = Date.now();
        try {
          let res;
          if (channel === 'resend') {
            res = await sendViaResend(config.resendApiKey, mailOptions, config, {
              ...meta,
              idempotencyKey
            });
          } else if (channel === 'relay') {
            res = await sendViaGoogleRelay(config.relayUrl, mailOptions);
          } else if (channel === 'brevo') {
            res = await sendViaBrevo(config.brevoApiKey, config.senderEmail, mailOptions);
          } else {
            res = await sendViaDirectSmtp(mailOptions, config, meta);
          }

          const durationMs = Date.now() - startedAt;
          attempts.push({
            attempt: attempts.length + 1,
            channel,
            method: res.method,
            success: true,
            durationMs,
            error: null,
            timestamp: new Date().toISOString()
          });

          finalResult = {
            ...res,
            fallbackUsed: channel !== primaryChannel,
            attemptCount: attempts.length,
            attempts,
            idempotencyKey,
            logId
          };
          console.log(`[Email] ${description} delivered to ${targetEmail} via ${res.method}${finalResult.fallbackUsed ? ' (fallback)' : ''}`);
          break;
        } catch (err) {
          const durationMs = Date.now() - startedAt;
          const cleanErr = redactSensitiveText(err?.message || 'Delivery attempt failed');
          attempts.push({
            attempt: attempts.length + 1,
            channel,
            method: formatProviderDisplayName(channel),
            success: false,
            durationMs,
            error: cleanErr,
            timestamp: new Date().toISOString()
          });
          errors.push(`${formatProviderDisplayName(channel)} (#${attemptNum}): ${cleanErr}`);
          console.warn(`[Email] ${formatProviderDisplayName(channel)} attempt ${attemptNum}/${maxChannelAttempts} failed: ${cleanErr}`);

          if (err?.retryable && attemptNum < maxChannelAttempts) {
            if (retryDelayMs > 0) {
              await sleep(retryDelayMs * attemptNum);
            }
            continue;
          }
          break;
        }
      }

      if (finalResult) break;
    }

    const combinedError = errors.join(' -> ');

    if (!meta.skipLogPersistence) {
      await upsertEmailDeliveryLog({
        logId,
        idempotencyKey,
        recipientEmail: targetEmail,
        recipientName: meta.recipientName || '',
        recipientRole: meta.recipientRole || 'User',
        targetId: meta.targetId || '',
        subject: String(mailOptions.subject || description).slice(0, 220),
        templateType: meta.templateType || 'SYSTEM_EMAIL',
        description,
        requestedProvider: config.selectedProvider,
        providerUsed: finalResult ? finalResult.providerKey : primaryChannel,
        method: finalResult ? finalResult.method : formatProviderDisplayName(primaryChannel),
        providerMessageId: finalResult?.messageId || null,
        deliveryStatus: finalResult ? 'sent' : 'failed',
        fallbackUsed: Boolean(finalResult?.fallbackUsed),
        attemptCount: attempts.length,
        attempts,
        error: finalResult ? null : combinedError,
        failureReason: finalResult ? null : combinedError,
        retryable: !finalResult,
        replayPayload: meta.replayPayload || null,
        sentAt: nowIso,
        lastAttemptAt: new Date().toISOString()
      });
    }

    if (finalResult) {
      return finalResult;
    }

    console.error(`[Email] Delivery failed for ${targetEmail}:`, combinedError);
    return {
      success: false,
      error: combinedError,
      providerKey: primaryChannel,
      method: formatProviderDisplayName(primaryChannel),
      attemptCount: attempts.length,
      attempts,
      idempotencyKey,
      logId
    };
  };

  const deliveryPromise = runDelivery();
  if (!allowDuplicate && (meta.idempotencyKey || meta.dedupeKey)) {
    inFlightDeliveries.set(idempotencyKey, deliveryPromise);
  }

  try {
    return await deliveryPromise;
  } finally {
    if (inFlightDeliveries.get(idempotencyKey) === deliveryPromise) {
      inFlightDeliveries.delete(idempotencyKey);
    }
  }
}

/**
 * Verifies Svix/Resend webhook signature and processes delivery lifecycle events.
 * Uses official `Resend.webhooks.verify` (Svix HMAC-SHA256 + timestamp validation).
 */
export async function verifyAndProcessResendWebhook({
  rawBody,
  headers = {},
  webhookSecret = process.env.RESEND_WEBHOOK_SECRET
} = {}) {
  const configuredSecret = String(webhookSecret || '').trim();
  if (!configuredSecret) {
    return { ok: false, statusCode: 503, error: 'RESEND_WEBHOOK_SECRET is not configured' };
  }

  const svixId = String(headers['svix-id'] || headers['webhook-id'] || '').trim();
  const svixTimestamp = String(headers['svix-timestamp'] || headers['webhook-timestamp'] || '').trim();
  const svixSignature = String(headers['svix-signature'] || headers['webhook-signature'] || '').trim();

  if (!svixId || !svixTimestamp || !svixSignature || typeof rawBody !== 'string' || !rawBody.length) {
    return { ok: false, statusCode: 401, error: 'Missing required webhook signature headers or raw payload' };
  }

  let verifiedPayload = null;
  try {
    const resendClient = new Resend(process.env.RESEND_API_KEY || 're_webhook_verifier');
    verifiedPayload = resendClient.webhooks.verify({
      payload: rawBody,
      headers: {
        id: svixId,
        timestamp: svixTimestamp,
        signature: svixSignature
      },
      webhookSecret: configuredSecret
    });
  } catch (err) {
    return { ok: false, statusCode: 401, error: 'Invalid or expired webhook signature' };
  }

  const eventType = String(verifiedPayload?.type || '').trim();
  const data = verifiedPayload?.data || {};
  const emailId = String(data.email_id || data.id || '').trim();
  const eventTimestamp = verifiedPayload?.created_at || new Date().toISOString();

  const statusMap = {
    'email.sent': 'sent',
    'email.delivered': 'delivered',
    'email.delivery_delayed': 'delayed',
    'email.bounced': 'bounced',
    'email.complained': 'complained',
    'email.failed': 'failed'
  };
  const nextStatus = statusMap[eventType] || null;

  let matchedLog = null;
  try {
    if (emailId) {
      const allLogs = await db.find(EMAIL_LOG_COLLECTION);
      matchedLog = (allLogs || []).find((l) => l.providerMessageId === emailId);
    }

    if (matchedLog) {
      const existingEvents = Array.isArray(matchedLog.webhookEvents) ? matchedLog.webhookEvents : [];
      if (existingEvents.some((ev) => ev.svixId === svixId)) {
        return {
          ok: true,
          statusCode: 200,
          duplicateWebhook: true,
          eventType,
          emailId,
          logId: matchedLog.logId
        };
      }

      const failureDetail =
        data?.bounce?.message ||
        data?.failed?.reason ||
        data?.reason ||
        (eventType === 'email.bounced' ? 'Recipient address bounced' : eventType === 'email.complained' ? 'Recipient marked as spam complaint' : null);

      const updatedEvents = [
        ...existingEvents.slice(-15),
        { svixId, eventType, timestamp: eventTimestamp, detail: failureDetail ? redactSensitiveText(failureDetail) : null }
      ];

      await db.updateOne(EMAIL_LOG_COLLECTION, { _id: matchedLog._id }, {
        deliveryStatus: nextStatus || matchedLog.deliveryStatus,
        deliveredAt: eventType === 'email.delivered' ? eventTimestamp : matchedLog.deliveredAt || null,
        failureReason: failureDetail ? redactSensitiveText(failureDetail) : matchedLog.failureReason || null,
        error: failureDetail ? redactSensitiveText(failureDetail) : matchedLog.error || null,
        webhookEvents: updatedEvents,
        lastUpdatedAt: new Date().toISOString()
      });

      if (['email.bounced', 'email.complained', 'email.failed'].includes(eventType)) {
        await db.create('notifications', {
          role: 'admin',
          type: 'EMAIL_DELIVERY_FAILURE',
          title: `⚠️ Email Delivery Issue (${eventType.replace('email.', '').toUpperCase()})`,
          message: `Email to ${matchedLog.recipientEmail} [${matchedLog.templateType}] reported ${eventType}${failureDetail ? `: ${redactSensitiveText(failureDetail)}` : ''}.`,
          read: false,
          createdAt: new Date().toISOString()
        }).catch(() => {});
      }

      return {
        ok: true,
        statusCode: 200,
        processed: true,
        matchedLog: true,
        logId: matchedLog.logId,
        eventType,
        emailId,
        deliveryStatus: nextStatus || matchedLog.deliveryStatus
      };
    }
  } catch (err) {
    console.warn('[Email Webhook] Storage update warning:', err?.message);
  }

  return {
    ok: true,
    statusCode: 200,
    processed: true,
    matchedLog: false,
    eventType,
    emailId,
    deliveryStatus: nextStatus || eventType
  };
}

/**
 * Safely retries a failed email log entry ONLY if it has not already succeeded/delivered.
 */
export async function retryFailedEmailDelivery(idOrLogId, options = {}) {
  const logRecord =
    (await db.findOne(EMAIL_LOG_COLLECTION, { logId: idOrLogId })) ||
    (await db.findOne(EMAIL_LOG_COLLECTION, { _id: idOrLogId }));

  if (!logRecord) {
    return { found: false, success: false, message: 'Email delivery log not found' };
  }

  const currentStatus = String(logRecord.deliveryStatus || '').toLowerCase();
  if (currentStatus === 'sent' || currentStatus === 'delivered') {
    return {
      found: true,
      success: false,
      duplicateBlocked: true,
      message: 'Email has already been delivered or sent; duplicate retry prevented.',
      log: logRecord
    };
  }

  const targetEmail = logRecord.recipientEmail;
  if (!targetEmail || !targetEmail.includes('@')) {
    return { found: true, success: false, message: 'Log does not have a valid recipient email' };
  }

  let mailOptions = null;
  let replayTemplate = logRecord.templateType;

  // Reconstruct safe message payload without ever storing passwords or secrets
  if (replayTemplate === 'INVITATION_CUSTOMER' || replayTemplate === 'INVITATION_WORKER') {
    const invitations = await db.find('account_invitations').catch(() => []);
    const activeInvite = (invitations || [])
      .filter((i) => i.targetId === logRecord.targetId && i.status === 'pending')
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))[0];

    if (!activeInvite) {
      return {
        found: true,
        success: false,
        message: 'No active pending invitation token found to safely retry this invitation.'
      };
    }

    const activationLink = `${getAppBaseUrl()}/activate?token=${encodeURIComponent(activeInvite.token)}`;
    const isWorker = replayTemplate === 'INVITATION_WORKER';
    const tpl = isWorker
      ? renderWorkerInvitationTemplate({
          fullName: activeInvite.fullName,
          registrationId: activeInvite.targetId,
          recipientEmail: targetEmail,
          activationLink,
          invitedByName: activeInvite.createdByName || 'Operations Team',
          invitedByRole: activeInvite.createdByRole || 'Manager'
        })
      : renderCustomerInvitationTemplate({
          fullName: activeInvite.fullName,
          registrationId: activeInvite.targetId,
          recipientEmail: targetEmail,
          activationLink,
          invitedByName: activeInvite.createdByName || 'Operations Team',
          invitedByRole: activeInvite.createdByRole || 'Manager'
        });

    mailOptions = { to: targetEmail, subject: tpl.subject, html: tpl.html, text: tpl.text };
  } else if (logRecord.replayPayload && logRecord.replayPayload.html) {
    mailOptions = {
      to: targetEmail,
      subject: logRecord.replayPayload.subject || logRecord.subject,
      html: logRecord.replayPayload.html,
      text: logRecord.replayPayload.text
    };
  } else {
    return {
      found: true,
      success: false,
      message: 'This delivery log cannot be replayed directly (use Resend Invite / Forgot Password to issue a fresh token).'
    };
  }

  const nextRetryNumber = Number(logRecord.attemptCount || 1) + 1;
  const retryIdempotencyKey = `${logRecord.idempotencyKey}:manual-${nextRetryNumber}`;

  const result = await sendEmail(mailOptions, `Retry: ${logRecord.description || logRecord.subject}`, {
    ...options,
    idempotencyKey: retryIdempotencyKey,
    existingLogId: logRecord.logId,
    recipientName: logRecord.recipientName,
    recipientRole: logRecord.recipientRole,
    targetId: logRecord.targetId,
    templateType: logRecord.templateType,
    replayPayload: logRecord.replayPayload || null
  });

  // Preserve primary idempotencyKey alongside retry result so future duplicate calls remain blocked
  if (result.success) {
    const saved = await db.findOne(EMAIL_LOG_COLLECTION, { logId: logRecord.logId }).catch(() => null);
    if (saved?._id) {
      await db.updateOne(EMAIL_LOG_COLLECTION, { _id: saved._id }, {
        idempotencyKey: logRecord.idempotencyKey,
        retriedFromStatus: currentStatus
      }).catch(() => {});
    }
  }

  return { found: true, ...result };
}

/**
 * Sends a formal payment receipt email to the customer
 */
export async function sendReceiptEmail(payment, customer, recipientEmail = null, options = {}) {
  const targetEmail = String(recipientEmail || customer?.email || '').trim().toLowerCase();
  if (!targetEmail || !targetEmail.includes('@') || !targetEmail.includes('.')) {
    console.log(`[Email] No recipient email address provided for customer ${customer?.fullName || customer?.customerId}. Skipping email receipt.`);
    return { success: false, reason: 'No recipient email address provided', skipped: true };
  }

  const emiAmount = Number(payment.baseEmiAmount || payment.emiAmount || 0);
  const lateFee = Number(payment.lateFeePaid || payment.lateFee || 0);
  let paidAmount = Number(payment.paidAmount);
  if (!paidAmount || isNaN(paidAmount) || paidAmount <= 0) {
    paidAmount = Math.round((emiAmount + lateFee) * 100) / 100;
  }
  const interest = Number(payment.interestPaid || 0);
  const principal = Number(payment.principalPaid || 0);
  const referralDiscountApplied = Number(payment.referralDiscountApplied || 0);
  const netPaidByCustomer = payment.netPaidByCustomer !== undefined ? Number(payment.netPaidByCustomer) : null;

  const tpl = renderPaymentReceiptTemplate({
    customer,
    payment,
    paidAmount,
    emiAmount,
    lateFee,
    interest,
    principal,
    referralDiscountApplied,
    netPaidByCustomer
  });

  const mailOptions = {
    from: `"MRS Associates Solar" <${(process.env.EMAIL_USER || 'mrsassociates19@gmail.com').trim()}>`,
    to: targetEmail,
    subject: tpl.subject,
    html: tpl.html,
    text: tpl.text
  };

  return await sendEmail(mailOptions, `Receipt (EMI #${payment.emiNumber})`, {
    ...options,
    recipientName: customer?.fullName || payment.customerName || 'Customer',
    recipientRole: 'Customer',
    targetId: customer?.customerId || payment.customerId,
    templateType: 'PAYMENT_RECEIPT',
    idempotencyKey: options.idempotencyKey || (payment.receiptId ? `receipt:${payment.receiptId}:${targetEmail}` : undefined),
    replayPayload: { subject: tpl.subject, html: tpl.html, text: tpl.text }
  });
}

/**
 * Sends a branded solar installation progress / commissioning update email to the customer
 */
export async function sendInstallationUpdateEmail({
  to = null,
  customer,
  project = {},
  stageTitle,
  milestoneStatus = 'Updated',
  completionPct = 0,
  updateSummary = '',
  updatedBy = 'MRS SOLAR Field Team',
  baseUrl = null,
  ...options
}) {
  const targetEmail = String(to || customer?.email || '').trim().toLowerCase();
  if (!targetEmail || !targetEmail.includes('@') || !targetEmail.includes('.')) {
    return { success: false, reason: 'No valid recipient email address provided', skipped: true };
  }

  const tpl = renderInstallationUpdateTemplate({
    customer,
    project,
    stageTitle,
    milestoneStatus,
    completionPct,
    updateSummary,
    updatedBy,
    baseUrl
  });

  const projectId = project?.projectId || customer?.customerId || 'SOLAR-PRJ';
  const stageHash = crypto
    .createHash('sha1')
    .update(`${projectId}:${stageTitle}:${milestoneStatus}:${completionPct}`)
    .digest('hex')
    .slice(0, 12);

  return await sendEmail(
    {
      from: `"MRS Associates Solar" <${(process.env.EMAIL_USER || 'mrsassociates19@gmail.com').trim()}>`,
      to: targetEmail,
      subject: tpl.subject,
      html: tpl.html,
      text: tpl.text
    },
    `Installation Update (${projectId}: ${stageTitle})`,
    {
      ...options,
      recipientName: customer?.fullName || project?.customerName || 'Customer',
      recipientRole: 'Customer',
      targetId: customer?.customerId || project?.customerId || projectId,
      templateType: 'INSTALLATION_UPDATE',
      idempotencyKey: options.idempotencyKey || `install:${projectId}:${stageHash}:${targetEmail}`,
      replayPayload: { subject: tpl.subject, html: tpl.html, text: tpl.text }
    }
  );
}

/**
 * Sends an EMI due-date reminder email to the customer
 */
export async function sendDueReminderEmail(customer, emi, options = {}) {
  const targetEmail = String(customer?.email || '').trim().toLowerCase();
  if (!targetEmail || !targetEmail.includes('@') || !targetEmail.includes('.')) {
    return { success: false, reason: 'No valid recipient email address' };
  }

  const emiAmount = Number(emi.emiAmount || 0);
  const daysUntilDue = options.daysUntilDue !== undefined
    ? Number(options.daysUntilDue)
    : Math.ceil((new Date(emi.dueDate) - new Date()) / (1000 * 60 * 60 * 24));
  const isToday = daysUntilDue <= 0;

  const tpl = renderEmiDueReminderTemplate({ customer, emi, emiAmount, daysUntilDue, isToday });

  return await sendEmail(
    {
      from: `"MRS Associates Solar" <${(process.env.EMAIL_USER || 'mrsassociates19@gmail.com').trim()}>`,
      to: targetEmail,
      subject: tpl.subject,
      html: tpl.html,
      text: tpl.text
    },
    `Due Reminder (EMI #${emi.emiNumber})`,
    {
      ...options,
      recipientName: customer.fullName,
      recipientRole: 'Customer',
      targetId: customer.customerId,
      templateType: 'EMI_DUE_REMINDER',
      idempotencyKey: options.idempotencyKey || `due:${customer.customerId}:${emi.emiNumber}:${emi.dueDate}:${isToday ? 'today' : `${daysUntilDue}d`}`,
      replayPayload: { subject: tpl.subject, html: tpl.html, text: tpl.text }
    }
  );
}

/**
 * Sends an overdue EMI alert email to the customer
 */
export async function sendOverdueReminderEmail(customer, emi, options = {}) {
  const targetEmail = String(customer?.email || '').trim().toLowerCase();
  if (!targetEmail || !targetEmail.includes('@') || !targetEmail.includes('.')) {
    return { success: false, reason: 'No valid recipient email address' };
  }

  const emiAmount = Number(emi.emiAmount || 0);
  const lateFee = Number(emi.lateFee || 0);
  const daysOverdue = Number(options.daysOverdue || emi.daysLate || 1);
  const tpl = renderEmiOverdueTemplate({ customer, emi, emiAmount, lateFee, daysOverdue });

  return await sendEmail(
    {
      from: `"MRS Associates Solar" <${(process.env.EMAIL_USER || 'mrsassociates19@gmail.com').trim()}>`,
      to: targetEmail,
      subject: tpl.subject,
      html: tpl.html,
      text: tpl.text
    },
    `Overdue EMI Alert (EMI #${emi.emiNumber})`,
    {
      ...options,
      recipientName: customer.fullName,
      recipientRole: 'Customer',
      targetId: customer.customerId,
      templateType: 'EMI_OVERDUE_ALERT',
      idempotencyKey: options.idempotencyKey || `overdue:${customer.customerId}:${emi.emiNumber}:${daysOverdue}d`,
      replayPayload: { subject: tpl.subject, html: tpl.html, text: tpl.text }
    }
  );
}

/**
 * Diagnostic test tool to verify email delivery and measure latency
 */
export async function testEmailConnection(targetEmail, options = {}) {
  const startTime = Date.now();
  const config = await getEmailConfig({ providerOverride: options.providerOverride });

  const dummyPayment = {
    receiptId: `TEST-${Date.now().toString().slice(-4)}`,
    emiNumber: 1,
    paymentDate: new Date().toISOString().split('T')[0],
    paidAmount: 500,
    baseEmiAmount: 500,
    lateFeePaid: 0,
    interestPaid: 10,
    principalPaid: 490,
    remarks: 'Diagnostic Verification Test'
  };

  const dummyCustomer = {
    fullName: 'System Test User',
    customerId: 'TEST-001',
    email: targetEmail
  };

  const result = await sendReceiptEmail(dummyPayment, dummyCustomer, targetEmail, {
    ...options,
    allowDuplicate: true,
    idempotencyKey: `diag:${Date.now()}:${crypto.randomBytes(2).toString('hex')}`
  });
  const durationMs = Date.now() - startTime;

  return {
    ...result,
    targetEmail,
    durationMs,
    configSummary: {
      selectedProvider: config.selectedProvider,
      activeMethod: result.method || config.activeMethod,
      senderEmail: config.senderEmail,
      resendFromEmail: config.resendFromEmail,
      fallbackEnabled: config.fallbackEnabled,
      hasRelayUrl: !!config.relayUrl,
      hasBrevoKey: !!config.brevoApiKey,
      hasResendKey: !!config.resendApiKey
    }
  };
}

/**
 * Sends a secure account invitation email to newly registered Customer or Worker
 * Security: NEVER generates or sends plain-text passwords — uses single-use activation token link.
 */
export async function sendAccountInvitationEmail({
  to,
  fullName,
  category = 'Customer',
  registrationId,
  activationToken,
  invitedByName = 'Operations Team',
  invitedByRole = 'Manager',
  systemCapacity,
  district,
  department,
  designation,
  baseUrl = null,
  ...options
}) {
  const targetEmail = String(to || '').trim().toLowerCase();
  if (!targetEmail || !targetEmail.includes('@') || !targetEmail.includes('.')) {
    console.warn(`[Email] Invalid invitation email address: ${to}`);
    return { success: false, reason: 'Invalid email address' };
  }

  const appBaseUrl = getAppBaseUrl(baseUrl);
  const activationLink = `${appBaseUrl}/activate?token=${encodeURIComponent(activationToken)}`;
  const isWorker = category.toLowerCase() === 'worker';

  const tpl = isWorker
    ? renderWorkerInvitationTemplate({
        fullName,
        registrationId,
        recipientEmail: targetEmail,
        activationLink,
        invitedByName,
        invitedByRole,
        department,
        designation
      })
    : renderCustomerInvitationTemplate({
        fullName,
        registrationId,
        recipientEmail: targetEmail,
        activationLink,
        invitedByName,
        invitedByRole,
        systemCapacity,
        district
      });

  const tokenHash = crypto.createHash('sha1').update(String(activationToken || '')).digest('hex').slice(0, 12);

  return await sendEmail(
    { to: targetEmail, subject: tpl.subject, html: tpl.html, text: tpl.text },
    `Account Invitation (${category}: ${registrationId})`,
    {
      ...options,
      recipientName: fullName,
      recipientRole: category,
      targetId: registrationId,
      templateType: isWorker ? 'INVITATION_WORKER' : 'INVITATION_CUSTOMER',
      idempotencyKey: options.idempotencyKey || `inv:${registrationId}:${tokenHash}`
    }
  );
}

/**
 * Sends a confirmation email when customer or worker successfully activates account
 */
export async function sendAccountActivatedEmail({
  to,
  fullName,
  username,
  category = 'Customer',
  baseUrl = null,
  ...options
}) {
  const targetEmail = String(to || '').trim().toLowerCase();
  if (!targetEmail || !targetEmail.includes('@')) return { success: false };

  const tpl = renderAccountActivatedTemplate({ fullName, username, category, baseUrl });

  return sendEmail(
    { to: targetEmail, subject: tpl.subject, html: tpl.html, text: tpl.text },
    `Account Activated (${username})`,
    {
      ...options,
      recipientName: fullName,
      recipientRole: category,
      targetId: username,
      templateType: 'ACCOUNT_ACTIVATED',
      idempotencyKey: options.idempotencyKey || `activated:${username}:${targetEmail}`
    }
  );
}

/**
 * Sends password reset link email (single-use token link — zero plain-text passwords)
 */
export async function sendPasswordResetEmail({
  to,
  fullName,
  username,
  resetToken,
  baseUrl = null,
  ...options
}) {
  const targetEmail = String(to || '').trim().toLowerCase();
  if (!targetEmail || !targetEmail.includes('@')) return { success: false };

  const appBaseUrl = getAppBaseUrl(baseUrl);
  const resetLink = `${appBaseUrl}/forgot-password?token=${encodeURIComponent(resetToken)}`;

  const tpl = renderPasswordResetTemplate({
    fullName,
    username,
    resetLink,
    expiresInLabel: '1 hour'
  });

  const tokenHash = crypto.createHash('sha1').update(String(resetToken || '')).digest('hex').slice(0, 12);

  return sendEmail(
    { to: targetEmail, subject: tpl.subject, html: tpl.html, text: tpl.text },
    `Password Reset (${username})`,
    {
      ...options,
      recipientName: fullName || username,
      recipientRole: 'User',
      targetId: username,
      templateType: 'PASSWORD_RESET',
      idempotencyKey: options.idempotencyKey || `pwd-reset:${username}:${tokenHash}`
    }
  );
}

/**
 * Sends notification when password has been modified
 */
export async function sendPasswordChangedNotificationEmail({
  to,
  fullName,
  username,
  ...options
}) {
  const targetEmail = String(to || '').trim().toLowerCase();
  if (!targetEmail || !targetEmail.includes('@')) return { success: false };

  const changedAtIst = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const tpl = renderPasswordChangedTemplate({ fullName, username, changedAtIst });

  return sendEmail(
    { to: targetEmail, subject: tpl.subject, html: tpl.html, text: tpl.text },
    `Password Changed Alert (${username})`,
    {
      ...options,
      recipientName: fullName || username,
      recipientRole: 'User',
      targetId: username,
      templateType: 'PASSWORD_CHANGED',
      allowDuplicate: true
    }
  );
}

export { renderAvailabilityAlertTemplate };
