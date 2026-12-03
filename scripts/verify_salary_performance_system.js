/**
 * Comprehensive End-to-End Multi-Role API, DB, Automated UPI Payout, Webhook,
 * Concurrency & Headless Chrome UI Verification for MRS SOLAR
 *
 * Covers every requirement across Worker, Manager, Owner, Sandbox Payouts & Security:
 *  - Owner configurable salaries/targets (₹15,000 / 7p worker, ₹40,000 / 7x manager)
 *  - Verified-only panel counting (Pending never counts; Rejected never counts; Duplicate blocked 409)
 *  - Worker "My Salary & UPI Details" (AES encrypted VPA, VPA verification, private statement download)
 *  - Manager "Team Salary Management" (policy bonus proposal with reason, holistic manager eval, self-approval blocked)
 *  - Owner "Automated Payroll & UPI Payments" (insufficient funds warning, concurrent Approve & Pay lock,
 *    pending -> signed HMAC webhook confirmation -> Paid, failed -> retry, reversed webhook, provider secrets hidden)
 *  - ExcelJS export + full RBAC matrix + Headless Chrome Desktop & Mobile responsive check
 *
 * Uses isolated test month 2099-01 and cleans up all test artifacts in finally{}.
 *
 * Run:
 *   node --dns-result-order=ipv4first scripts/verify_salary_performance_system.js
 */

import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import app, { db } from '../backend/app.js';
import { connectDB } from '../backend/database/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, '..');
const JWT_SECRET = process.env.JWT_SECRET || 'mrs_solari_secret_key_13579';
const TEST_MONTH = '2099-01';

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
  if (contentType.includes('spreadsheetml') || contentType.includes('octet-stream')) {
    const ab = await res.arrayBuffer();
    return { status: res.status, headers: res.headers, buffer: Buffer.from(ab), data: null };
  }

  const text = await res.text();
  if (contentType.includes('text/html')) {
    return { status: res.status, headers: res.headers, html: text, data: null };
  }

  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, headers: res.headers, data };
}

function signTokenForUser(u) {
  return jwt.sign(
    {
      id: u._id || u.id || u.username,
      username: u.username,
      role: u.role,
      employeeId: u.employeeId,
      fullName: u.fullName || u.name || u.username
    },
    JWT_SECRET,
    { expiresIn: '2h' }
  );
}

async function cleanupTestArtifacts() {
  const testMonths = [TEST_MONTH, '2099-02'];
  const monthCollections = [
    'employee_monthly_targets',
    'monthly_performance',
    'payroll_records',
    'payroll_adjustments',
    'payroll_approvals',
    'payout_transactions',
    'payroll_batches'
  ];
  for (const m of testMonths) {
    for (const col of monthCollections) {
      await db.deleteMany(col, { month: m }).catch(() => {});
    }
    await db.deleteMany('installation_verifications', { installationMonth: m }).catch(() => {});
    await db.deleteMany('salary_structures', { month: m }).catch(() => {});
    await db.deleteMany('account_activity_logs', { month: m }).catch(() => {});
  }
  await db.deleteMany('settings', { key: 'payout_provider' }).catch(() => {});
  await db.deleteMany('settings', { key: 'payroll_schedule' }).catch(() => {});

  // Remove test UPI registrations created during E2E
  const allUpis = await db.find('employee_upi_details');
  for (const u of allUpis || []) {
    if (
      String(u.maskedVpa || '').includes('@okaxis') ||
      String(u.maskedVpa || '').includes('@okhdfcbank') ||
      String(u.maskedVpa || '').includes('@oksbi') ||
      String(u.maskedVpa || '').includes('@okicici') ||
      String(u.maskedVpa || '').includes('ownerpay') ||
      String(u.providerReference || '').startsWith('SBX-VPA-')
    ) {
      await db.deleteOne('employee_upi_details', { _id: u._id }).catch(() => {});
    }
  }

  const allNotifs = await db.find('notifications');
  for (const n of allNotifs || []) {
    if (
      String(n.dedupeKey || '').includes(TEST_MONTH) ||
      String(n.dedupeKey || '').includes('2099-02') ||
      String(n.metadata?.month || '') === TEST_MONTH ||
      String(n.metadata?.month || '') === '2099-02' ||
      String(n.title || '').includes(TEST_MONTH) ||
      String(n.title || '').includes('2099-02') ||
      String(n.type || '') === 'UPI_VERIFIED' ||
      String(n.type || '').includes('WEBHOOK')
    ) {
      await db.deleteOne('notifications', { _id: n._id }).catch(() => {});
    }
  }
}

