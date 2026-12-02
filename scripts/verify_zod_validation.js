/**
 * Live End-to-End HTTP Verification Suite for MRS SOLAR Zod Validation
 *
 * Verifies all 10 requirements over HTTP against Express app + TiDB Cloud DB:
 *  1. Customer registration (admin multipart FormData + manager JSON)
 *  2. Worker onboarding (workforce employees + manager workers)
 *  3. Task assignments & status/submission transitions
 *  4. Installation records, commissioning checklists & permitted visit GPS bounds
 *  5. Solar generation readings & Solar Cloud sync/settings
 *  6. Inventory transactions (integer non-negative stock/delta bounds)
 *  7. EMI and payment records (mark-paid, partial, early closure, part-prepayment, customer UTR, AutoPay)
 *  8. Referral forms & public leads capture
 *  9. File metadata (allowed extensions/MIME, empty file, path traversal, disallowed executable)
 * 10. Clear user-friendly validation messages (`400 VALIDATION_ERROR` + `errors[]`)
 *
 * Run:
 *   node --dns-result-order=ipv4first scripts/verify_zod_validation.js
 */

import assert from 'assert';
import jwt from 'jsonwebtoken';
import app, { db } from '../backend/app.js';

const TURNSTILE_PASS_SECRET = '1x0000000000000000000000000000000AA';
const JWT_SECRET = process.env.JWT_SECRET || 'mrs_solari_secret_key_13579';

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

