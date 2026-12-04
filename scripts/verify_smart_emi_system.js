/**
 * End-to-End Smart EMI & Solar Loan Management System Verification
 * Tests DB persistence, RBAC (Owner / Manager / Customer), 0%-20% interest formulas,
 * 20.01% rejection, UTR verification vs non-auto-paid guarantee, duplicate payment block,
 * overdue tracking, 7d/3d/0d/overdue reminders, loan term agreement audit log,
 * receipt generation, and desktop + mobile Headless Chrome UI checks.
 *
 * Uses isolated synthetic records and restores/cleans all test data in finally{}.
 *
 * Run:
 *   node --dns-result-order=ipv4first scripts/verify_smart_emi_system.js
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import app, { db } from '../backend/app.js';
import { connectDB } from '../backend/database/db.js';
import { runDailyInterestAndPenaltyCheck, getISTDateString } from '../backend/utils/scheduler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, '..');
const JWT_SECRET = process.env.JWT_SECRET || 'mrs_solari_secret_key_13579';

const TEST_CUSTOMER_ID = 'SOL-EMI-TEST-001';
const TEST_NOTIF_CUST_ID = 'SOL-EMI-NOTIF-001';
const TEST_AUDIT_DATE = '2098-06-15';
const TEST_UTR_1 = '998877665544';
const TEST_UTR_2 = '998877665545';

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
    console.error('   ->', err?.stack || err);
  }
}

async function httpRequest(baseUrl, method, urlPath, { token, body, headers = {} } = {}) {
  const reqHeaders = { 'Content-Type': 'application/json', ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;

  const rawBody = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: rawBody
  });

  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();
  if (contentType.includes('text/html') || contentType.includes('text/csv')) {
    return { status: res.status, headers: res.headers, text, data: null };
  }

  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, headers: res.headers, text, data };
}

function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '2h' });
}

async function cleanupTestArtifacts() {
  for (const cid of [TEST_CUSTOMER_ID, TEST_NOTIF_CUST_ID]) {
    const custs = await db.find('customers', { customerId: cid }).catch(() => []);
    for (const c of custs) await db.deleteOne('customers', { _id: c._id }).catch(() => {});

    const users = await db.find('users', { customerId: cid }).catch(() => []);
    for (const u of users) await db.deleteOne('users', { _id: u._id }).catch(() => {});

    const payments = await db.find('payments', { customerId: cid }).catch(() => []);
    for (const p of payments) await db.deleteOne('payments', { _id: p._id }).catch(() => {});

    const apps = await db.find('loan_applications', { customerId: cid }).catch(() => []);
    for (const a of apps) await db.deleteOne('loan_applications', { _id: a._id }).catch(() => {});

    const notifs = await db.find('notifications', { customerId: cid }).catch(() => []);
    for (const n of notifs) await db.deleteOne('notifications', { _id: n._id }).catch(() => {});

    const audits = await db.find('audit_logs', { targetCustomerId: cid }).catch(() => []);
    for (const a of audits) await db.deleteOne('audit_logs', { _id: a._id }).catch(() => {});
  }

  const runDateIST = getISTDateString(new Date(`${TEST_AUDIT_DATE}T06:00:00.000Z`));
  await db.deleteOne('audit_runs', { auditDate: runDateIST }).catch(() => {});

  // Also sweep any stale synthetic 2098-06-15 (~26,000d) overdue alerts if an earlier run interrupted
  const allNotifs = await db.find('notifications').catch(() => []);
  for (const n of allNotifs) {
    if (String(n.type || '').includes('Overdue_26')) {
      await db.deleteOne('notifications', { _id: n._id }).catch(() => {});
    }
  }
}

async function findChromeBinary() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

async function main() {
  process.env.NODE_ENV = 'test';
  await connectDB();

  const savedEmiConfig = await db.findOne('settings', { key: 'emi_config' }).catch(() => null);
  await cleanupTestArtifacts();

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const ownerUser = {
    _id: 'TEST-OWNER-01',
    username: 'TestOwner',
    role: 'admin',
    fullName: 'Santhosh Owner'
  };
  const managerUser = {
    _id: 'TEST-MGR-01',
    username: 'TestManager',
    role: 'manager',
    employeeId: 'MGR-1001',
    fullName: 'Suresh Manager'
  };
  const customerUser = {
    _id: 'TEST-CUST-USER-01',
    username: 'Test Customer EMI',
    role: 'customer',
    customerId: TEST_CUSTOMER_ID,
    fullName: 'Test Customer EMI'
  };

  const ownerToken = signToken(ownerUser);
  const managerToken = signToken(managerUser);
  const customerToken = signToken(customerUser);

  // Seed isolated synthetic test customer directly so existing live records are untouched
  await db.create('customers', {
    customerId: TEST_CUSTOMER_ID,
    fullName: 'Test Customer EMI',
    mobileNumber: '9876543299',
    email: '',
    district: 'Chennai',
    solarCapacity: 3,
    solarCost: 120000,
    downPayment: 20000,
    loanAmount: 100000,
    interestRate: 20,
    annualInterestRate: 20,
    interestRateType: 'annual',
    emiDuration: 24,
    monthlyEmi: 5089.58,
    loanStartDate: '2026-01-01',
    loanEndDate: '2028-01-01',
    loanStatus: 'Active',
    paymentStatus: 'Pending',
    batteryFreeMode: true,
    assignedWorkerId: 'EMP-1001',
    assignedWorkerName: 'Karthik Raja',
    emiSchedule: []
  });

  // Generate authentic 24m @ 20% p.a. schedule via backend calculation
  const calcInitRes = await httpRequest(baseUrl, 'POST', '/api/customer/emi/calculate', {
    token: customerToken,
    body: {
      solarCost: 120000,
      downPayment: 20000,
      loanAmount: 100000,
      annualInterestRate: 20,
      emiDuration: 24,
      startDate: '2026-01-01'
    }
  });
  await db.updateOne('customers', { customerId: TEST_CUSTOMER_ID }, {
    emiSchedule: calcInitRes.data.summary.schedule
  });

  let chromeProc = null;
  let userDataDir = '';

  try {
    // 1. Interest Rate Cap & Calculator Formulas (0%, 5%, 10%, 15%, 20%, reject 20.01%)
    await runCheck('1. EMI Calculator formulas (0%, 5%, 10%, 15%, 20%) & ₹1,00,000 @ 20%/24m + 20.01% rejection', async () => {
      const r0 = await httpRequest(baseUrl, 'POST', '/api/customer/emi/calculate', {
        token: customerToken,
        body: { solarCost: 120000, downPayment: 0, loanAmount: 120000, annualInterestRate: 0, emiDuration: 12 }
      });
      assert.strictEqual(r0.status, 200);
      assert.strictEqual(r0.data.summary.monthlyEmi, 10000);
      assert.strictEqual(r0.data.summary.totalInterest, 0);
      assert.strictEqual(r0.data.summary.totalRepayment, 120000);

      for (const rate of [5, 10, 15, 20]) {
        const res = await httpRequest(baseUrl, 'POST', '/api/customer/emi/calculate', {
          token: customerToken,
          body: { solarCost: 100000, downPayment: 0, loanAmount: 100000, annualInterestRate: rate, emiDuration: 24 }
        });
        assert.strictEqual(res.status, 200, `Rate ${rate}% must pass`);
        assert.strictEqual(res.data.summary.schedule.length, 24);
        assert.strictEqual(res.data.summary.schedule[23].remainingBalance, 0);
      }

      // Specific ₹1,00,000 @ 20% p.a. / 24m verification
      assert.strictEqual(calcInitRes.status, 200);
      assert.strictEqual(calcInitRes.data.summary.monthlyEmi, 5089.58);
      assert.strictEqual(calcInitRes.data.summary.schedule.length, 24);

      // Strict >20% rejection
      for (const illegalRate of [20.01, 21, 25]) {
        const bad = await httpRequest(baseUrl, 'POST', '/api/customer/emi/calculate', {
          token: customerToken,
          body: { solarCost: 100000, downPayment: 0, loanAmount: 100000, annualInterestRate: illegalRate, emiDuration: 24 }
        });
        assert.strictEqual(bad.status, 400, `Rate ${illegalRate}% must be rejected with 400`);
      }
    });

    // 2. Owner Settings & Manager RBAC Guard
    await runCheck('2. Owner Interest Governance (0-20% p.a.) & Manager 403 Rate-Mutation Block', async () => {
      const badPolicy = await httpRequest(baseUrl, 'PUT', '/api/admin/emi/settings', {
        token: ownerToken,
        body: { defaultAnnualInterestRate: 20.01, maxAnnualInterestRate: 20 }
      });
      assert.strictEqual(badPolicy.status, 400, 'Owner cannot set default > 20%');

      const badCap = await httpRequest(baseUrl, 'PUT', '/api/admin/emi/settings', {
        token: ownerToken,
        body: { defaultAnnualInterestRate: 12, maxAnnualInterestRate: 22 }
      });
      assert.strictEqual(badCap.status, 400, 'Owner cannot raise ceiling above 20%');

      const okPolicy = await httpRequest(baseUrl, 'PUT', '/api/admin/emi/settings', {
        token: ownerToken,
        body: { defaultAnnualInterestRate: 14, maxAnnualInterestRate: 20 }
      });
      assert.strictEqual(okPolicy.status, 200);
      assert.strictEqual(okPolicy.data.settings.defaultAnnualInterestRate, 14);

      // Manager must be BLOCKED (403) from changing rates or reviewing applications
      const mgrTryAdmin = await httpRequest(baseUrl, 'PUT', '/api/admin/emi/settings', {
        token: managerToken,
        body: { defaultAnnualInterestRate: 10, maxAnnualInterestRate: 20 }
      });
      assert.strictEqual(mgrTryAdmin.status, 403);

      const mgrTryOwn = await httpRequest(baseUrl, 'PUT', '/api/manager/emi-settings', {
        token: managerToken,
        body: { defaultAnnualInterestRate: 10 }
      });
      assert.strictEqual(mgrTryOwn.status, 403);

      const mgrOverview = await httpRequest(baseUrl, 'GET', '/api/manager/emi-overview', { token: managerToken });
      assert.strictEqual(mgrOverview.status, 200);
      assert.ok(Array.isArray(mgrOverview.data.customers));
      const leakedBank = JSON.stringify(mgrOverview.data.customers).includes('accountNumber');
      assert.strictEqual(leakedBank, false, 'Manager EMI overview must NOT expose raw customer bank details');

      const mgrCsv = await httpRequest(baseUrl, 'GET', '/api/manager/emi-collection-report?format=csv', { token: managerToken });
      assert.strictEqual(mgrCsv.status, 200);
      assert.ok(mgrCsv.text.includes('Customer ID,Customer Name'), 'Collection report CSV headers required');
    });

    // 3. Payment Verification, Non-Auto-Paid UTR, Rejection, Duplicate Prevention & Downloadable Receipt
    await runCheck('3. Customer UTR never auto-marks Paid, Reject UTR works, Duplicate blocked (409), Owner verifies & Receipt downloads', async () => {
      // Customer submits UTR for EMI #1
      const sub1 = await httpRequest(baseUrl, 'POST', '/api/customer/submit-utr', {
        token: customerToken,
        body: { emiNumber: 1, utr: TEST_UTR_1, paymentApp: 'PhonePe' }
      });
      assert.strictEqual(sub1.status, 200);
      assert.strictEqual(sub1.data.utrStatus, 'Pending Verification');

      // Ensure EMI #1 is NOT marked Paid
      const dashAfterSub = await httpRequest(baseUrl, 'GET', '/api/customer/dashboard', { token: customerToken });
      assert.strictEqual(dashAfterSub.status, 200);
      assert.notStrictEqual(dashAfterSub.data.emiSchedule[0].status, 'Paid', 'UTR submission must NEVER mark EMI as Paid');

      // Duplicate UTR submission blocked (409)
      const dupSub = await httpRequest(baseUrl, 'POST', '/api/customer/submit-utr', {
        token: customerToken,
        body: { emiNumber: 2, utrNumber: TEST_UTR_1 }
      });
      assert.strictEqual(dupSub.status, 409, 'Reusing same UTR on EMI #2 must return 409');

      // Owner rejects UTR -> EMI stays unpaid
      const rejectRes = await httpRequest(baseUrl, 'POST', '/api/admin/payments/reject-utr', {
        token: ownerToken,
        body: { customerId: TEST_CUSTOMER_ID, emiNumber: 1, utrNumber: TEST_UTR_1, reason: 'Invalid bank reference in statement' }
      });
      assert.strictEqual(rejectRes.status, 200);

      // Customer submits valid UTR_2
      const sub2 = await httpRequest(baseUrl, 'POST', '/api/customer/submit-utr', {
        token: customerToken,
        body: { emiNumber: 1, utrNumber: TEST_UTR_2, paymentApp: 'Google Pay' }
      });
      assert.strictEqual(sub2.status, 200);

      // Owner verifies and marks EMI #1 Paid
      const verifyPaid = await httpRequest(baseUrl, 'POST', '/api/admin/payments/mark-paid', {
        token: ownerToken,
        body: { customerId: TEST_CUSTOMER_ID, emiNumber: 1, utrNumber: TEST_UTR_2, paymentDate: '2026-02-01' }
      });
      assert.strictEqual(verifyPaid.status, 200);
      const receiptId = verifyPaid.data.payment.receiptId;
      assert.ok(receiptId, 'Verified payment must generate unique receiptId');

      // Duplicate mark-paid on EMI #1 blocked
      const dupPaid = await httpRequest(baseUrl, 'POST', '/api/admin/payments/mark-paid', {
        token: ownerToken,
        body: { customerId: TEST_CUSTOMER_ID, emiNumber: 1, utrNumber: '998877665599' }
      });
      assert.strictEqual(dupPaid.status, 400);

      // Duplicate UTR on EMI #2 blocked even by Owner
      const dupUtrOwner = await httpRequest(baseUrl, 'POST', '/api/admin/payments/mark-paid', {
        token: ownerToken,
        body: { customerId: TEST_CUSTOMER_ID, emiNumber: 2, utrNumber: TEST_UTR_2 }
      });
      assert.strictEqual(dupUtrOwner.status, 409);

      // Customer downloads HTML receipt
      const receiptRes = await httpRequest(baseUrl, 'GET', `/api/customer/payments/${receiptId}/receipt?download=1`, {
        token: customerToken
      });
      assert.strictEqual(receiptRes.status, 200);
      assert.ok(receiptRes.text.includes(receiptId) && receiptRes.text.includes(TEST_CUSTOMER_ID), 'Downloaded HTML receipt must include Receipt ID & Customer ID');
    });

    // 4. Loan Application Approval & Authorized Term Revision + Customer Consent + Persistence
    await runCheck('4. Loan Application workflow, Customer-Agreement guard on term revisions, & DB persistence', async () => {
      // Missing agreement rejected
      const noAgree = await httpRequest(baseUrl, 'POST', '/api/customer/loan-applications', {
        token: customerToken,
        body: { solarCost: 150000, downPayment: 30000, loanAmount: 120000, annualInterestRate: 15, emiDuration: 36, customerAgreed: false }
      });
      assert.strictEqual(noAgree.status, 400);

      // Valid application created
      const appRes = await httpRequest(baseUrl, 'POST', '/api/customer/loan-applications', {
        token: customerToken,
        body: { solarCost: 150000, downPayment: 30000, loanAmount: 120000, annualInterestRate: 15, emiDuration: 36, customerAgreed: true }
      });
      assert.strictEqual(appRes.status, 201);

      // Owner proposes lower 10% rate adjustment WITHOUT customerAgreed -> must NOT mutate active rate yet
      const proposeRes = await httpRequest(baseUrl, 'PUT', `/api/admin/customers/${TEST_CUSTOMER_ID}/loan-terms`, {
        token: ownerToken,
        body: { annualInterestRate: 10, emiDuration: 24, loanAmount: 100000, downPayment: 20000, customerAgreed: false, reason: 'Good payment loyalty rate reduction' }
      });
      assert.strictEqual(proposeRes.status, 200);
      assert.strictEqual(proposeRes.data.awaitingCustomerAgreement, true);

      const checkBeforeConsent = await httpRequest(baseUrl, 'GET', '/api/customer/dashboard', { token: customerToken });
      assert.strictEqual(checkBeforeConsent.data.annualInterestRate, 20, 'Active rate must stay 20% until customer agrees');
      assert.strictEqual(checkBeforeConsent.data.pendingTermRevision.annualInterestRate, 10);

      // Customer agrees via Portal -> activates 10% rate cleanly
      const confirmRes = await httpRequest(baseUrl, 'POST', '/api/customer/loan-agreement', {
        token: customerToken,
        body: { revisionId: checkBeforeConsent.data.pendingTermRevision.revisionId, agreed: true }
      });
      assert.strictEqual(confirmRes.status, 200);

      // Re-fetch with freshly signed token (simulating refresh / logout+login persistence)
      const freshToken = signToken(customerUser);
      const afterRefresh = await httpRequest(baseUrl, 'GET', '/api/customer/dashboard', { token: freshToken });
      assert.strictEqual(afterRefresh.data.annualInterestRate, 10, 'Persisted agreed rate must be 10% after refresh');
      assert.strictEqual(afterRefresh.data.emiSchedule[0].status, 'Paid', 'Previously verified EMI #1 Paid status must persist');
    });

    // 5. Overdue Tracking + Automated Reminders (7d, 3d, 0d, overdue) + Owner Portfolio KPIs
    await runCheck('5. Automated 7d/3d/due-today/overdue notifications & Owner Portfolio Report metrics', async () => {
      const checkDate = new Date(`${TEST_AUDIT_DATE}T06:00:00.000Z`);
      await db.create('customers', {
        customerId: TEST_NOTIF_CUST_ID,
        fullName: 'Reminder Cron Verify',
        loanAmount: 40000,
        interestRate: 12,
        interestRateType: 'annual',
        emiDuration: 4,
        loanStatus: 'Active',
        paymentStatus: 'Pending',
        emiSchedule: [
          { emiNumber: 1, dueDate: '2098-06-12', emiAmount: 5000, principalPaid: 4200, interestPaid: 800, remainingBalance: 35800, status: 'Pending', paidAmount: 0, lateFee: 0, totalOutstanding: 5000 },
          { emiNumber: 2, dueDate: '2098-06-15', emiAmount: 5000, principalPaid: 4250, interestPaid: 750, remainingBalance: 31550, status: 'Pending', paidAmount: 0, lateFee: 0, totalOutstanding: 5000 },
          { emiNumber: 3, dueDate: '2098-06-18', emiAmount: 5000, principalPaid: 4300, interestPaid: 700, remainingBalance: 27250, status: 'Pending', paidAmount: 0, lateFee: 0, totalOutstanding: 5000 },
          { emiNumber: 4, dueDate: '2098-06-22', emiAmount: 5000, principalPaid: 4350, interestPaid: 650, remainingBalance: 22900, status: 'Pending', paidAmount: 0, lateFee: 0, totalOutstanding: 5000 }
        ]
      });

      await runDailyInterestAndPenaltyCheck(checkDate, { triggeredBy: 'verify-script', force: true, onlyCustomerId: TEST_NOTIF_CUST_ID });
      const notifs = await db.find('notifications', { customerId: TEST_NOTIF_CUST_ID });
      const types = notifs.map((n) => n.type);
      assert.ok(types.includes('EMI_Reminder_7d'), 'Must create 7-days-before-due notification');
      assert.ok(types.includes('EMI_Reminder_3d'), 'Must create 3-days-before-due notification');
      assert.ok(types.includes('EMI_Due_Today'), 'Must create due-today notification');
      assert.ok(types.some((t) => t.startsWith('Customer_Overdue_')), 'Must create overdue notification');

      const ownerPortfolio = await httpRequest(baseUrl, 'GET', '/api/admin/emi/portfolio-report', { token: ownerToken });
      assert.strictEqual(ownerPortfolio.status, 200);
      assert.ok(ownerPortfolio.data.summary.totalActiveLoans >= 1);
      assert.ok(ownerPortfolio.data.auditLogs.length >= 1, 'Owner audit logs must contain loan/rate actions');
    });

    // 6. Headless Chrome UI & Mobile Responsiveness Check (if Chrome/Edge + built dist exist)
    const chromeBin = await findChromeBinary();
    const distExists = fs.existsSync(path.join(projectRoot, 'frontend', 'dist', 'index.html'));
    if (chromeBin && distExists) {
      await runCheck('6. Headless Chrome UI & Mobile (390px) Smart EMI Portal, Owner Console & Manager Tracking', async () => {
        userDataDir = path.join(projectRoot, `.tmp-chrome-emi-${Date.now()}`);
        chromeProc = spawn(chromeBin, [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          '--remote-debugging-port=0',
          `--user-data-dir=${userDataDir}`,
          'about:blank'
        ], { stdio: ['ignore', 'pipe', 'pipe'] });

        const wsUrl = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Chrome DevTools timeout')), 12000);
          let errBuf = '';
          chromeProc.stderr.on('data', (d) => {
            errBuf += d.toString();
            const m = errBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (m) {
              clearTimeout(timer);
              resolve(m[1]);
            }
          });
        });

        const ws = new WebSocket(wsUrl.replace(/ws:\/\/[^/]+/, wsUrl.match(/ws:\/\/[^/]+/)[0]));
        const targetsRes = await fetch(`http://${new URL(wsUrl).host}/json/list`);
        const targets = await targetsRes.json();
        const pageWsUrl = targets[0].webSocketDebuggerUrl;
        ws.close();

        const pws = new WebSocket(pageWsUrl);
        await new Promise((res) => pws.addEventListener('open', res));
        let msgId = 0;
        const runtimeExceptions = [];
        const pendingMap = new Map();
        pws.addEventListener('message', (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.method === 'Runtime.exceptionThrown') {
            runtimeExceptions.push(msg.params?.exceptionDetails?.text || 'Exception');
          }
          if (msg.id && pendingMap.has(msg.id)) {
            const { resolve, reject } = pendingMap.get(msg.id);
            pendingMap.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          }
        });
        const psend = (method, params = {}) => new Promise((resolve, reject) => {
          const id = ++msgId;
          pendingMap.set(id, { resolve, reject });
          pws.send(JSON.stringify({ id, method, params }));
        });

        await psend('Page.enable');
        await psend('Runtime.enable');
        await psend('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, deviceScaleFactor: 1, mobile: false });
        await psend('Page.navigate', { url: `${baseUrl}/login` });
        await new Promise((r) => setTimeout(r, 1200));

        const waitForText = async (needle, timeoutMs = 10000) => {
          const start = Date.now();
          const low = String(needle).toLowerCase();
          while (Date.now() - start < timeoutMs) {
            const r = await psend('Runtime.evaluate', {
              expression: `(document.body.innerText || '').toLowerCase().includes(${JSON.stringify(low)})`,
              returnByValue: true
            });
            if (r?.result?.value) return true;
            await new Promise((r2) => setTimeout(r2, 250));
          }
          const diag = await psend('Runtime.evaluate', {
            expression: `({ url: window.location.href, text: (document.body.innerText || '').slice(0, 400) })`,
            returnByValue: true
          });
          console.warn('   [Chrome Diag] Timeout waiting for:', needle, JSON.stringify(diag?.result?.value));
          return false;
        };

        // Customer Portal Check (Desktop + Folder #2 Payments + Calculator Example + Mobile 390px)
        await psend('Runtime.evaluate', {
          expression: `(() => {
            localStorage.setItem('mrs_solar_analytics_consent', 'denied');
            localStorage.setItem('mrs_solar_lang', 'en');
            localStorage.setItem('i18nextLng', 'en');
            localStorage.setItem('mrs_solar_token', ${JSON.stringify(customerToken)});
            localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(customerUser))});
            window.location.href = '/customer';
          })()`,
          returnByValue: true
        });
        assert.ok(await waitForText('folder #2'), 'Customer portal folders must load');
        await psend('Runtime.evaluate', {
          expression: `(() => {
            const tab = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').toLowerCase().includes('folder #2') || (b.innerText || '').toLowerCase().includes('payment option'));
            if (tab) tab.click();
          })()`,
          returnByValue: true
        });
        assert.ok(await waitForText('Smart EMI & Solar Loan Calculator'), 'Customer portal must show Smart EMI section');
        await psend('Runtime.evaluate', {
          expression: `(() => {
            const exBtn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').includes('20% / 24m Example'));
            if (exBtn) exBtn.click();
          })()`,
          returnByValue: true
        });
        assert.ok(await waitForText('5,089.58'), 'Calculator must show ₹5,089.58 monthly EMI for ₹1,00,000 @ 20% / 24m');
        await psend('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await new Promise((r) => setTimeout(r, 800));
        const custCheck = await psend('Runtime.evaluate', {
          expression: `({
            hasRate: (document.body.innerText || '').toLowerCase().includes('max allowed: 20%'),
            hasSummary: (document.body.innerText || '').toLowerCase().includes('total loan amount') && (document.body.innerText || '').toLowerCase().includes('remaining balance'),
            hasNoOverflow: document.documentElement.scrollWidth <= window.innerWidth + 8
          })`,
          returnByValue: true
        });
        assert.strictEqual(custCheck.result.value.hasRate, true, 'Customer calculator must display Max 20% cap');
        assert.strictEqual(custCheck.result.value.hasSummary, true, 'Customer portal must show Total Loan Amount and Remaining Balance');
        assert.strictEqual(custCheck.result.value.hasNoOverflow, true, 'Customer portal mobile 390px must fit without horizontal overflow');

        // Owner Dashboard Check
        await psend('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, deviceScaleFactor: 1, mobile: false });
        await psend('Runtime.evaluate', {
          expression: `(() => {
            localStorage.setItem('mrs_solar_token', ${JSON.stringify(ownerToken)});
            localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(ownerUser))});
            window.location.href = '/admin';
          })()`,
          returnByValue: true
        });
        assert.ok(await waitForText('Smart EMI & Solar Loan Management Console'), 'Owner dashboard must render Smart EMI Console');

        // Manager Dashboard Check
        await psend('Runtime.evaluate', {
          expression: `(() => {
            localStorage.setItem('mrs_solar_token', ${JSON.stringify(managerToken)});
            localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(managerUser))});
            window.location.href = '/manager';
          })()`,
          returnByValue: true
        });
        assert.ok(await waitForText('Customer EMI Tracking & Collection Reports'), 'Manager dashboard must render EMI Tracking panel');
        assert.strictEqual(runtimeExceptions.length, 0, `Zero browser runtime errors expected: ${JSON.stringify(runtimeExceptions)}`);

        pws.close();
      });
    } else {
      console.log('ℹ️ Skipping Headless Chrome UI check (Chrome/dist missing locally).');
    }
  } finally {
    await cleanupTestArtifacts();
    if (savedEmiConfig) {
      await db.updateOne('settings', { key: 'emi_config' }, savedEmiConfig).catch(() => {});
    } else {
      await db.deleteOne('settings', { key: 'emi_config' }).catch(() => {});
    }
    if (chromeProc) {
      try { chromeProc.kill(); } catch {}
    }
    if (userDataDir && fs.existsSync(userDataDir)) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
    try { server.closeAllConnections?.(); } catch {}
    server.close();
  }

  console.log(`\n══════════════════════════════════════════════════════`);
  console.log(`☀️ Smart EMI Verification: ${passed} Passed, ${failed} Failed`);
  console.log(`══════════════════════════════════════════════════════\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
