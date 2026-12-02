/**
 * Comprehensive verification suite for MRS SOLAR Resend Email Integration.
 *
 * Tests all 12 requirements:
 * 1. Branded MRS SOLAR templates & XSS/no-plaintext-password enforcement.
 * 2. Active provider selection via backend config + Preserved Gmail fallback.
 * 3. Transient retry with Resend Idempotency-Key + Concurrent/Repeat duplicate prevention.
 * 4. Cryptographic Svix/Resend webhook signature verification (valid, tampered, stale, replay) & event logging.
 * 5. Delivery status, failure logs, and Owner-only duplicate-safe manual retry (`409` if already sent).
 * 6. Live Express workflows: Customer & Worker invitations, Account Activation, Password Reset, Receipts, Installation Updates.
 * 7. Built frontend renders Email Settings (provider selector, masked Resend key, delivery/failure logs) cleanly.
 *
 * Run with:
 *   node --dns-result-order=ipv4first scripts/verify_resend_email.js
 */

import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';

// Configure safe isolated test environment BEFORE importing app/email modules
process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';
const TEST_WEBHOOK_SECRET_BYTES = crypto.randomBytes(24);
const TEST_WEBHOOK_SECRET = `whsec_${TEST_WEBHOOK_SECRET_BYTES.toString('base64')}`;
process.env.RESEND_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

import app from '../backend/app.js';
import { db } from '../backend/database/db.js';
import {
  getEmailConfig,
  resolveChannelPlan,
  sendAccountActivatedEmail,
  sendAccountInvitationEmail,
  sendEmail,
  sendInstallationUpdateEmail,
  sendPasswordResetEmail,
  sendReceiptEmail
} from '../backend/utils/email.js';
import {
  renderAccountActivatedTemplate,
  renderCustomerInvitationTemplate,
  renderEmiDueReminderTemplate,
  renderInstallationUpdateTemplate,
  renderPasswordResetTemplate,
  renderPaymentReceiptTemplate,
  renderWorkerInvitationTemplate
} from '../backend/utils/emailTemplates.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, '..');

let passed = 0;
let failed = 0;

async function runCheck(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`❌ FAIL: ${name}`);
    console.error('   ->', err && err.stack ? err.stack : err);
  }
}

async function httpRequest(baseUrl, method, urlPath, { headers = {}, body, rawString } = {}) {
  const options = { method, headers: { ...headers } };
  if (rawString !== undefined) {
    if (!options.headers['Content-Type']) options.headers['Content-Type'] = 'application/json';
    options.body = rawString;
  } else if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, options);
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, data, raw: text };
}

function signSvixWebhook(secretStr, msgId, timestampSec, payloadStr) {
  const b64Key = secretStr.startsWith('whsec_') ? secretStr.slice(6) : secretStr;
  const keyBytes = Buffer.from(b64Key, 'base64');
  const signedContent = `${msgId}.${timestampSec}.${payloadStr}`;
  const sig = crypto.createHmac('sha256', keyBytes).update(signedContent).digest('base64');
  return `v1,${sig}`;
}