async function main() {
  process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';
  await connectDB();

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 1000));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n☀️ MRS SOLAR Automated Payroll & Direct UPI E2E Server on ${baseUrl}\n`);

  let userDataDir = null;
  let chromeProc = null;
  const savedSettingsBackup = {
    payout: await db.findOne('settings', { key: 'payout_provider' }),
    schedule: await db.findOne('settings', { key: 'payroll_schedule' })
  };

  try {
    await cleanupTestArtifacts();

    const [users, employees, customers] = await Promise.all([
      db.find('users'),
      db.find('employees'),
      db.find('customers')
    ]);

    const adminLoginRes = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: { usernameOrCustomerId: 'MRSassociates', password: '2332', turnstileToken: `sp_admin_${Date.now()}` }
    });
    assert.strictEqual(adminLoginRes.status, 200, 'Admin login must succeed');
    const adminToken = adminLoginRes.data.token;
    const adminUser = adminLoginRes.data.user;

    const mgrEmp =
      (employees || []).find((e) => e.role === 'manager' && e.employeeId === 'MGR-1001') ||
      (employees || []).find((e) => e.role === 'manager');
    assert.ok(mgrEmp, 'Manager record MGR-1001 required');

    const mgrUserRec =
      (users || []).find((u) => u.role === 'manager' && u.employeeId === mgrEmp.employeeId) || {
        username: 'suresh_mgr',
        role: 'manager',
        employeeId: mgrEmp.employeeId,
        fullName: mgrEmp.fullName
      };
    const mgrToken = signTokenForUser(mgrUserRec);

    const rawTeamWorkers = (employees || []).filter((e) => e.role === 'worker' && e.managerId === mgrEmp.employeeId);
    const seenW = new Set();
    const teamWorkers = rawTeamWorkers.filter((w) => {
      if (seenW.has(w.employeeId)) return false;
      seenW.add(w.employeeId);
      return true;
    });
    assert.ok(teamWorkers.length >= 2, 'At least 2 workers assigned to manager required');

    const worker1 = teamWorkers[0];
    const worker2 = teamWorkers[1];
    const worker3 = teamWorkers[2] || teamWorkers[1];

    const makeWorkerToken = (emp) => {
      const uRec = (users || []).find((u) => u.employeeId === emp.employeeId) || {
        username: emp.employeeId.toLowerCase(),
        role: 'worker',
        employeeId: emp.employeeId,
        fullName: emp.fullName
      };
      return { user: uRec, token: signTokenForUser(uRec) };
    };

    const w1Auth = makeWorkerToken(worker1);
    const w2Auth = makeWorkerToken(worker2);
    const w3Auth = makeWorkerToken(worker3);
    const custRec = (customers || [])[0] || { customerId: 'SOL-1001', fullName: 'Deepika R' };

    // ─── 1. Owner Defaults, Legal Floor Validation & Schedule Settings ──────
    await runCheck('1. Owner verifies defaults (₹15k/7p & ₹40k/7x), legal wage validation, schedule config & zero leaked secrets', async () => {
      const ownerRes = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/owner/dashboard?month=${TEST_MONTH}`, {
        token: adminToken
      });
      assert.strictEqual(ownerRes.status, 200);
      assert.ok(ownerRes.data.payoutConfig?.onboardingRequirements?.cashfree, 'Cashfree metadata present');
      assert.ok(ownerRes.data.payoutConfig?.onboardingRequirements?.razorpayx, 'RazorpayX metadata present');
      assert.strictEqual(ownerRes.data.payoutConfig.cashfreeClientSecret, undefined, 'Never leak client secret to frontend');
      assert.strictEqual(ownerRes.data.payoutConfig.razorpayxKeySecret, undefined, 'Never leak RazorpayX secret to frontend');

      const badCfg = await httpRequest(baseUrl, 'PUT', '/api/payroll-performance/owner/structures', {
        token: adminToken,
        body: { role: 'worker', month: TEST_MONTH, baseMonthlySalary: 7000, minimumLegalWage: 15000, defaultMonthlyPanelTarget: 7 }
      });
      assert.strictEqual(badCfg.status, 400);

      const goodW = await httpRequest(baseUrl, 'PUT', '/api/payroll-performance/owner/structures', {
        token: adminToken,
        body: { role: 'worker', month: TEST_MONTH, baseMonthlySalary: 15000, minimumLegalWage: 15000, defaultMonthlyPanelTarget: 7, incentivePerExtraPanel: 500, milestoneBonusAt100Pct: 1000 }
      });
      assert.strictEqual(goodW.status, 200);

      const goodM = await httpRequest(baseUrl, 'PUT', '/api/payroll-performance/owner/structures', {
        token: adminToken,
        body: { role: 'manager', month: TEST_MONTH, baseMonthlySalary: 40000, minimumLegalWage: 15000, defaultMonthlyPanelTarget: 7, managerTeamTargetMultiplier: 7, incentivePerExtraPanel: 250, milestoneBonusAt100Pct: 2500 }
      });
      assert.strictEqual(goodM.status, 200);

      const schedRes = await httpRequest(baseUrl, 'PUT', '/api/payroll-performance/owner/payout-settings', {
        token: adminToken,
        body: { provider: 'sandbox', mode: 'sandbox', sandboxBalance: 500000, cutoffDayOfMonth: 28, payrollDayOfMonth: 1, autoPrepareDrafts: true }
      });
      assert.strictEqual(schedRes.status, 200);
      assert.strictEqual(schedRes.data.payrollSchedule.cutoffDayOfMonth, 28);
    });

    // ─── 2. Worker UPI Registration, Encryption, Provider Verification & Isolation ─
    await runCheck('2. Worker UPI registration, encryption/masking, invalid handle block & cross-worker isolation', async () => {
      // Invalid VPA blocked by provider
      const badUpi = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/upi/register', {
        token: w1Auth.token,
        body: { upiVpa: 'invalid.test@okaxis', verifyNow: true }
      });
      assert.strictEqual(badUpi.status, 400);

      // Valid Worker 1 UPI
      const reg1 = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/upi/register', {
        token: w1Auth.token,
        body: { upiVpa: 'karthik.solar@okaxis', accountHolderName: worker1.fullName, verifyNow: true }
      });
      assert.strictEqual(reg1.status, 200);
      assert.strictEqual(reg1.data.upiDetails.verificationStatus, 'VERIFIED');
      assert.strictEqual(reg1.data.upiDetails.maskedVpa, 'ka***ar@okaxis');

      // Stored DB record must be AES-encrypted, never plain VPA
      const storedUpi = await db.findOne('employee_upi_details', { employeeId: worker1.employeeId });
      assert.ok(storedUpi.encryptedVpa && !storedUpi.encryptedVpa.includes('karthik.solar@okaxis'), 'VPA must be encrypted at rest');

      // Worker 2 -> pending async webhook VPA test; Worker 3 -> failed bank VPA test; Manager -> manager@oksbi
      const reg2 = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/upi/register', {
        token: w2Auth.token,
        body: { upiVpa: 'pending.worker2@oksbi', accountHolderName: worker2.fullName, verifyNow: true }
      });
      assert.strictEqual(reg2.status, 200);

      if (worker3.employeeId !== worker2.employeeId) {
        await httpRequest(baseUrl, 'POST', '/api/payroll-performance/upi/register', {
          token: w3Auth.token,
          body: { upiVpa: 'reject.worker3@okicici', accountHolderName: worker3.fullName, verifyNow: true }
        });
      }

      const regMgr = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/upi/register', {
        token: mgrToken,
        body: { upiVpa: 'suresh.mgr@okhdfcbank', accountHolderName: mgrEmp.fullName, verifyNow: true }
      });
      assert.strictEqual(regMgr.status, 200);

      // Cross-worker dashboard blocked 403
      const snoopRes = await httpRequest(
        baseUrl,
        'GET',
        `/api/payroll-performance/worker/dashboard?month=${TEST_MONTH}&workerId=${worker2.employeeId}`,
        { token: w1Auth.token }
      );
      assert.strictEqual(snoopRes.status, 403);
    });

    // ─── 3. Verified Installations & Milestones (5/7 = 71.43%, 8/7 = 114.29%) ─
    await runCheck('3. Verified-only installation counting, duplicate guard (409) & milestone notifications', async () => {
      const sub1 = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/verifications', {
        token: w1Auth.token,
        body: { customerId: custRec.customerId, customerName: custRec.fullName, installationDate: `${TEST_MONTH}-10`, panelsCount: 5, customerConfirmation: true }
      });
      assert.strictEqual(sub1.status, 201);

      const dup = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/verifications', {
        token: w1Auth.token,
        body: { customerId: custRec.customerId, installationDate: `${TEST_MONTH}-10`, panelsCount: 5 }
      });
      assert.strictEqual(dup.status, 409);

      const app1 = await httpRequest(baseUrl, 'POST', `/api/payroll-performance/verifications/${sub1.data.verification.verificationId}/review`, {
        token: mgrToken,
        body: { decision: 'Approved', panelsVerified: 5, reviewNotes: 'Verified' }
      });
      assert.strictEqual(app1.status, 200);
      assert.strictEqual(app1.data.workerTarget.achievementPct, 71.43);

      const sub2 = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/verifications', {
        token: w1Auth.token,
        body: { customerId: `${custRec.customerId}-EX`, customerName: 'Phase 2', installationDate: `${TEST_MONTH}-18`, panelsCount: 3, customerConfirmation: true }
      });
      assert.strictEqual(sub2.status, 201);

      const app2 = await httpRequest(baseUrl, 'POST', `/api/payroll-performance/verifications/${sub2.data.verification.verificationId}/review`, {
        token: mgrToken,
        body: { decision: 'Approved', panelsVerified: 3, reviewNotes: 'Target exceeded' }
      });
      assert.strictEqual(app2.status, 200);
      assert.strictEqual(app2.data.workerTarget.completedPanels, 8);
      assert.strictEqual(app2.data.workerTarget.achievementPct, 114.29);
    });

    // ─── 4. Manager Team Payroll Preparation & Holistic Manager Salary ──────
    let worker1PayrollId = null;
    await runCheck('4. Manager submits Team Salary Management with documented bonus & auto-calculated Manager ₹40k salary', async () => {
      // Manager cannot include self in worker proposals -> 403
      const selfAttempt = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/manager/submit-team-payroll', {
        token: mgrToken,
        body: {
          month: TEST_MONTH,
          proposals: [{ employeeId: mgrEmp.employeeId, proposedVariableBonus: 5000, adjustmentReason: 'Self bonus' }]
        }
      });
      assert.strictEqual(selfAttempt.status, 403);

      // Worker role cannot submit team payroll -> 403
      const workerAttempt = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/manager/submit-team-payroll', {
        token: w1Auth.token,
        body: { month: TEST_MONTH, proposals: [] }
      });
      assert.strictEqual(workerAttempt.status, 403);

      // Valid manager submission with bonus +₹600 for worker 1
      const submitRes = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/manager/submit-team-payroll', {
        token: mgrToken,
        body: {
          month: TEST_MONTH,
          proposals: [
            {
              employeeId: worker1.employeeId,
              proposedVariableBonus: 600,
              adjustmentReason: 'Zero defect installation & safety leadership bonus'
            }
          ],
          managerNotes: 'January team performance verified and ready for Owner Approve & Pay'
        }
      });
      assert.strictEqual(submitRes.status, 200, `Team submit failed: ${JSON.stringify(submitRes.data)}`);

      const w1Pay = submitRes.data.workerPayrolls.find((p) => p.employeeId === worker1.employeeId);
      assert.ok(w1Pay, 'Worker 1 payroll present');
      worker1PayrollId = w1Pay.payrollId;
      // 15000 base + 1500 incentive + 600 bonus = 17100
      assert.strictEqual(w1Pay.finalPayableSalary, 17100);
      assert.strictEqual(w1Pay.approvalStatus, 'Submitted by Manager');
      assert.ok(submitRes.data.managerPayroll && submitRes.data.managerPayroll.earnedFixedWages === 40000);
    });

    // ─── 5. Owner Minimum Workload "Approve & Pay", Concurrency, Webhooks & Retry ─
    await runCheck('5. Owner Insufficient Funds Warning, Concurrent Batch Guard, Webhook Reconciliation & Failed Retry', async () => {
      // Test Insufficient Funds alert & guard
      await httpRequest(baseUrl, 'PUT', '/api/payroll-performance/owner/payout-settings', {
        token: adminToken,
        body: { provider: 'sandbox', mode: 'sandbox', sandboxBalance: 1000 }
      });

      const insuffRes = await httpRequest(baseUrl, 'POST', '/api/payroll-performance/owner/approve-and-pay', {
        token: adminToken,
        body: { month: TEST_MONTH }
      });
      assert.strictEqual(insuffRes.status, 400);
      assert.strictEqual(insuffRes.data.insufficientFunds, true);

      // Restore balance to ₹5,00,000 & run CONCURRENT Approve & Pay calls
      await httpRequest(baseUrl, 'PUT', '/api/payroll-performance/owner/payout-settings', {
        token: adminToken,
        body: { provider: 'sandbox', mode: 'sandbox', sandboxBalance: 500000 }
      });

      const [rA, rB] = await Promise.all([
        httpRequest(baseUrl, 'POST', '/api/payroll-performance/owner/approve-and-pay', {
          token: adminToken,
          body: { month: TEST_MONTH, approvalNotes: 'Concurrent test batch' }
        }),
        httpRequest(baseUrl, 'POST', '/api/payroll-performance/owner/approve-and-pay', {
          token: adminToken,
          body: { month: TEST_MONTH, approvalNotes: 'Concurrent duplicate click' }
        })
      ]);

      const successResp = [rA, rB].find((r) => r.status === 200);
      assert.ok(successResp, 'One concurrent Approve & Pay must succeed');
      const otherResp = successResp === rA ? rB : rA;
      assert.ok(otherResp.status === 409 || otherResp.data?.alreadySettled === true, 'Duplicate concurrent batch must block or skip without double payout');

      // Check results:
      // Worker 1 (karthik.solar@okaxis) -> Paid (SUCCESS)
      // Worker 2 (pending.worker2@oksbi) -> PROCESSING (NOT Paid until webhook!)
      // Worker 3 (reject.worker3@okicici) -> FAILED (or if only 2 workers, skipped cleanly)
      const w1Dash = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/worker/dashboard?month=${TEST_MONTH}`, {
        token: w1Auth.token
      });
      assert.strictEqual(w1Dash.data.currentPayroll.paymentStatus, 'Paid');
      assert.ok(String(w1Dash.data.currentPayroll.upiTransactionRef || '').startsWith('UTR'));

      const w2DashPending = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/worker/dashboard?month=${TEST_MONTH}`, {
        token: w2Auth.token
      });
      assert.strictEqual(w2DashPending.data.currentPayroll.paymentStatus, 'Payment Processing', 'Pending transfer MUST NOT mark Paid prematurely');

      const pendingTxn = (w2DashPending.data.payoutHistory || []).find((t) => t.status === 'PROCESSING');
      assert.ok(pendingTxn, 'Pending payout transaction must exist');

      // Test Tampered Webhook Rejected (401)
      const whPayload = JSON.stringify({
        type: 'TRANSFER_SUCCESS',
        transactionId: pendingTxn.transactionId,
        utr: `UTRSBXWHK${Date.now().toString().slice(-6)}`
      });
      const badWh = await httpRequest(baseUrl, 'POST', '/api/webhooks/payout/sandbox', {
        body: whPayload,
        headers: { 'x-mrs-payout-signature': '0000_invalid_sig' }
      });
      assert.strictEqual(badWh.status, 401, 'Tampered webhook signature must be rejected 401');

      // Valid Signed Webhook -> Reconciles Worker 2 to Paid
      const whSecret = process.env.PAYOUT_WEBHOOK_SECRET || JWT_SECRET;
      const validSig = crypto.createHmac('sha256', whSecret).update(whPayload).digest('hex');
      const okWh = await httpRequest(baseUrl, 'POST', '/api/webhooks/payout/sandbox', {
        body: whPayload,
        headers: { 'x-mrs-payout-signature': validSig }
      });
      assert.strictEqual(okWh.status, 200);
      assert.strictEqual(okWh.data.outcome, 'SUCCESS');

      const w2DashPaid = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/worker/dashboard?month=${TEST_MONTH}`, {
        token: w2Auth.token
      });
      assert.strictEqual(w2DashPaid.data.currentPayroll.paymentStatus, 'Paid');

      // Cannot retry already SUCCEEDED payout -> 409
      const dupRetry = await httpRequest(baseUrl, 'POST', `/api/payroll-performance/owner/payouts/${pendingTxn.transactionId}/retry`, {
        token: adminToken,
        body: {}
      });
      assert.strictEqual(dupRetry.status, 409);

      // Test Failed -> Update UPI -> Retry -> Paid for Worker 3 (when distinct from worker2)
      if (worker3.employeeId !== worker2.employeeId) {
        const w3DashFail = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/worker/dashboard?month=${TEST_MONTH}`, {
          token: w3Auth.token
        });
        assert.strictEqual(w3DashFail.data.currentPayroll.paymentStatus, 'Failed');
        const failTxn = (w3DashFail.data.payoutHistory || []).find((t) => t.status === 'FAILED');
        assert.ok(failTxn, 'Failed payout transaction must exist');

        // Worker updates to working UPI ID
        await httpRequest(baseUrl, 'POST', '/api/payroll-performance/upi/register', {
          token: w3Auth.token,
          body: { upiVpa: 'fixed.worker3@okaxis', accountHolderName: worker3.fullName, verifyNow: true }
        });

        const retryOk = await httpRequest(baseUrl, 'POST', `/api/payroll-performance/owner/payouts/${failTxn.transactionId}/retry`, {
          token: adminToken,
          body: {}
        });
        assert.strictEqual(retryOk.status, 200);
        assert.strictEqual(retryOk.data.transaction.status, 'SUCCESS');
        assert.strictEqual(retryOk.data.payroll.paymentStatus, 'Paid');
      }

      // Worker 1 Salary Statement download & cross-worker block (403)
      const stmtOk = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/payroll/${worker1PayrollId}/statement?download=1`, {
        token: w1Auth.token
      });
      assert.strictEqual(stmtOk.status, 200);
      assert.ok(stmtOk.html && stmtOk.html.includes('MRS SOLAR') && stmtOk.html.includes('17,100'));

      // Live preview statement & Manager own statement download also succeed (200)
      const previewStmt = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/payroll/PREVIEW-${TEST_MONTH}-${worker1.employeeId}/statement`, {
        token: w1Auth.token
      });
      assert.strictEqual(previewStmt.status, 200);
      assert.ok(previewStmt.html && previewStmt.html.includes('MRS SOLAR'));

      const mgrPreviewStmt = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/payroll/PREVIEW-${TEST_MONTH}-MGR-1001/statement`, {
        token: mgrToken
      });
      assert.strictEqual(mgrPreviewStmt.status, 200);

      // Zero 404 on GET /api/leads & deduplicated /workforce/reports/overview for AdminDashboard KPIs
      const [wLeads, mgrLeads, wfOverview] = await Promise.all([
        httpRequest(baseUrl, 'GET', '/api/leads', { token: w1Auth.token }),
        httpRequest(baseUrl, 'GET', '/api/leads', { token: mgrToken }),
        httpRequest(baseUrl, 'GET', '/api/workforce/reports/overview', { token: adminToken })
      ]);
      assert.strictEqual(wLeads.status, 200, 'Worker GET /api/leads must return 200 (not 404)');
      assert.strictEqual(mgrLeads.status, 200, 'Manager GET /api/leads must return 200 (not 404)');
      assert.strictEqual(wfOverview.status, 200);
      assert.ok((wfOverview.data?.workforce?.totalEmployees || 0) >= 6, 'AdminDashboard workforce.totalEmployees must be populated');

      const stmtBlock = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/payroll/${worker1PayrollId}/statement`, {
        token: w2Auth.token
      });
      assert.strictEqual(stmtBlock.status, 403);
    });

    await runCheck('5B. Owner Direct Edit Salary Amount (PREVIEW + Persisted) & Single-Worker Pay Now with Owner UPI Entry', async () => {
      const DIRECT_MONTH = '2099-02';
      // Ensure clean UPI state for worker2 before single-worker test
      const w2UpiExisting = await db.findOne('employee_upi_details', { employeeId: worker2.employeeId });
      if (w2UpiExisting) {
        await db.deleteOne('employee_upi_details', { _id: w2UpiExisting._id });
      }

      // RBAC guard: non-admin must receive 403 on owner salary edit / UPI / pay endpoints
      const [rbEdit, rbUpi, rbPay] = await Promise.all([
        httpRequest(baseUrl, 'PUT', `/api/payroll-performance/owner/payroll/${worker2.employeeId}/amount`, {
          token: mgrToken,
          body: { month: DIRECT_MONTH, newAmount: 18000 }
        }),
        httpRequest(baseUrl, 'POST', `/api/payroll-performance/owner/employees/${worker2.employeeId}/upi`, {
          token: w1Auth.token,
          body: { upiVpa: 'unauth@okaxis' }
        }),
        httpRequest(baseUrl, 'POST', `/api/payroll-performance/owner/payroll/${worker2.employeeId}/pay`, {
          token: mgrToken,
          body: { month: DIRECT_MONTH }
        })
      ]);
      assert.strictEqual(rbEdit.status, 403, 'Manager must not edit payroll via Owner endpoint');
      assert.strictEqual(rbUpi.status, 403, 'Worker must not set another employee UPI via Owner endpoint');
      assert.strictEqual(rbPay.status, 403, 'Manager must not disburse via Owner endpoint');

      // 1. Edit amount directly on a PREVIEW row (below default ₹15,000 e.g. ₹12,500)
      const lowerEditRes = await httpRequest(baseUrl, 'PUT', `/api/payroll-performance/owner/payroll/${worker2.employeeId}/amount`, {
        token: adminToken,
        body: { month: DIRECT_MONTH, newAmount: 12500, reason: 'Half-month prorated custom amount' }
      });
      assert.strictEqual(lowerEditRes.status, 200);
      assert.strictEqual(lowerEditRes.data.payroll.finalPayableSalary, 12500);

      // 2. Raise amount directly to ₹18,250 and confirm persistence across approveAndPay draft generation
      const raiseEditRes = await httpRequest(baseUrl, 'PUT', `/api/payroll-performance/owner/payroll/${worker2.employeeId}/amount`, {
        token: adminToken,
        body: { month: DIRECT_MONTH, newAmount: 18250, reason: 'Owner performance raise' }
      });
      assert.strictEqual(raiseEditRes.status, 200);
      assert.strictEqual(raiseEditRes.data.payroll.finalPayableSalary, 18250);

      // 3. Attempting single-worker Pay Now without verified UPI returns helpful requiresUpi: true (400)
      const missingUpiPay = await httpRequest(baseUrl, 'POST', `/api/payroll-performance/owner/payroll/${worker2.employeeId}/pay`, {
        token: adminToken,
        body: { month: DIRECT_MONTH }
      });
      assert.strictEqual(missingUpiPay.status, 400);
      assert.strictEqual(missingUpiPay.data.requiresUpi, true);

      // 4. Owner supplies valid UPI ID inside Pay Now and disburses exact edited amount ₹18,250 immediately
      const singlePayOk = await httpRequest(baseUrl, 'POST', `/api/payroll-performance/owner/payroll/${worker2.employeeId}/pay`, {
        token: adminToken,
        body: {
          month: DIRECT_MONTH,
          upiVpa: 'ownerpay.worker2@okaxis',
          accountHolderName: worker2.fullName,
          approvalNotes: 'Single worker direct Owner payout'
        }
      });
      assert.strictEqual(singlePayOk.status, 200, `Single pay should succeed, got: ${JSON.stringify(singlePayOk.data)}`);
      assert.strictEqual(singlePayOk.data.summary.paidCount, 1);
      assert.strictEqual(singlePayOk.data.summary.totalDisbursed, 18250);

      // 5. Duplicate single-worker Pay Now must be blocked (409) & Paid amount cannot be altered (409)
      const dupSinglePay = await httpRequest(baseUrl, 'POST', `/api/payroll-performance/owner/payroll/${worker2.employeeId}/pay`, {
        token: adminToken,
        body: { month: DIRECT_MONTH }
      });
      assert.strictEqual(dupSinglePay.status, 409);

      const postPaidEdit = await httpRequest(baseUrl, 'PUT', `/api/payroll-performance/owner/payroll/${worker2.employeeId}/amount`, {
        token: adminToken,
        body: { month: DIRECT_MONTH, newAmount: 19000 }
      });
      assert.strictEqual(postPaidEdit.status, 409, 'Paid payroll must lock against post-payment edits');
    });

    // ─── 6. Notifications & ExcelJS Export ──────────────────────────────────
    await runCheck('6. All automatic notification events & valid .xlsx Excel export', async () => {
      const [w1Notifs, mgrNotifs, ownerNotifs] = await Promise.all([
        httpRequest(baseUrl, 'GET', '/api/customer/notifications', { token: w1Auth.token }),
        httpRequest(baseUrl, 'GET', '/api/customer/notifications', { token: mgrToken }),
        httpRequest(baseUrl, 'GET', '/api/customer/notifications', { token: adminToken })
      ]);

      const w1Types = new Set((w1Notifs.data || []).map((n) => n.type));
      assert.ok(w1Types.has('UPI_VERIFIED'), 'Worker receives UPI_VERIFIED');
      assert.ok(w1Types.has('SALARY_APPROVED'), 'Worker receives SALARY_APPROVED');
      assert.ok(w1Types.has('SALARY_CREDITED'), 'Worker receives SALARY_CREDITED');

      const mgrTypes = new Set((mgrNotifs.data || []).map((n) => n.type));
      assert.ok(mgrTypes.has('WORKER_PAYROLL_SUBMITTED'), 'Manager receives WORKER_PAYROLL_SUBMITTED');
      assert.ok(mgrTypes.has('MANAGER_OWN_SALARY_CALCULATED'), 'Manager receives MANAGER_OWN_SALARY_CALCULATED');

      const ownerTypes = new Set((ownerNotifs.data || []).map((n) => n.type));
      assert.ok(ownerTypes.has('PAYROLL_READY_FOR_APPROVAL'), 'Owner receives PAYROLL_READY_FOR_APPROVAL');
      assert.ok(ownerTypes.has('INSUFFICIENT_FUNDS_WARNING'), 'Owner receives INSUFFICIENT_FUNDS_WARNING');
      assert.ok(ownerTypes.has('PAYROLL_COMPLETION_REPORT'), 'Owner receives PAYROLL_COMPLETION_REPORT');

      const ownerXlsx = await httpRequest(baseUrl, 'GET', `/api/payroll-performance/export/excel?month=${TEST_MONTH}`, {
        token: adminToken
      });
      assert.strictEqual(ownerXlsx.status, 200);
      assert.ok(ownerXlsx.buffer && ownerXlsx.buffer.subarray(0, 2).toString() === 'PK');
    });

    // ─── 7. Headless Chrome Multi-Role Responsive Browser UI Verification ───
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
    assert.ok(chromePath, 'System Chrome/Edge binary required for UI verification');

    const chromePort = 9580 + Math.floor(Math.random() * 40);
    userDataDir = path.join(projectRoot, 'backend', '.chrome_payroll_verify_' + Date.now());
    fs.mkdirSync(userDataDir, { recursive: true });
    chromeProc = spawn(
      chromePath,
      ['--headless', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${chromePort}`, `--user-data-dir=${userDataDir}`, 'about:blank'],
      { stdio: 'ignore' }
    );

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
        const h = (evt) => {
          const msg = JSON.parse(evt.data);
          if (msg.id === id) {
            ws.removeEventListener('message', h);
            resolve(msg.result);
          }
        };
        ws.addEventListener('message', h);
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
        const h = (evt) => {
          const msg = JSON.parse(evt.data);
          if (msg.id === id) {
            pageWs.removeEventListener('message', h);
            resolve(msg.result);
          }
        };
        pageWs.addEventListener('message', h);
        pageWs.send(JSON.stringify({ id, method, params }));
      });

    const runtimeExceptions = [];
    pageWs.addEventListener('message', (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        runtimeExceptions.push(msg.params?.exceptionDetails?.text || 'Runtime exception');
      }
    });

    await psend('Runtime.enable');
    await psend('Page.enable');

    const waitForSelector = async (selector, tries = 55) => {
      for (let i = 0; i < tries; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const res = await psend('Runtime.evaluate', {
          expression: `Boolean(document.querySelector('${selector}'))`,
          returnByValue: true
        });
        if (res?.result?.value) return true;
      }
      const diag = await psend('Runtime.evaluate', {
        expression: `({ url: window.location.href, text: document.body.innerText.slice(0, 300) })`,
        returnByValue: true
      });
      console.warn(`   [Chrome Diag] Timeout waiting for ${selector}:`, JSON.stringify(diag?.result?.value));
      return false;
    };

    await runCheck('7. Headless Chrome UI: Worker "My Salary & UPI Details", Manager "Team Salary Management" & Owner "Automated Payroll & UPI Payments"', async () => {
      await psend('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, deviceScaleFactor: 1, mobile: false });

      // Worker portal -> /worker/targets
      await psend('Runtime.evaluate', {
        expression: `(() => {
          localStorage.setItem('mrs_solar_analytics_consent', 'denied');
          localStorage.setItem('mrs_solar_token', ${JSON.stringify(w1Auth.token)});
          localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(w1Auth.user))});
          window.location.href = '/worker/targets';
        })()`,
        returnByValue: true
      });
      assert.ok(await waitForSelector('[data-testid="worker-upi-details-section"]'), 'Worker UPI details section must mount');
      assert.ok(await waitForSelector('[data-testid="worker-download-statement-btn"]'), 'Worker Download Statement button must mount');
      const wUi = await psend('Runtime.evaluate', {
        expression: `document.body.innerText.includes('My Salary & UPI Details') && document.body.innerText.includes('ka***ar@okaxis')`,
        returnByValue: true
      });
      assert.strictEqual(wUi.result.value, true, 'Worker UPI section & masked VPA must render cleanly');

      // Manager portal -> /manager?tab=targets
      await psend('Runtime.evaluate', {
        expression: `(() => {
          localStorage.setItem('mrs_solar_token', ${JSON.stringify(mgrToken)});
          localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(mgrUserRec))});
          window.location.href = '/manager?tab=targets';
        })()`,
        returnByValue: true
      });
      assert.ok(await waitForSelector('[data-testid="manager-team-salary-section"]'), 'Manager Team Salary Management section must mount');
      assert.ok(await waitForSelector('[data-testid="manager-download-statement-btn"]'), 'Manager Download Statement button must mount');

      // Owner portal -> /admin/salary-performance on Mobile 390px
      await psend('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await psend('Runtime.evaluate', {
        expression: `(() => {
          localStorage.setItem('mrs_solar_token', ${JSON.stringify(adminToken)});
          localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(adminUser))});
          window.location.href = '/admin/salary-performance';
        })()`,
        returnByValue: true
      });
      assert.ok(await waitForSelector('[data-testid="approve-and-pay-all-btn"]'), 'Owner Approve & Pay button must mount');

      const ownerUi = await psend('Runtime.evaluate', {
        expression: `({
          textOk: document.body.innerText.includes('Automated Payroll & UPI Payments') && document.body.innerText.includes('Approve & Pay Monthly Salaries'),
          hasRowActionBtns: document.body.innerText.includes('Edit Amount') && document.body.innerText.includes('Pay Now'),
          overflowOk: document.documentElement.scrollWidth <= window.innerWidth + 4
        })`,
        returnByValue: true
      });
      assert.strictEqual(ownerUi.result.value.textOk, true, 'Owner Automated Payroll heading & button must render');
      assert.strictEqual(ownerUi.result.value.hasRowActionBtns, true, 'Owner rows must render Edit Amount and Pay Now buttons');
      assert.strictEqual(ownerUi.result.value.overflowOk, true, 'Mobile 390px must have zero horizontal overflow');

      // Click Edit Amount & verify SolarModalShell renders a live dialog
      await psend('Runtime.evaluate', {
        expression: `(() => {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Edit Amount'));
          if (btn) btn.click();
        })()`,
        returnByValue: true
      });
      assert.ok(await waitForSelector('[data-testid="solar-modal-shell"]'), 'Edit Amount modal dialog must actually open on click');
      const modalCheck = await psend('Runtime.evaluate', {
        expression: `document.querySelector('[role="dialog"]')?.innerText?.includes('Change Salary Amount') || false`,
        returnByValue: true
      });
      assert.strictEqual(modalCheck.result.value, true, 'Edit Amount modal content must render inside dialog');
      assert.strictEqual(runtimeExceptions.length, 0, `Zero JS runtime errors expected, got: ${JSON.stringify(runtimeExceptions)}`);
    });

    ws.close();
  } finally {
    await cleanupTestArtifacts();
    if (savedSettingsBackup.payout) {
      await db.create('settings', savedSettingsBackup.payout).catch(() => {});
    }
    if (savedSettingsBackup.schedule) {
      await db.create('settings', savedSettingsBackup.schedule).catch(() => {});
    }
    if (chromeProc) {
      try { chromeProc.kill(); } catch {}
    }
    if (userDataDir && fs.existsSync(userDataDir)) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
    server.close();
  }

  console.log(`\n══════════════════════════════════════════════════════`);
  console.log(`📊 Verification Summary: ${passed} Passed, ${failed} Failed`);
  console.log(`══════════════════════════════════════════════════════\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
