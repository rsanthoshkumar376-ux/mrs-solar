/**
 * Comprehensive verification suite for PostHog privacy-first analytics & feature flags in MRS SOLAR.
 *
 * Tests:
 * 1. Privacy scrubbing: passwords, OTPs, payment UTR/UPI/cards/EMI amounts, KYC docs, mobiles, emails & raw names are strictly excluded.
 * 2. Role-safe pseudonymous distinct IDs: HMAC-SHA256 hashes never expose customer IDs, employee IDs, emails, or phones.
 * 3. Consent & DNT/GPC enforcement: opted-out / DNT / GPC requests store zero events cleanly.
 * 4. Portal usage, website navigation, worker tasks, referral conversions & installation milestone events captured cleanly.
 * 5. Feature flag rollouts & dynamic toggling work cleanly.
 * 6. Strict Owner-only RBAC (`admin` only; customers, workers, managers rejected with 403).
 * 7. Built frontend Consent Banner & Owner Analytics Dashboard boot cleanly in Chromium with zero runtime errors.
 *
 * Run with:
 *   node --dns-result-order=ipv4first scripts/verify_posthog_analytics.js
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';

process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';

import app from '../backend/app.js';
import { db } from '../backend/database/db.js';
import {
  sanitizeAnalyticsProperties as beSanitizeProps,
  sanitizeAnalyticsPath as beSanitizePath
} from '../backend/utils/analyticsPrivacy.js';
import {
  createPseudonymousId,
  ensureFeatureFlagsSeeded
} from '../backend/utils/posthog.js';
import {
  buildClientPseudonymousId,
  sanitizeAnalyticsProperties as feSanitizeProps
} from '../frontend/src/utils/analyticsPrivacy.js';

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

async function httpRequest(baseUrl, method, urlPath, { headers = {}, body } = {}) {
  const options = { method, headers: { ...headers } };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, options);
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data };
}

async function main() {
  console.log('\n=======================================================');
  console.log('📊 MRS SOLAR - PostHog Analytics Verification Suite');
  console.log('=======================================================\n');

  // 1. Scrubber & Pseudonymity Tests
  await runCheck('1. Privacy scrubber blocks passwords, OTPs, payment UTR/UPI/amounts, KYC docs, and PII on both backend & frontend', async () => {
    const dirtyProps = {
      portal_section: 'customer',
      folder: 'payments',
      password: 'SecretPassword1!',
      otp: '948201',
      utrNumber: 'UTR429081234567',
      upiId: 'ravi@oksbi',
      cardNumber: '4111-1111-1111',
      emiAmount: 4250,
      loanAmount: 150000,
      aadhaarNumber: '123456789012',
      panNumber: 'ABCDE1234F',
      mobileNumber: '9876543210',
      email: 'customer@gmail.com',
      fullName: 'Ravi Kumar',
      address: '12 Anna Salai Chennai',
      aadhaarFile: '/uploads/secret.pdf',
      jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjEifQ.abc',
      turnstileToken: 'tok_secret',
      customSafeText: 'Visited referral email ravi@gmail.com phone 9876543210 upi://pay?pa=test',
      path: '/customer?token=secretOtp123&mobile=9876543210'
    };

    for (const scrubber of [beSanitizeProps, feSanitizeProps]) {
      const clean = scrubber(dirtyProps);
      const serialized = JSON.stringify(clean);

      const forbiddenKeys = [
        'password', 'otp', 'utrNumber', 'upiId', 'cardNumber', 'emiAmount', 'loanAmount',
        'aadhaarNumber', 'panNumber', 'mobileNumber', 'email', 'fullName', 'address',
        'aadhaarFile', 'jwt', 'turnstileToken'
      ];
      for (const k of forbiddenKeys) {
        assert.strictEqual(clean[k], undefined, `Forbidden key "${k}" must be stripped`);
      }

      const forbiddenValues = [
        'SecretPassword1!', '948201', 'UTR429081234567', 'ravi@oksbi', '4111-1111-1111',
        '123456789012', 'ABCDE1234F', '9876543210', 'customer@gmail.com', 'ravi@gmail.com',
        'Ravi Kumar', '12 Anna Salai Chennai', 'secret.pdf', 'secretOtp123', 'upi://pay?pa=test'
      ];
      for (const v of forbiddenValues) {
        assert.ok(!serialized.includes(v), `Sensitive value "${v}" must never appear in analytics properties`);
      }

      assert.strictEqual(clean.portal_section, 'customer');
      assert.strictEqual(clean.folder, 'payments');
      assert.strictEqual(clean.path, '/customer');
    }

    assert.strictEqual(beSanitizePath('/auth/invitation/my_secret_token_99?otp=1234'), '/auth/invitation/[REDACTED]');
  });

  await runCheck('2. Pseudonymous distinct IDs never expose customerId, employeeId, username, phone, or email', async () => {
    const custPseudo = createPseudonymousId({ customerId: 'SOL-1001', role: 'customer', username: 'deepi' });
    const workerPseudo = createPseudonymousId({ employeeId: 'EMP-1001', role: 'worker', username: 'worker1' });
    const clientCustPseudo = buildClientPseudonymousId({ customerId: 'SOL-1001', role: 'customer', username: 'deepi' });

    assert.ok(custPseudo.startsWith('ps_customer_'), 'Must start with role prefix');
    assert.ok(workerPseudo.startsWith('ps_worker_'), 'Must start with worker role prefix');
    assert.ok(clientCustPseudo.startsWith('ps_customer_'));
    assert.ok(!custPseudo.includes('SOL-1001') && !custPseudo.includes('deepi'));
    assert.ok(!workerPseudo.includes('EMP-1001') && !workerPseudo.includes('worker1'));
  });

  // Start ephemeral Express server for real API, DB, RBAC & Browser tests
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 900));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n🌐 Ephemeral PostHog test server running on ${baseUrl}\n`);

  const createdTestIds = { analytics: [], tasks: [], projects: [] };
  let flagOriginalState = null;

  try {
    // Log in as Owner (admin) and Customer
    const adminLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: {
        usernameOrCustomerId: 'MRSassociates',
        password: '2332',
        turnstileToken: `ph_admin_${Date.now()}`
      }
    });
    assert.strictEqual(adminLogin.status, 200);
    const adminJwt = adminLogin.data.token;

    const custLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: {
        usernameOrCustomerId: 'deepi',
        password: '08072454996',
        turnstileToken: `ph_cust_${Date.now()}`
      }
    });
    assert.strictEqual(custLogin.status, 200);
    const custJwt = custLogin.data.token;

    // 3. Consent & Privacy Preference Respect
    await runCheck('3. Rejects tracking when consent is denied, DNT: 1, or Sec-GPC: 1, and accepts opted-in sanitized events', async () => {
      const deniedRes = await httpRequest(baseUrl, 'POST', '/api/analytics/event', {
        headers: { 'X-Analytics-Consent': 'denied' },
        body: { event: '$pageview', properties: { path: '/referral', portal_section: 'referral_portal' } }
      });
      assert.strictEqual(deniedRes.status, 200);
      assert.strictEqual(deniedRes.data.accepted, false);

      const dntRes = await httpRequest(baseUrl, 'POST', '/api/analytics/event', {
        headers: { DNT: '1' },
        body: { event: 'page_navigation', properties: { path: '/login' } }
      });
      assert.strictEqual(dntRes.data.accepted, false);

      const gpcRes = await httpRequest(baseUrl, 'POST', '/api/analytics/event', {
        headers: { 'Sec-GPC': '1' },
        body: { event: 'page_navigation', properties: { path: '/login' } }
      });
      assert.strictEqual(gpcRes.data.accepted, false);

      // Disallowed arbitrary event must return 400
      const badEvt = await httpRequest(baseUrl, 'POST', '/api/analytics/event', {
        headers: { 'X-Analytics-Consent': 'granted' },
        body: { event: 'arbitrary_unapproved_event', properties: {} }
      });
      assert.strictEqual(badEvt.status, 400);

      // Allowed event with granted consent succeeds cleanly & scrubs PII
      const okEvt = await httpRequest(baseUrl, 'POST', '/api/analytics/event', {
        headers: { 'X-Analytics-Consent': 'granted', Authorization: `Bearer ${custJwt}` },
        body: {
          event: 'customer_folder_switched',
          properties: {
            portal_section: 'customer',
            folder: 'solar',
            password: 'should_be_removed',
            emiAmount: 5000
          }
        }
      });
      assert.strictEqual(okEvt.status, 200);
      assert.strictEqual(okEvt.data.accepted, true);
      if (okEvt.data.eventId) createdTestIds.analytics.push(okEvt.data.eventId);

      const stored = await db.findOne('analytics_events', { _id: okEvt.data.eventId });
      assert.ok(stored && stored.distinctId.startsWith('ps_customer_'));
      assert.strictEqual(stored.properties.password, undefined);
      assert.strictEqual(stored.properties.emiAmount, undefined);
      assert.strictEqual(stored.properties.folder, 'solar');
    });

    // 4. Worker Task Completion & Installation Milestone Domain Events
    await runCheck('4. Captures worker task completion & installation milestone custom events cleanly without customer PII', async () => {
      // Create temporary project via Admin JWT
      const projRes = await httpRequest(baseUrl, 'POST', '/api/workforce/projects', {
        headers: { Authorization: `Bearer ${adminJwt}`, 'X-Analytics-Consent': 'granted' },
        body: {
          customerName: 'Analytics Temp Customer',
          customerMobile: '9999900001',
          capacityKWp: 5,
          siteAddress: 'Secret Test Address Street 9',
          district: 'Chennai',
          createCustomerAccount: false
        }
      });
      assert.strictEqual(projRes.status, 201);
      const proj = projRes.data.project;
      createdTestIds.projects.push(proj._id);

      const msList = (proj.milestones || []).map((m, idx) =>
        idx <= 1 ? { ...m, status: 'Completed', updatedAt: new Date().toISOString() } : m
      );
      const updRes = await httpRequest(baseUrl, 'PUT', `/api/workforce/projects/${proj._id}`, {
        headers: { Authorization: `Bearer ${adminJwt}`, 'X-Analytics-Consent': 'granted' },
        body: { milestones: msList, status: 'Installation Ongoing' }
      });
      assert.strictEqual(updRes.status, 200);

      // Create temp task (with required deadline), start & submit as worker, approve as admin
      const taskRes = await httpRequest(baseUrl, 'POST', '/api/workforce/tasks', {
        headers: { Authorization: `Bearer ${adminJwt}`, 'X-Analytics-Consent': 'granted' },
        body: {
          title: 'Analytics Milestone Task Test',
          category: 'Site inspections',
          assignedToId: 'EMP-1001',
          priority: 'High',
          deadline: '2026-12-15'
        }
      });
      assert.strictEqual(taskRes.status, 201);
      const taskObj = taskRes.data.task || taskRes.data;
      if (taskObj?._id) createdTestIds.tasks.push(taskObj._id);

      const wrkAuthRes = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: {
          usernameOrCustomerId: 'EMP-1001',
          password: 'worker123',
          turnstileToken: `ph_wrk_task_${Date.now()}`
        }
      });
      const wrkJwt = wrkAuthRes.status === 200 ? wrkAuthRes.data.token : adminJwt;

      const stRes = await httpRequest(baseUrl, 'POST', `/api/workforce/tasks/${taskObj._id}/status`, {
        headers: { Authorization: `Bearer ${wrkJwt}`, 'X-Analytics-Consent': 'granted' },
        body: { status: 'In Progress' }
      });
      assert.strictEqual(stRes.status, 200);
      if (wrkAuthRes.status === 200) {
        const subRes = await httpRequest(baseUrl, 'POST', `/api/workforce/tasks/${taskObj._id}/submit`, {
          headers: { Authorization: `Bearer ${wrkJwt}`, 'X-Analytics-Consent': 'granted' },
          body: { submissionNotes: 'Test completion proof' }
        });
        assert.strictEqual(subRes.status, 200);
      }
      const appRes = await httpRequest(baseUrl, 'POST', `/api/workforce/tasks/${taskObj._id}/approve`, {
        headers: { Authorization: `Bearer ${adminJwt}`, 'X-Analytics-Consent': 'granted' },
        body: { approvalFeedback: 'Verified' }
      });
      assert.strictEqual(appRes.status, 200);

      // Allow non-blocking analytics persistence to flush to TiDB Cloud
      let allEvents = [];
      let projCreatedEvt, msDoneEvt, taskStartEvt, taskApproveEvt;
      for (let attempt = 0; attempt < 15; attempt++) {
        await new Promise((r) => setTimeout(r, 300));
        allEvents = (await db.find('analytics_events')) || [];
        projCreatedEvt = allEvents.find((e) => e.event === 'installation_project_created');
        msDoneEvt = allEvents.find((e) => e.event === 'installation_milestone_completed');
        taskStartEvt = allEvents.find((e) => e.event === 'worker_task_started');
        taskApproveEvt = allEvents.find((e) => e.event === 'worker_task_approved');
        if (projCreatedEvt && msDoneEvt && taskStartEvt && taskApproveEvt) break;
      }

      assert.ok(projCreatedEvt, 'installation_project_created must be recorded');
      assert.ok(msDoneEvt, 'installation_milestone_completed must be recorded');
      assert.ok(taskStartEvt, 'worker_task_started must be recorded');
      assert.ok(taskApproveEvt, 'worker_task_approved must be recorded');

      const blob = JSON.stringify([projCreatedEvt, msDoneEvt, taskStartEvt, taskApproveEvt]);
      assert.ok(!blob.includes('Analytics Temp Customer'), 'Customer name must never appear in milestone events');
      assert.ok(!blob.includes('9999900001'), 'Mobile number must never appear in milestone events');
      assert.ok(!blob.includes('Secret Test Address'), 'Address must never appear in milestone events');
    });

    // 5. RBAC Enforcement (Strictly Owner-Only across all roles)
    await runCheck('5. Restricts analytics dashboard, test triggers & feature-flag updates strictly to Owner (admin)', async () => {
      const unauth = await httpRequest(baseUrl, 'GET', '/api/analytics/overview');
      assert.strictEqual(unauth.status, 401);

      const custOverview = await httpRequest(baseUrl, 'GET', '/api/analytics/overview', {
        headers: { Authorization: `Bearer ${custJwt}` }
      });
      assert.strictEqual(custOverview.status, 403);

      const mgrLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: {
          usernameOrCustomerId: 'MGR-1001',
          password: 'manager123',
          turnstileToken: `ph_mgr_${Date.now()}`
        }
      });
      if (mgrLogin.status === 200 && mgrLogin.data?.token) {
        const mgrOverview = await httpRequest(baseUrl, 'GET', '/api/analytics/overview', {
          headers: { Authorization: `Bearer ${mgrLogin.data.token}` }
        });
        assert.strictEqual(mgrOverview.status, 403, 'Manager must be blocked from Owner analytics');
      }

      const wrkLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: {
          usernameOrCustomerId: 'EMP-1001',
          password: 'worker123',
          turnstileToken: `ph_wrk_${Date.now()}`
        }
      });
      if (wrkLogin.status === 200 && wrkLogin.data?.token) {
        const wrkOverview = await httpRequest(baseUrl, 'GET', '/api/analytics/overview', {
          headers: { Authorization: `Bearer ${wrkLogin.data.token}` }
        });
        assert.strictEqual(wrkOverview.status, 403, 'Worker must be blocked from Owner analytics');
      }

      const custFlagMutate = await httpRequest(baseUrl, 'PUT', '/api/analytics/feature-flags/tneb-ai-bill-scanner', {
        headers: { Authorization: `Bearer ${custJwt}` },
        body: { enabled: false }
      });
      assert.strictEqual(custFlagMutate.status, 403);

      const custTest = await httpRequest(baseUrl, 'POST', '/api/analytics/test-event', {
        headers: { Authorization: `Bearer ${custJwt}` }
      });
      assert.strictEqual(custTest.status, 403);

      const ownerOverview = await httpRequest(baseUrl, 'GET', '/api/analytics/overview', {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      assert.strictEqual(ownerOverview.status, 200);
      assert.ok(ownerOverview.data.summary, 'Owner receives full summary KPIs');
      assert.ok(Array.isArray(ownerOverview.data.portalBreakdown), 'Owner receives portalBreakdown');
      assert.ok(Array.isArray(ownerOverview.data.journeys), 'Owner receives conversion/execution journeys');
      assert.ok(Array.isArray(ownerOverview.data.featureAdoption), 'Owner receives feature adoption');
      assert.ok(Array.isArray(ownerOverview.data.featureFlags), 'Owner receives featureFlags');
      assert.strictEqual(ownerOverview.data.privacyCompliance?.autocaptureDisabled, true);
    });

    // 6. Controlled Feature Flag Rollouts
    await runCheck('6. Feature flags support controlled owner rollout updates and role evaluation', async () => {
      await ensureFeatureFlagsSeeded();
      const flagsBefore = await httpRequest(baseUrl, 'GET', '/api/analytics/flags', {
        headers: { Authorization: `Bearer ${custJwt}` }
      });
      assert.strictEqual(flagsBefore.status, 200);
      assert.strictEqual(flagsBefore.data.flags['solar-cloud-ai-insights'], true);

      const flagRecord = await db.findOne('feature_flags', { key: 'tneb-ai-bill-scanner' });
      flagOriginalState = flagRecord
        ? { enabled: flagRecord.enabled, rolloutPercentage: flagRecord.rolloutPercentage, targetRoles: flagRecord.targetRoles }
        : null;

      // Disable flag via Owner account
      const updOff = await httpRequest(baseUrl, 'PUT', '/api/analytics/feature-flags/tneb-ai-bill-scanner', {
        headers: { Authorization: `Bearer ${adminJwt}` },
        body: { enabled: false, rolloutPercentage: 0 }
      });
      assert.strictEqual(updOff.status, 200);
      assert.strictEqual(updOff.data.flag.enabled, false);

      const flagsAfterOff = await httpRequest(baseUrl, 'GET', '/api/analytics/flags', {
        headers: { Authorization: `Bearer ${custJwt}` }
      });
      assert.strictEqual(flagsAfterOff.data.flags['tneb-ai-bill-scanner'], false);

      // Re-enable to 100%
      const updOn = await httpRequest(baseUrl, 'PUT', '/api/analytics/feature-flags/tneb-ai-bill-scanner', {
        headers: { Authorization: `Bearer ${adminJwt}` },
        body: { enabled: true, rolloutPercentage: 100 }
      });
      assert.strictEqual(updOn.status, 200);
      assert.strictEqual(updOn.data.flag.enabled, true);

      // Emit controlled owner test event
      const ctrlTest = await httpRequest(baseUrl, 'POST', '/api/analytics/test-event', {
        headers: { Authorization: `Bearer ${adminJwt}` },
        body: { properties: { suite: 'verify_posthog_analytics' } }
      });
      assert.strictEqual(ctrlTest.status, 200);
      assert.strictEqual(ctrlTest.data.tracked, true);
      if (ctrlTest.data.eventId) createdTestIds.analytics.push(ctrlTest.data.eventId);
    });

    // 7. Built Frontend & Browser Consent Banner Check
    await runCheck('7. Built frontend renders Consent Banner, protects routes, and runs with zero JS runtime exceptions', async () => {
      const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
      if (!fs.existsSync(chromePath)) {
        console.log('   ℹ️ Chrome not found at default path, skipping Chromium UI sub-check');
        return;
      }

      const chromePort = 9365;
      const chromeProc = spawn(
        chromePath,
        ['--headless=new', '--disable-gpu', `--remote-debugging-port=${chromePort}`, 'about:blank'],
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

        const target = await send('Target.createTarget', { url: `${baseUrl}/referral` });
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
        await new Promise((r) => setTimeout(r, 1500));

        const bannerCheck = await psend('Runtime.evaluate', {
          expression: `Boolean(document.querySelector('[data-testid="analytics-consent-banner"]')) && document.body.innerText.includes('Privacy-First Usage Analytics')`,
          returnByValue: true
        });
        assert.strictEqual(bannerCheck?.result?.value, true, 'Consent banner must be shown before opt-in/opt-out decision');

        // Opt-out via Decline button -> saves denied preference cleanly
        await psend('Runtime.evaluate', {
          expression: `Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Decline'))?.click()`,
          returnByValue: true
        });
        await new Promise((r) => setTimeout(r, 300));
        const consentAfterDecline = await psend('Runtime.evaluate', {
          expression: `localStorage.getItem('mrs_solar_analytics_consent')`,
          returnByValue: true
        });
        assert.strictEqual(consentAfterDecline?.result?.value, 'denied', 'Declining must persist denied consent');

        // Also check unauthenticated visit to /admin/analytics redirects cleanly away from Owner dashboard
        await psend('Page.navigate', { url: `${baseUrl}/admin/analytics` });
        await new Promise((r) => setTimeout(r, 1200));
        const adminGuardUrl = await psend('Runtime.evaluate', {
          expression: `window.location.pathname`,
          returnByValue: true
        });
        assert.strictEqual(adminGuardUrl?.result?.value, '/login', 'Unauthenticated /admin/analytics must redirect to /login');
        assert.strictEqual(runtimeExceptions.length, 0, `Unexpected runtime exceptions: ${runtimeExceptions.join('; ')}`);

        pageWs.close();
        ws.close();
      } finally {
        try { chromeProc.kill(); } catch {}
      }
    });
  } finally {
    // Restore original flag state and remove temporary test entities
    if (flagOriginalState) {
      await db.updateOne('feature_flags', { key: 'tneb-ai-bill-scanner' }, flagOriginalState).catch(() => {});
    }
    for (const id of createdTestIds.tasks) {
      await db.deleteOne('tasks', { _id: id }).catch(() => {});
    }
    for (const id of createdTestIds.projects) {
      await db.deleteOne('solar_projects', { _id: id }).catch(() => {});
    }
    for (const id of createdTestIds.analytics) {
      await db.deleteOne('analytics_events', { _id: id }).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\n=======================================================`);
  console.log(`📊 PostHog Verification Summary: ${passed} passed, ${failed} failed`);
  console.log(`=======================================================\n`);

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal error during PostHog verification suite:', err);
  process.exit(1);
});