async function main() {
  console.log('\n=======================================================');
  console.log('📧 MRS SOLAR - Resend Email Integration Verification');
  console.log('=======================================================\n');

  const prevEnv = {
    EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
    EMAIL_FALLBACK_ENABLED: process.env.EMAIL_FALLBACK_ENABLED,
    EMAIL_RETRY_BASE_MS: process.env.EMAIL_RETRY_BASE_MS
  };

  process.env.EMAIL_RETRY_BASE_MS = '10';
  process.env.RESEND_API_KEY = 're_test_mrs_solar_verify_key_12345';
  process.env.RESEND_FROM_EMAIL = 'MRS SOLAR Test <noreply@mrssolar.example>';

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 900));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`🌐 Ephemeral server running on ${baseUrl}\n`);

  const createdRecords = {
    customers: [],
    employees: [],
    invitations: [],
    projects: [],
    resetTokens: [],
    emailLogs: [],
    notifications: [],
    users: []
  };
  let originalEmailSettingsDoc = null;

  try {
    originalEmailSettingsDoc = await db.findOne('settings', { key: 'email' }).catch(() => null);

    // Log in as Owner
    const adminLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: {
        usernameOrCustomerId: 'MRSassociates',
        password: '2332',
        turnstileToken: `resend_admin_${Date.now()}`
      }
    });
    assert.strictEqual(adminLogin.status, 200);
    const adminJwt = adminLogin.data.token;

    // ─── Check 1: Branded Templates & Security ─────────────────────────────
    await runCheck('1. Branded MRS SOLAR email templates sanitize HTML & never include plain-text passwords', async () => {
      const custInv = renderCustomerInvitationTemplate({
        fullName: 'Karthik <script>alert(1)</script>',
        registrationId: 'CUST-9901',
        recipientEmail: 'karthik.test@example.com',
        activationLink: 'https://mrs-solar-yj6e.vercel.app/activate?token=tok123',
        invitedByName: 'Manager Ravi',
        systemCapacity: 5,
        district: 'Chennai'
      });
      assert.ok(custInv.html.includes('#0b1f3a') && custInv.html.includes('#f59e0b'), 'Brand colors missing');
      assert.ok(!custInv.html.includes('<script>alert(1)</script>'), 'XSS script tag must be escaped');
      assert.ok(!/temporary password|default password|password:/i.test(custInv.html), 'Must never contain plaintext password labels');

      const workInv = renderWorkerInvitationTemplate({
        fullName: 'Suresh Kumar',
        registrationId: 'EMP-9902',
        recipientEmail: 'suresh.test@example.com',
        activationLink: 'https://mrs-solar-yj6e.vercel.app/activate?token=tok456',
        department: 'Rooftop Solar Installation'
      });
      assert.ok(workInv.subject.includes('Workforce') && workInv.html.includes('EMP-9902'));

      const activated = renderAccountActivatedTemplate({
        fullName: 'Karthik',
        username: 'karthik_solar',
        category: 'Customer'
      });
      assert.ok(activated.html.includes('karthik_solar'));

      const reset = renderPasswordResetTemplate({
        fullName: 'Karthik',
        username: 'karthik_solar',
        resetLink: 'https://mrs-solar-yj6e.vercel.app/forgot-password?token=rst789'
      });
      assert.ok(reset.html.includes('Reset My Password'));

      const receipt = renderPaymentReceiptTemplate({
        customer: { customerId: 'CUST-9901', fullName: 'Karthik' },
        payment: { receiptId: 'REC-9901', emiNumber: 3, paymentDate: '2026-11-28', utrNumber: 'UTR99011234' },
        paidAmount: 4500,
        emiAmount: 4500,
        principal: 3900,
        interest: 600
      });
      assert.ok(receipt.html.includes('REC-9901') && receipt.html.includes('PAID &amp; VERIFIED'));

      const due = renderEmiDueReminderTemplate({
        customer: { customerId: 'CUST-9901', fullName: 'Karthik' },
        emi: { emiNumber: 4, dueDate: '2026-12-05' },
        emiAmount: 4500,
        daysUntilDue: 3,
        isToday: false
      });
      assert.ok(due.html.includes('EMI #4'));

      const inst = renderInstallationUpdateTemplate({
        customer: { customerId: 'CUST-9901', fullName: 'Karthik', address: 'Anna Nagar' },
        project: { projectId: 'PRJ-9901', capacityKWp: 5 },
        stageTitle: 'TNEB Net-Meter Synchronization',
        milestoneStatus: 'Completed',
        completionPct: 85
      });
      assert.ok(inst.subject.includes('85%') && inst.html.includes('PRJ-9901'));
    });

    // ─── Check 2: Active Provider Config & Gmail Fallback Plan ─────────────
    await runCheck('2. Backend config selects active provider cleanly and preserves Gmail fallback', async () => {
      const resendFirst = resolveChannelPlan({
        selectedProvider: 'resend',
        fallbackEnabled: true,
        relayUrl: '',
        resendApiKey: 're_test',
        brevoApiKey: ''
      });
      assert.deepStrictEqual(resendFirst, ['resend', 'gmail']);

      const gmailFirst = resolveChannelPlan({
        selectedProvider: 'gmail',
        fallbackEnabled: true,
        relayUrl: '',
        resendApiKey: 're_test',
        brevoApiKey: ''
      });
      assert.deepStrictEqual(gmailFirst, ['gmail', 'resend']);

      process.env.EMAIL_PROVIDER = 'resend';
      const cfg = await getEmailConfig();
      assert.strictEqual(cfg.selectedProvider, 'resend');
      assert.strictEqual(cfg.activeMethod, 'Resend HTTPS API');

      const apiSettings = await httpRequest(baseUrl, 'GET', '/api/admin/email-settings', {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      assert.strictEqual(apiSettings.status, 200);
      assert.ok(!JSON.stringify(apiSettings.data).includes('re_test_mrs_solar_verify_key_12345'), 'Must never leak plaintext RESEND_API_KEY');
      assert.ok(apiSettings.data.resendApiKeyMasked.startsWith('re_test_'));
      assert.strictEqual(apiSettings.data.resendWebhookSecretConfigured, true);
    });

    // ─── Check 3: Transient Retries + Idempotency + Gmail Fallback ─────────
    await runCheck('3. Transient retries keep same Idempotency-Key, deduplicate duplicates & fall back to Gmail', async () => {
      process.env.EMAIL_PROVIDER = 'resend';
      process.env.EMAIL_FALLBACK_ENABLED = 'true';

      // 3a. Transient 503 x2 -> success on 3rd attempt with same Idempotency-Key
      let resendCalls = 0;
      const seenKeys = [];
      const mockRetryFetch = async (_url, opts) => {
        resendCalls += 1;
        seenKeys.push(opts.headers['Idempotency-Key']);
        if (resendCalls < 3) {
          return {
            ok: false,
            status: 503,
            json: async () => ({ message: 'Temporary Resend upstream timeout' })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 're_msg_retry_ok_001' })
        };
      };

      const retryKey = `test-retry-${Date.now()}`;
      const resRetry = await sendEmail(
        { to: 'customer.retry@example.com', subject: 'Retry Verification', html: '<p>Test</p>' },
        'Retry Test',
        {
          idempotencyKey: retryKey,
          templateType: 'PAYMENT_RECEIPT',
          resendFetchFn: mockRetryFetch,
          maxRetries: 2,
          retryDelayMs: 5
        }
      );
      if (resRetry.logId) createdRecords.emailLogs.push(resRetry.logId);
      assert.strictEqual(resRetry.success, true);
      assert.strictEqual(resRetry.providerKey, 'resend');
      assert.strictEqual(resRetry.attemptCount, 3);
      assert.strictEqual(seenKeys.length, 3);
      assert.ok(seenKeys.every((k) => k === retryKey), 'Every retry must share identical Idempotency-Key');

      // 3b. Repeat & concurrent sends with same idempotencyKey do NOT trigger another send
      let duplicateCalls = 0;
      const failIfCalledFetch = async () => {
        duplicateCalls += 1;
        return { ok: true, status: 200, json: async () => ({ id: 'should_not_run' }) };
      };
      const dupRes = await sendEmail(
        { to: 'customer.retry@example.com', subject: 'Retry Verification', html: '<p>Test</p>' },
        'Duplicate Blocked Test',
        { idempotencyKey: retryKey, resendFetchFn: failIfCalledFetch }
      );
      assert.strictEqual(dupRes.success, true);
      assert.strictEqual(dupRes.deduplicated, true);
      assert.strictEqual(duplicateCalls, 0, 'Duplicate email call must be skipped');

      // Concurrent race check
      let raceCalls = 0;
      const raceKey = `race-key-${Date.now()}`;
      const slowMockFetch = async () => {
        raceCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { ok: true, status: 200, json: async () => ({ id: 're_msg_race_single' }) };
      };
      const [r1, r2] = await Promise.all([
        sendEmail({ to: 'race@example.com', subject: 'Race', html: '<p>Race</p>' }, 'Race 1', { idempotencyKey: raceKey, resendFetchFn: slowMockFetch }),
        sendEmail({ to: 'race@example.com', subject: 'Race', html: '<p>Race</p>' }, 'Race 2', { idempotencyKey: raceKey, resendFetchFn: slowMockFetch })
      ]);
      if (r1.logId) createdRecords.emailLogs.push(r1.logId);
      assert.strictEqual(raceCalls, 1, 'Concurrent calls with same key must coalesce into a single send');
      assert.strictEqual(r2.deduplicated, true);

      // 3c. Persistent Resend 403 -> automatic Gmail SMTP fallback (without calling external Google Apps Script URL)
      let smtpFallbackUsed = false;
      const origFetch3c = globalThis.fetch;
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes('script.google.com') || String(url).includes('api.brevo.com')) {
          return new Response(JSON.stringify({ error: 'Simulated relay unavailable during SMTP fallback test' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return origFetch3c(url, opts);
      };
      try {
        const failingResendFetch = async () => ({
          ok: false,
          status: 403,
          json: async () => ({ message: 'Domain verification required on Resend' })
        });
        const fbRes = await sendEmail(
          { to: 'fallback@example.com', subject: 'Fallback Check', html: '<p>Fallback</p>' },
          'Fallback Test',
          {
            idempotencyKey: `fb-key-${Date.now()}`,
            resendFetchFn: failingResendFetch,
            smtpTransportFn: async () => {
              smtpFallbackUsed = true;
              return { messageId: '<gmail-fallback-001@smtp.gmail.com>' };
            }
          }
        );
        if (fbRes.logId) createdRecords.emailLogs.push(fbRes.logId);
        assert.strictEqual(fbRes.success, true);
        assert.strictEqual(smtpFallbackUsed, true);
        assert.strictEqual(fbRes.fallbackUsed, true);
        assert.strictEqual(fbRes.providerKey, 'gmail');
      } finally {
        globalThis.fetch = origFetch3c;
      }
    });

    // ─── Check 4: Resend Svix Webhook Signature Verification & Delivery Logs ──
    await runCheck('4. Webhook verifies Svix HMAC signatures, rejects spoofed/stale requests & updates delivery logs', async () => {
      // First create an outgoing email log with known providerMessageId
      const targetEmailId = `re_wh_test_${Date.now()}`;
      const whKey = `wh-send-${Date.now()}`;
      const sendRes = await sendEmail(
        { to: 'webhook.cust@example.com', subject: 'Webhook Trace', html: '<p>Trace</p>' },
        'Webhook Trace',
        {
          idempotencyKey: whKey,
          providerOverride: 'resend',
          resendFetchFn: async () => ({ ok: true, status: 200, json: async () => ({ id: targetEmailId }) })
        }
      );
      createdRecords.emailLogs.push(sendRes.logId);

      const deliveredBody = JSON.stringify({
        type: 'email.delivered',
        created_at: new Date().toISOString(),
        data: { email_id: targetEmailId, to: ['webhook.cust@example.com'] }
      });

      const msgId = `msg_${Date.now()}`;
      const nowSec = Math.floor(Date.now() / 1000).toString();
      const validSig = signSvixWebhook(TEST_WEBHOOK_SECRET, msgId, nowSec, deliveredBody);

      // 4a. Reject forged signature (401)
      const badSigRes = await httpRequest(baseUrl, 'POST', '/api/webhooks/resend', {
        rawString: deliveredBody,
        headers: {
          'svix-id': msgId,
          'svix-timestamp': nowSec,
          'svix-signature': 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
        }
      });
      assert.strictEqual(badSigRes.status, 401);

      // 4b. Reject stale timestamp > 5m (401)
      const oldSec = (Math.floor(Date.now() / 1000) - 600).toString();
      const staleSig = signSvixWebhook(TEST_WEBHOOK_SECRET, msgId, oldSec, deliveredBody);
      const staleRes = await httpRequest(baseUrl, 'POST', '/api/webhooks/resend', {
        rawString: deliveredBody,
        headers: {
          'svix-id': msgId,
          'svix-timestamp': oldSec,
          'svix-signature': staleSig
        }
      });
      assert.strictEqual(staleRes.status, 401);

      // 4c. Accept valid signed email.delivered
      const okDelivered = await httpRequest(baseUrl, 'POST', '/api/webhooks/resend', {
        rawString: deliveredBody,
        headers: {
          'svix-id': msgId,
          'svix-timestamp': nowSec,
          'svix-signature': validSig
        }
      });
      assert.strictEqual(okDelivered.status, 200);
      assert.strictEqual(okDelivered.data.deliveryStatus, 'delivered');

      // 4d. Replay protection with identical svix-id
      const replayRes = await httpRequest(baseUrl, 'POST', '/api/webhooks/resend', {
        rawString: deliveredBody,
        headers: {
          'svix-id': msgId,
          'svix-timestamp': nowSec,
          'svix-signature': validSig
        }
      });
      assert.strictEqual(replayRes.status, 200);
      assert.strictEqual(replayRes.data.duplicateWebhook, true);

      // 4e. Signed bounce updates log & creates admin notification
      const bounceMsgId = `msg_b_${Date.now()}`;
      const bounceBody = JSON.stringify({
        type: 'email.bounced',
        created_at: new Date().toISOString(),
        data: { email_id: targetEmailId, bounce: { message: 'Mailbox unavailable' } }
      });
      const bounceSig = signSvixWebhook(TEST_WEBHOOK_SECRET, bounceMsgId, nowSec, bounceBody);
      const bounceRes = await httpRequest(baseUrl, 'POST', '/api/webhooks/resend', {
        rawString: bounceBody,
        headers: {
          'svix-id': bounceMsgId,
          'svix-timestamp': nowSec,
          'svix-signature': bounceSig
        }
      });
      assert.strictEqual(bounceRes.status, 200);
      assert.strictEqual(bounceRes.data.deliveryStatus, 'bounced');
    });

    // ─── Check 5: Failed Delivery Logging & Safe Retry Blocking on Delivered ──
    await runCheck('5. Delivery failure logs record errors, retry recovers once & refuses duplicate retry (409)', async () => {
      const failLogId = `EML-FAIL-${Date.now()}`;
      createdRecords.emailLogs.push(failLogId);
      await db.create('email_notifications', {
        logId: failLogId,
        idempotencyKey: `manual-fail-${Date.now()}`,
        recipientEmail: 'manual.retry@example.com',
        recipientName: 'Manual Retry User',
        recipientRole: 'Customer',
        targetId: 'CUST-TEST',
        subject: 'Official Payment Receipt [TEST]',
        templateType: 'PAYMENT_RECEIPT',
        requestedProvider: 'resend',
        providerUsed: 'resend',
        deliveryStatus: 'failed',
        failureReason: 'Simulated network failure',
        replayPayload: { subject: 'Official Payment Receipt [TEST]', html: '<p>Receipt</p>', text: 'Receipt' },
        sentAt: new Date().toISOString()
      });

      const logsRes = await httpRequest(baseUrl, 'GET', '/api/admin/email-logs?status=failed', {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      assert.strictEqual(logsRes.status, 200);
      assert.ok(logsRes.data.logs.some((l) => l.logId === failLogId));

      // First retry while failed -> recovers cleanly via Resend mock
      let mockRetryCount = 0;
      const origFetch5 = globalThis.fetch;
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes('api.resend.com/emails')) {
          mockRetryCount += 1;
          return new Response(JSON.stringify({ id: `re_manual_retry_${Date.now()}` }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return origFetch5(url, opts);
      };

      try {
        process.env.EMAIL_PROVIDER = 'resend';
        const firstRetry = await httpRequest(baseUrl, 'POST', `/api/admin/email-logs/${failLogId}/retry`, {
          headers: { Authorization: `Bearer ${adminJwt}` }
        });
        assert.strictEqual(firstRetry.status, 200);
        assert.strictEqual(mockRetryCount, 1);

        // Second retry after delivery/sent -> MUST return 409 without sending another email!
        const blockedRetry = await httpRequest(baseUrl, 'POST', `/api/admin/email-logs/${failLogId}/retry`, {
          headers: { Authorization: `Bearer ${adminJwt}` }
        });
        assert.strictEqual(blockedRetry.status, 409, 'Already-sent/delivered email must block retry to prevent duplicate send');
        assert.strictEqual(mockRetryCount, 1, 'Duplicate retry must not trigger any outbound send');
      } finally {
        globalThis.fetch = origFetch5;
      }
    });

    // ─── Check 6: Live Onboarding, Activation, Password Reset, Receipts & Installation Emails ──
    await runCheck('6. Live invitation, activation, password reset, receipt & installation update workflows preserve behavior', async () => {
      const uniq = Date.now().toString().slice(-6);
      const origFetch = globalThis.fetch;
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes('api.resend.com/emails')) {
          return new Response(JSON.stringify({ id: `re_e2e_${uniq}` }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return origFetch(url, opts);
      };

      try {
        process.env.EMAIL_PROVIDER = 'resend';

        // 6a. Customer Invitation via Manager route
        const custMobile = `98${uniq}99`.slice(0, 10);
        const custEmail = `cust.resend.${uniq}@example.com`;
        const custRes = await httpRequest(baseUrl, 'POST', '/api/manager/customers', {
          headers: { Authorization: `Bearer ${adminJwt}` },
          body: {
            fullName: `Resend Cust ${uniq}`,
            email: custEmail,
            mobileNumber: custMobile,
            systemCapacity: 4,
            district: 'Chennai',
            turnstileToken: `cust_inv_${uniq}`
          }
        });
        assert.strictEqual(custRes.status, 201, JSON.stringify(custRes.data));
        const createdCust = custRes.data.customer;
        createdRecords.customers.push(createdCust._id);

        const invDoc = await db.findOne('account_invitations', { targetId: createdCust.customerId });
        assert.ok(invDoc && invDoc.token);
        createdRecords.invitations.push(invDoc._id);

        // 6b. Activate Account (sends welcome confirmation email + creates user)
        const chosenUser = `rcust_${uniq}`;
        const actRes = await httpRequest(baseUrl, 'POST', '/api/auth/activate-account', {
          body: {
            token: invDoc.token,
            username: chosenUser,
            password: 'StrongPass@2026',
            turnstileToken: `act_${uniq}`
          }
        });
        assert.strictEqual(actRes.status, 200, JSON.stringify(actRes.data));
        assert.ok(actRes.data.token);
        const createdUser = await db.findOne('users', { username: chosenUser });
        if (createdUser) createdRecords.users.push(createdUser._id);

        // 6c. Worker Invitation via Manager route
        const workEmail = `worker.resend.${uniq}@example.com`;
        const workMobile = `97${uniq}88`.slice(0, 10);
        const workRes = await httpRequest(baseUrl, 'POST', '/api/manager/workers', {
          headers: { Authorization: `Bearer ${adminJwt}` },
          body: {
            fullName: `Resend Worker ${uniq}`,
            email: workEmail,
            mobileNumber: workMobile,
            jobRole: 'Solar Technician',
            department: 'Rooftop Solar Installation',
            turnstileToken: `work_inv_${uniq}`
          }
        });
        assert.strictEqual(workRes.status, 201, JSON.stringify(workRes.data));
        createdRecords.employees.push(workRes.data.worker._id);
        const workInv = await db.findOne('account_invitations', { targetId: workRes.data.worker.employeeId });
        if (workInv) createdRecords.invitations.push(workInv._id);

        // 6d. Forgot Password
        const forgotRes = await httpRequest(baseUrl, 'POST', '/api/auth/forgot-password', {
          body: {
            emailOrUsername: chosenUser,
            turnstileToken: `forgot_${uniq}`
          }
        });
        assert.strictEqual(forgotRes.status, 200);
        const rstDoc = await db.findOne('password_reset_tokens', { identifier: chosenUser });
        if (rstDoc) createdRecords.resetTokens.push(rstDoc._id);

        // 6e. Payment Receipt email helper
        const rcptRes = await sendReceiptEmail(
          { receiptId: `REC-E2E-${uniq}`, emiNumber: 1, paymentDate: '2026-11-28', paidAmount: 3500, baseEmiAmount: 3500 },
          createdCust,
          custEmail
        );
        assert.strictEqual(rcptRes.success, true);
        if (rcptRes.logId) createdRecords.emailLogs.push(rcptRes.logId);

        // 6f. Solar Installation Project creation & milestone update -> Installation update email
        const prjRes = await httpRequest(baseUrl, 'POST', '/api/workforce/projects', {
          headers: { Authorization: `Bearer ${adminJwt}` },
          body: {
            customerId: createdCust.customerId,
            customerName: createdCust.fullName,
            customerEmail: custEmail,
            capacityKw: 4,
            address: 'Adyar, Chennai'
          }
        });
        assert.strictEqual(prjRes.status, 201, JSON.stringify(prjRes.data));
        const prj = prjRes.data.project;
        createdRecords.projects.push(prj._id);

        const updatedMilestones = prj.milestones.map((m, idx) =>
          idx === 0 ? { ...m, status: 'Completed' } : m
        );
        const updRes = await httpRequest(baseUrl, 'PUT', `/api/workforce/projects/${prj._id}`, {
          headers: { Authorization: `Bearer ${adminJwt}` },
          body: {
            milestones: updatedMilestones,
            completionPct: 35,
            customerEmail: custEmail,
            notes: 'Roof structure completed safely'
          }
        });
        assert.strictEqual(updRes.status, 200);

        await new Promise((r) => setTimeout(r, 350));

        // Verify all expected template types logged safely without passwords
        const logsRes = await httpRequest(baseUrl, 'GET', '/api/admin/email-logs', {
          headers: { Authorization: `Bearer ${adminJwt}` }
        });
        assert.strictEqual(logsRes.status, 200);
        const templatesLogged = new Set((logsRes.data.logs || []).map((l) => l.templateType));
        for (const reqTpl of ['INVITATION_CUSTOMER', 'INVITATION_WORKER', 'ACCOUNT_ACTIVATED', 'PASSWORD_RESET', 'PAYMENT_RECEIPT', 'INSTALLATION_UPDATE']) {
          assert.ok(templatesLogged.has(reqTpl), `Expected email log for templateType=${reqTpl}`);
        }

        // Cleanup synthetic e2e email logs & admin test bounce notifications
        const allLogs = await db.find('email_notifications');
        for (const l of allLogs) {
          if (l.recipientEmail === custEmail || l.recipientEmail === workEmail) {
            createdRecords.emailLogs.push(l._id || l.logId);
          }
        }
        const allNotifs = await db.find('notifications');
        for (const n of allNotifs) {
          if (n.type === 'EMAIL_DELIVERY_FAILURE' && String(n.message || '').includes('webhook.cust@example.com')) {
            await db.deleteOne('notifications', { _id: n._id }).catch(() => {});
          }
        }
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    // ─── Check 7: Built Frontend Renders Email Settings & Delivery Logs Safely ─
    await runCheck('7. Built frontend renders EmailSettings provider selector & Delivery Logs with zero runtime errors', async () => {
      const distPath = path.join(projectRoot, 'frontend', 'dist');
      assert.ok(fs.existsSync(path.join(distPath, 'index.html')), 'frontend/dist missing');

      let chromePath = null;
      for (const candidate of [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      ]) {
        if (fs.existsSync(candidate)) {
          chromePath = candidate;
          break;
        }
      }
      assert.ok(chromePath, 'System Chrome/Edge binary not found for headless verification');

      const chromePort = 9340 + Math.floor(Math.random() * 40);
      const userDataDir = path.join(projectRoot, 'backend', '.chrome_resend_verify_' + Date.now());
      fs.mkdirSync(userDataDir, { recursive: true });
      const chromeProc = spawn(
        chromePath,
        [
          '--headless',
          '--disable-gpu',
          '--no-sandbox',
          `--remote-debugging-port=${chromePort}`,
          `--user-data-dir=${userDataDir}`,
          'about:blank'
        ],
        { stdio: 'ignore' }
      );

      try {
        let ver = null;
        for (let i = 0; i < 20; i++) {
          try {
            const r = await fetch(`http://127.0.0.1:${chromePort}/json/version`);
            if (r.ok) {
              ver = await r.json();
              break;
            }
          } catch {}
          await new Promise((r) => setTimeout(r, 250));
        }
        assert.ok(ver?.webSocketDebuggerUrl, 'Chrome CDP must launch');

        const ws = new WebSocket(ver.webSocketDebuggerUrl);
        let cid = 1;
        const send = (method, params = {}) =>
          new Promise((resolve) => {
            const id = cid++;
            const handler = (evt) => {
              const msg = JSON.parse(evt.data);
              if (msg.id === id) {
                ws.removeEventListener('message', handler);
                resolve(msg.result);
              }
            };
            ws.addEventListener('message', handler);
            ws.send(JSON.stringify({ id, method, params }));
          });
        await new Promise((r) => { ws.onopen = r; });

        const target = await send('Target.createTarget', { url: `${baseUrl}/login` });
        const pageWs = new WebSocket(`ws://127.0.0.1:${chromePort}/devtools/page/${target.targetId}`);
        await new Promise((r) => { pageWs.onopen = r; });
        let pid = 1;
        const psend = (method, params = {}) =>
          new Promise((resolve) => {
            const id = pid++;
            const handler = (evt) => {
              const msg = JSON.parse(evt.data);
              if (msg.id === id) {
                pageWs.removeEventListener('message', handler);
                resolve(msg.result);
              }
            };
            pageWs.addEventListener('message', handler);
            pageWs.send(JSON.stringify({ id, method, params }));
          });

        const runtimeExceptions = [];
        pageWs.addEventListener('message', (evt) => {
          const msg = JSON.parse(evt.data);
          if (msg.method === 'Runtime.exceptionThrown') {
            runtimeExceptions.push(msg.params?.exceptionDetails?.text || 'exception');
          }
        });

        await psend('Runtime.enable');
        await psend('Page.enable');
        await new Promise((r) => setTimeout(r, 900));

        await psend('Runtime.evaluate', {
          expression: `localStorage.setItem('mrs_solar_token', ${JSON.stringify(adminJwt)}); localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(adminLogin.data.user))});`,
          returnByValue: true
        });
        await psend('Page.navigate', { url: `${baseUrl}/admin/email-settings` });

        let vRes = {};
        for (let attempt = 0; attempt < 24; attempt++) {
          await new Promise((r) => setTimeout(r, 350));
          const evalRes = await psend('Runtime.evaluate', {
            expression: `(() => {
              const rawTxt = document.body ? document.body.innerText : '';
              const lowTxt = rawTxt.toLowerCase();
              return {
                hasProvider: lowTxt.includes('active primary email provider'),
                hasSelect: Boolean(document.querySelector('select')),
                hasResend: lowTxt.includes('resend cloud email api'),
                hasLogs: lowTxt.includes('email delivery status & failure logs'),
                snippet: rawTxt.slice(0, 220)
              };
            })()`,
            returnByValue: true
          });
          vRes = evalRes?.result?.value || {};
          if (vRes.hasProvider && vRes.hasResend && vRes.hasLogs) break;
        }
        assert.strictEqual(vRes.hasProvider, true, `Provider selector must render (snippet: ${vRes.snippet})`);
        assert.strictEqual(vRes.hasSelect, true, 'Provider <select> element must render');
        assert.strictEqual(vRes.hasResend, true, 'Resend Cloud Email API panel must render');
        assert.strictEqual(vRes.hasLogs, true, 'Email Delivery Status & Failure Logs panel must render');
        assert.strictEqual(runtimeExceptions.length, 0, `Page runtime errors: ${runtimeExceptions.join('; ')}`);

        pageWs.close();
        ws.close();
      } finally {
        try { chromeProc.kill(); } catch {}
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
      }
    });
  } finally {
    // Restore env variables
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    // Cleanup synthetic DB records created during verification
    for (const id of createdRecords.customers) await db.deleteOne('customers', { _id: id }).catch(() => {});
    for (const id of createdRecords.employees) await db.deleteOne('employees', { _id: id }).catch(() => {});
    for (const id of createdRecords.invitations) await db.deleteOne('account_invitations', { _id: id }).catch(() => {});
    for (const id of createdRecords.projects) await db.deleteOne('solar_projects', { _id: id }).catch(() => {});
    for (const id of createdRecords.resetTokens) await db.deleteOne('password_reset_tokens', { _id: id }).catch(() => {});
    for (const id of createdRecords.users) await db.deleteOne('users', { _id: id }).catch(() => {});
    for (const key of createdRecords.emailLogs) {
      await db.deleteOne('email_notifications', { logId: key }).catch(() => {});
      await db.deleteOne('email_notifications', { _id: key }).catch(() => {});
    }
    if (originalEmailSettingsDoc === null) {
      await db.deleteOne('settings', { key: 'email' }).catch(() => {});
    }
    await new Promise((r) => server.close(r));
  }

  console.log('\n=======================================================');
  console.log(`📊 Resend Verification Summary: ${passed} passed, ${failed} failed`);
  console.log('=======================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