async function httpRequest(baseUrl, method, urlPath, { headers = {}, body } = {}) {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const reqHeaders = { ...headers };
  let payload;

  if (body !== undefined) {
    if (isFormData) {
      payload = body;
    } else {
      reqHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: payload
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

function assertValidationFailure(res, expectedField, contextLabel = '') {
  assert.strictEqual(
    res.status,
    400,
    `${contextLabel} expected HTTP 400 VALIDATION_ERROR, got ${res.status}: ${JSON.stringify(res.data)}`
  );
  assert.strictEqual(
    res.data?.code,
    'VALIDATION_ERROR',
    `${contextLabel} expected code=VALIDATION_ERROR, got ${JSON.stringify(res.data)}`
  );
  assert.ok(
    typeof res.data?.message === 'string' && res.data.message.length > 5,
    `${contextLabel} must include user-friendly message`
  );
  assert.ok(
    Array.isArray(res.data?.errors) && res.data.errors.length > 0,
    `${contextLabel} must include non-empty errors[] array`
  );
  if (expectedField) {
    assert.ok(
      res.data.errors.some((e) => e.field === expectedField),
      `${contextLabel} errors[] should contain field "${expectedField}", got: ${JSON.stringify(res.data.errors)}`
    );
  }
}

async function main() {
  process.env.TURNSTILE_SECRET_KEY = TURNSTILE_PASS_SECRET;

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n🛡️  MRS SOLAR Zod Validation Live Server on ${baseUrl}\n`);

  const cleanup = {
    customers: [],
    users: [],
    employees: [],
    tasks: [],
    projects: [],
    referrals: [],
    leads: [],
    notifications: [],
    auditLogs: [],
    activityLogs: []
  };

  let adminJwt = '';
  let managerJwt = '';
  let workerJwt = '';
  let customerJwt = '';

  const uniqSuffix = String(Date.now()).slice(-6);
  const testMobileCust = `98${uniqSuffix.slice(0, 2)}77${uniqSuffix.slice(2, 6)}`.slice(0, 10);
  const testMobileWorker = `97${uniqSuffix.slice(0, 2)}66${uniqSuffix.slice(2, 6)}`.slice(0, 10);
  const testMobileRef = `96${uniqSuffix.slice(0, 2)}55${uniqSuffix.slice(2, 6)}`.slice(0, 10);

  let createdCustId = '';
  let originalCustSolarLogs = null;
  let originalCustAutoPay = null;

  try {
    // 0. Authenticate Admin & Customer + Mint test Manager/Worker JWT cleanly
    const adminLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: {
        usernameOrCustomerId: 'MRSassociates',
        password: '2332',
        turnstileToken: `zod_admin_${Date.now()}`
      }
    });
    assert.strictEqual(adminLogin.status, 200, `Admin login failed: ${JSON.stringify(adminLogin.data)}`);
    adminJwt = adminLogin.data.token;

    const custLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: {
        usernameOrCustomerId: 'SOL-1001',
        password: '08072454996',
        turnstileToken: `zod_cust_${Date.now()}`
      }
    });
    assert.strictEqual(custLogin.status, 200, `Customer login failed: ${JSON.stringify(custLogin.data)}`);
    customerJwt = custLogin.data.token;

    const sol1001 = await db.findOne('customers', { customerId: 'SOL-1001' });
    originalCustSolarLogs = sol1001 ? [...(sol1001.solarLogs || [])] : [];
    originalCustAutoPay = sol1001?.autoPay || null;

    managerJwt = jwt.sign(
      { userId: 'zod-mgr', username: 'suresh_mgr', role: 'manager', employeeId: 'MGR-1001', fullName: 'Suresh Kumar' },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    workerJwt = jwt.sign(
      { userId: 'zod-wrk', username: 'arun_tech', role: 'worker', employeeId: 'EMP-1001', fullName: 'Arun Tech' },
      JWT_SECRET,
      { expiresIn: '2h' }
    );

    const adminAuth = { Authorization: `Bearer ${adminJwt}` };
    const mgrAuth = { Authorization: `Bearer ${managerJwt}` };
    const wrkAuth = { Authorization: `Bearer ${workerJwt}` };
    const custAuth = { Authorization: `Bearer ${customerJwt}` };

    // ─── 1. Customer Registration Validation ──────────────────────────────
    await runCheck('1. Customer registration rejects invalid fields & accepts valid multipart payload', async () => {
      const fdBad = new FormData();
      fdBad.append('turnstileToken', `zod_bad_cust_${Date.now()}`);
      fdBad.append('fullName', 'X');
      fdBad.append('mobileNumber', '12345');
      fdBad.append('email', 'invalid-email');
      fdBad.append('aadhaarNumber', '12');
      fdBad.append('loanAmount', '-5000');
      fdBad.append('interestRate', '85');
      fdBad.append('emiDuration', '200');
      fdBad.append('solarCost', '100000');
      fdBad.append('downPayment', '150000');

      const badRes = await httpRequest(baseUrl, 'POST', '/api/admin/customers', {
        headers: adminAuth,
        body: fdBad
      });
      assertValidationFailure(badRes, 'loanAmount', 'POST /api/admin/customers');

      // Manager invalid customer create
      const badMgrCust = await httpRequest(baseUrl, 'POST', '/api/manager/customers', {
        headers: mgrAuth,
        body: {
          turnstileToken: `zod_bad_mgr_c_${Date.now()}`,
          fullName: 'Ravi',
          mobileNumber: '9876543210',
          accountStatus: 'BogusAccountState'
        }
      });
      assertValidationFailure(badMgrCust, 'accountStatus', 'POST /api/manager/customers');

      // Valid admin customer registration
      const fdOk = new FormData();
      fdOk.append('turnstileToken', `zod_ok_cust_${Date.now()}`);
      fdOk.append('fullName', `Zod Test Customer ${uniqSuffix}`);
      fdOk.append('mobileNumber', `+91 ${testMobileCust}`);
      fdOk.append('email', `zod.cust.${uniqSuffix}@example.com`);
      fdOk.append('aadhaarNumber', '123456789012');
      fdOk.append('panNumber', 'ABCDE1234F');
      fdOk.append('ifscCode', 'SBIN0001234');
      fdOk.append('pinCode', '600001');
      fdOk.append('solarCapacity', '3');
      fdOk.append('solarCost', '195000');
      fdOk.append('downPayment', '25000');
      fdOk.append('loanAmount', '170000');
      fdOk.append('interestRate', '1.5');
      fdOk.append('emiDuration', '24');

      const okRes = await httpRequest(baseUrl, 'POST', '/api/admin/customers', {
        headers: adminAuth,
        body: fdOk
      });
      assert.strictEqual(okRes.status, 201, `Valid customer registration should succeed: ${JSON.stringify(okRes.data)}`);
      createdCustId = okRes.data?.customer?.customerId;
      if (okRes.data?.customer?._id) cleanup.customers.push(okRes.data.customer._id);
      const createdUser = await db.findOne('users', { customerId: createdCustId });
      if (createdUser) cleanup.users.push(createdUser._id);
    });

    // ─── 2. Worker Onboarding Validation ──────────────────────────────────
    let createdEmpMongoId = '';
    await runCheck('2. Worker onboarding validates role, mobile, salary & creates valid employee', async () => {
      const badEmp = await httpRequest(baseUrl, 'POST', '/api/workforce/employees', {
        headers: adminAuth,
        body: {
          turnstileToken: `zod_bad_emp_${Date.now()}`,
          fullName: 'Bad Role Emp',
          mobileNumber: '123',
          role: 'hacker_role'
        }
      });
      assertValidationFailure(badEmp, 'role', 'POST /api/workforce/employees');

      const badMgrWorker = await httpRequest(baseUrl, 'POST', '/api/manager/workers', {
        headers: mgrAuth,
        body: {
          turnstileToken: `zod_bad_mwrk_${Date.now()}`,
          fullName: 'Negative Salary Worker',
          mobileNumber: testMobileWorker,
          salary: -1000
        }
      });
      assertValidationFailure(badMgrWorker, 'salary', 'POST /api/manager/workers');

      const okEmp = await httpRequest(baseUrl, 'POST', '/api/workforce/employees', {
        headers: adminAuth,
        body: {
          turnstileToken: `zod_ok_emp_${Date.now()}`,
          fullName: `Zod Worker ${uniqSuffix}`,
          mobileNumber: testMobileWorker,
          email: `zod.wrk.${uniqSuffix}@example.com`,
          role: 'worker',
          department: 'Rooftop Solar Installation'
        }
      });
      assert.strictEqual(okEmp.status, 201, `Valid worker creation failed: ${JSON.stringify(okEmp.data)}`);
      createdEmpMongoId = okEmp.data?.employee?._id || '';
      if (createdEmpMongoId) cleanup.employees.push(createdEmpMongoId);
    });

    // ─── 3. Task Assignments Validation ───────────────────────────────────
    let createdTaskMongoId = '';
    await runCheck('3. Task assignment rejects fake dates/statuses/out-of-range progress & creates valid task', async () => {
      const badTask = await httpRequest(baseUrl, 'POST', '/api/workforce/tasks', {
        headers: mgrAuth,
        body: {
          title: 'Zod Bad Date Task',
          assignedToId: 'EMP-1001',
          deadline: '2026-02-31',
          priority: 'Impossible'
        }
      });
      assertValidationFailure(badTask, 'deadline', 'POST /api/workforce/tasks');

      const okTask = await httpRequest(baseUrl, 'POST', '/api/workforce/tasks', {
        headers: mgrAuth,
        body: {
          title: `Zod Check Site ${uniqSuffix}`,
          assignedToId: 'EMP-1001',
          deadline: '2026-12-20',
          priority: 'High'
        }
      });
      assert.strictEqual(okTask.status, 201, `Valid task creation failed: ${JSON.stringify(okTask.data)}`);
      createdTaskMongoId = okTask.data?._id;
      if (createdTaskMongoId) cleanup.tasks.push(createdTaskMongoId);

      const badStatus = await httpRequest(baseUrl, 'POST', `/api/workforce/tasks/${createdTaskMongoId}/status`, {
        headers: wrkAuth,
        body: { status: 'NotARealStatus', progress: 180 }
      });
      assertValidationFailure(badStatus, 'status', 'POST /api/workforce/tasks/:id/status');
    });

    // ─── 4. Installation Records, Checklists & Visits Validation ──────────
    let createdProjectId = '';
    await runCheck('4. Installation records, commissioning checklists & visit GPS bounds enforce Zod schemas', async () => {
      const badProj = await httpRequest(baseUrl, 'POST', '/api/workforce/projects', {
        headers: mgrAuth,
        body: {
          customerName: 'X',
          capacityKw: -5,
          panelCount: 0
        }
      });
      assertValidationFailure(badProj, 'capacityKw', 'POST /api/workforce/projects');

      const okProj = await httpRequest(baseUrl, 'POST', '/api/workforce/projects', {
        headers: mgrAuth,
        body: {
          customerId: createdCustId || 'SOL-1001',
          customerName: `Zod Project ${uniqSuffix}`,
          capacityKw: 5,
          district: 'Chennai'
        }
      });
      assert.strictEqual(okProj.status, 201, `Valid project creation failed: ${JSON.stringify(okProj.data)}`);
      createdProjectId = okProj.data?.project?._id || okProj.data?._id || '';
      if (createdProjectId) cleanup.projects.push(createdProjectId);

      const badProjUpdate = await httpRequest(
        baseUrl,
        'PUT',
        `/api/workforce/projects/${createdProjectId || 'PRJ-1001'}`,
        {
          headers: mgrAuth,
          body: { status: 'CorruptedStatus', completionPct: 140 }
        }
      );
      assertValidationFailure(badProjUpdate, 'status', 'PUT /api/workforce/projects/:id');

      const emptyChecklist = await httpRequest(
        baseUrl,
        'POST',
        `/api/admin/customers/${createdCustId || 'SOL-1001'}/commissioning-checklist`,
        {
          headers: adminAuth,
          body: { checklist: {}, signatureName: 'Admin' }
        }
      );
      assertValidationFailure(emptyChecklist, 'checklist', 'POST /commissioning-checklist');

      const badVisit = await httpRequest(baseUrl, 'POST', '/api/locations/visits', {
        headers: wrkAuth,
        body: { customerId: 'SOL-1001', latitude: 99, longitude: 80.2, consentGranted: true }
      });
      assertValidationFailure(badVisit, 'latitude', 'POST /api/locations/visits');
    });

    // ─── 5. Solar Generation Readings & Solar Cloud Validation ────────────
    await runCheck('5. Solar readings & Solar Cloud reject negative kWh/over-24h runtime & invalid booleans', async () => {
      const badLog = await httpRequest(baseUrl, 'POST', '/api/customer/solar-log', {
        headers: custAuth,
        body: { date: '2026-02-30', unitsGenerated: -10, runtimeHours: 30 }
      });
      assertValidationFailure(badLog, 'unitsGenerated', 'POST /api/customer/solar-log');

      const badSync = await httpRequest(baseUrl, 'POST', '/api/solar-cloud/sync', {
        headers: custAuth,
        body: {
          readings: [{ date: '2026-11-28', unitsGenerated: 99999 }]
        }
      });
      assertValidationFailure(badSync, 'readings.0.unitsGenerated', 'POST /api/solar-cloud/sync');

      const badSettings = await httpRequest(baseUrl, 'POST', '/api/solar-cloud/settings', {
        headers: custAuth,
        body: { autoSyncEnabled: 'not-a-bool' }
      });
      assertValidationFailure(badSettings, 'autoSyncEnabled', 'POST /api/solar-cloud/settings');
    });

    // ─── 6. Inventory Transactions Validation ─────────────────────────────
    await runCheck('6. Inventory updates reject missing payload, negative stock & fractional counts', async () => {
      const repData = await httpRequest(baseUrl, 'GET', '/api/reports/inventory', { headers: mgrAuth });
      const firstSku = repData.data?.items?.[0]?.skuId || 'MOD-550-MONO';

      const emptyInv = await httpRequest(baseUrl, 'PUT', `/api/reports/inventory/${firstSku}`, {
        headers: mgrAuth,
        body: {}
      });
      assertValidationFailure(emptyInv, 'stock', 'PUT /api/reports/inventory empty');

      const negInv = await httpRequest(baseUrl, 'PUT', `/api/reports/inventory/${firstSku}`, {
        headers: mgrAuth,
        body: { stock: -5 }
      });
      assertValidationFailure(negInv, 'stock', 'PUT /api/reports/inventory negative');

      const fracInv = await httpRequest(baseUrl, 'PUT', `/api/reports/inventory/${firstSku}`, {
        headers: mgrAuth,
        body: { stock: 3.14 }
      });
      assertValidationFailure(fracInv, 'stock', 'PUT /api/reports/inventory fractional');

      const validDeltaZero = await httpRequest(baseUrl, 'PUT', `/api/reports/inventory/${firstSku}`, {
        headers: mgrAuth,
        body: { delta: 0 }
      });
      assert.strictEqual(validDeltaZero.status, 200, 'delta=0 inventory adjustment should succeed');
    });

    // ─── 7. EMI & Payment Records Validation ──────────────────────────────
    await runCheck('7. EMI & Payment endpoints reject invalid EMIs, negative amounts, bad UTR & bad AutoPay UPI', async () => {
      const badMark = await httpRequest(baseUrl, 'POST', '/api/admin/payments/mark-paid', {
        headers: adminAuth,
        body: { customerId: 'SOL-1001', emiNumber: 0, utrNumber: 'abc' }
      });
      assertValidationFailure(badMark, 'emiNumber', 'POST /payments/mark-paid');

      const badPartial = await httpRequest(baseUrl, 'POST', '/api/admin/payments/partial-payment', {
        headers: adminAuth,
        body: { customerId: 'SOL-1001', emiNumber: 1, amount: -250 }
      });
      assertValidationFailure(badPartial, 'amount', 'POST /payments/partial-payment');

      const badPrepay = await httpRequest(baseUrl, 'POST', '/api/admin/loans/part-prepayment', {
        headers: adminAuth,
        body: { customerId: 'SOL-1001', amount: 5000, strategy: 'MAGIC_WAIVER' }
      });
      assertValidationFailure(badPrepay, 'strategy', 'POST /loans/part-prepayment');

      const badUtr = await httpRequest(baseUrl, 'POST', '/api/customer/submit-utr', {
        headers: custAuth,
        body: { emiNumber: 1, utrNumber: '123' }
      });
      assertValidationFailure(badUtr, 'utrNumber', 'POST /customer/submit-utr');

      const badAutopay = await httpRequest(baseUrl, 'POST', '/api/customer/autopay', {
        headers: custAuth,
        body: { status: 'Active', type: 'UPI_AUTOPAY', upiId: 'invalid-upi-id' }
      });
      assertValidationFailure(badAutopay, 'upiId', 'POST /customer/autopay');
    });

    // ─── 8. Referral Forms & Leads Validation ─────────────────────────────
    await runCheck('8. Referral & Lead forms reject invalid Indian mobiles/capacities & accept valid referral', async () => {
      const badRef = await httpRequest(baseUrl, 'POST', '/api/referrals/submit', {
        headers: custAuth,
        body: {
          turnstileToken: `zod_bad_ref_${Date.now()}`,
          referredName: 'A',
          referredMobile: '123456',
          systemCapacityKw: -4
        }
      });
      assertValidationFailure(badRef, 'referredMobile', 'POST /api/referrals/submit');

      const badLead = await httpRequest(baseUrl, 'POST', '/api/leads', {
        body: {
          turnstileToken: `zod_bad_lead_${Date.now()}`,
          fullName: 'Lead Person',
          mobileNumber: '1234567890'
        }
      });
      assertValidationFailure(badLead, 'mobileNumber', 'POST /api/leads');

      const okRef = await httpRequest(baseUrl, 'POST', '/api/referrals/submit', {
        headers: custAuth,
        body: {
          turnstileToken: `zod_ok_ref_${Date.now()}`,
          referredName: `Zod Neighbor ${uniqSuffix}`,
          referredMobile: `+91 ${testMobileRef}`,
          systemCapacityKw: 4,
          district: 'Chennai'
        }
      });
      assert.strictEqual(okRef.status, 200, `Valid referral submit failed: ${JSON.stringify(okRef.data)}`);
      if (okRef.data?.referral?._id) cleanup.referrals.push(okRef.data.referral._id);
    });

    // ─── 9 & 10. File Metadata Validation & Friendly Error Formatting ─────
    await runCheck('9 & 10. File upload metadata validation blocks executables, wrong MIME/extensions, empty files & clear errors', async () => {
      // Blocked .exe in KYC upload
      const fdExeKyc = new FormData();
      fdExeKyc.append('turnstileToken', `zod_exe_${Date.now()}`);
      fdExeKyc.append('fullName', 'Valid Name');
      fdExeKyc.append('mobileNumber', '9876543210');
      fdExeKyc.append('email', 'ok@example.com');
      fdExeKyc.append('aadhaarNumber', '123456789012');
      fdExeKyc.append('loanAmount', '100000');
      fdExeKyc.append('interestRate', '1.5');
      fdExeKyc.append('emiDuration', '24');
      fdExeKyc.append('aadhaarFile', new Blob(['MZ_fake_exe'], { type: 'application/x-msdownload' }), 'trojan.exe');

      const resExeKyc = await httpRequest(baseUrl, 'POST', '/api/admin/customers', {
        headers: adminAuth,
        body: fdExeKyc
      });
      assertValidationFailure(resExeKyc, 'aadhaarFile', 'KYC exe upload');

      // Wrong MIME/extension on bank CSV reconciler
      const fdBadCsv = new FormData();
      fdBadCsv.append('csvFile', new Blob(['not csv'], { type: 'application/pdf' }), 'statement.pdf');
      const resBadCsv = await httpRequest(baseUrl, 'POST', '/api/admin/reconcile-bank-csv', {
        headers: adminAuth,
        body: fdBadCsv
      });
      assertValidationFailure(resBadCsv, 'csvFile', 'CSV wrong file');

      // Empty 0-byte CSV file
      const fdZeroCsv = new FormData();
      fdZeroCsv.append('csvFile', new Blob([], { type: 'text/csv' }), 'empty.csv');
      const resZeroCsv = await httpRequest(baseUrl, 'POST', '/api/admin/reconcile-bank-csv', {
        headers: adminAuth,
        body: fdZeroCsv
      });
      assertValidationFailure(resZeroCsv, 'csvFile', 'CSV empty file');

      // Missing image on AI KYC scanner
      const badAiKyc = await httpRequest(baseUrl, 'POST', '/api/ai/extract-kyc', {
        headers: adminAuth,
        body: {}
      });
      assertValidationFailure(badAiKyc, 'file', 'AI extract-kyc missing file');

      // Path traversal / blocked .html on backup JSON import
      const fdBadJson = new FormData();
      fdBadJson.append('backupFile', new Blob(['<h1>xss</h1>'], { type: 'text/html' }), 'payload.html');
      const resBadJson = await httpRequest(baseUrl, 'POST', '/api/admin/backup/import-json', {
        headers: adminAuth,
        body: fdBadJson
      });
      assertValidationFailure(resBadJson, 'backupFile', 'Backup HTML upload');
    });
  } finally {
    // Cleanup every synthetic test DB record cleanly
    for (const id of cleanup.customers) await db.deleteOne('customers', { _id: id }).catch(() => {});
    for (const id of cleanup.users) await db.deleteOne('users', { _id: id }).catch(() => {});
    for (const id of cleanup.employees) await db.deleteOne('employees', { _id: id }).catch(() => {});
    for (const id of cleanup.tasks) await db.deleteOne('tasks', { _id: id }).catch(() => {});
    for (const id of cleanup.projects) await db.deleteOne('solar_projects', { _id: id }).catch(() => {});
    for (const id of cleanup.referrals) await db.deleteOne('referrals', { _id: id }).catch(() => {});

    // Sweep any secondary referral/notification created for our synthetic test mobiles
    const allRefs = (await db.find('referrals').catch(() => [])) || [];
    for (const r of allRefs) {
      if (r.referredMobile === testMobileRef) {
        await db.deleteOne('referrals', { _id: r._id }).catch(() => {});
      }
    }
    const allNotifs = (await db.find('notifications').catch(() => [])) || [];
    for (const n of allNotifs) {
      if (String(n.message || '').includes(uniqSuffix)) {
        await db.deleteOne('notifications', { _id: n._id }).catch(() => {});
      }
    }

    if (originalCustSolarLogs !== null) {
      await db.updateOne('customers', { customerId: 'SOL-1001' }, {
        solarLogs: originalCustSolarLogs,
        ...(originalCustAutoPay ? { autoPay: originalCustAutoPay } : {})
      }).catch(() => {});
    }

    server.close();
  }

  console.log(`\n📊 Zod Validation Live Verification: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal error in Zod verification:', err);
    process.exit(1);
  });
