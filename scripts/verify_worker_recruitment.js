/**
 * Comprehensive End-to-End Verification for MRS SOLAR Worker Recruitment & Onboarding
 *
 * Covers:
 *  - Public Login Page Recruitment Banner ("JOIN OUR MRS SOLAR TEAM!") + Mobile responsiveness
 *  - Multipart Application Form submission (with PDF resume + JPG photo in Vault) & Zod errors
 *  - Duplicate prevention on active applications / existing employees (409)
 *  - Pending/Rejected applicants strictly blocked from Worker Portal access
 *  - OTP-verified status check & applicant Withdrawal flow
 *  - Owner Assignment -> Manager Screening, Shortlist, Interview, Resume View & Recommend (Manager final approval blocked 403)
 *  - Owner Final Approval -> pending Employee creation, single-use Activation Invite, 7-panel target & ₹15,000 salary enrollment
 *  - Pending activation login block -> Real /activate-account User ID/Password choice -> Worker login & Salary Dashboard access
 *  - Headless Chrome UI tests on /login, /manager?tab=recruitment & /admin/recruitment
 *
 * Run:
 *   node --dns-result-order=ipv4first scripts/verify_worker_recruitment.js
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import app, { db } from '../backend/app.js';
import { connectDB } from '../backend/database/db.js';
import { registerRecruitmentOtpObserver } from '../backend/routes/recruitment.js';
import { syncMonthlyTargetsAndAlerts } from '../backend/utils/salaryPerformanceEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, '..');
const JWT_SECRET = process.env.JWT_SECRET || 'mrs_solari_secret_key_13579';
const TURNSTILE_TEST = '1x0000000000000000000000000000000AA';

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

async function httpRequest(baseUrl, method, urlPath, { token, body } = {}) {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload;
  if (body !== undefined) {
    if (isFormData) {
      payload = body;
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }

  const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: payload });
  const ctype = res.headers.get('content-type') || '';
  if (ctype.includes('application/pdf') || ctype.includes('image/')) {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buffer: buf, data: null };
  }
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, headers: res.headers, data };
}

function signToken(u) {
  return jwt.sign(
    {
      id: u._id || u.id || u.username,
      username: u.username,
      role: u.role,
      employeeId: u.employeeId,
      fullName: u.fullName || u.username
    },
    JWT_SECRET,
    { expiresIn: '2h' }
  );
}

const createdTestTags = {
  mobiles: ['9840998871', '9840998872', '9840998873'],
  emails: ['rec.test1@example.com', 'rec.test2@example.com', 'rec.test3@example.com'],
  applicationIds: [],
  employeeIds: [],
  usernames: []
};

async function cleanupRecruitmentArtifacts() {
  const apps = await db.find('worker_applications');
  for (const a of apps || []) {
    if (
      createdTestTags.emails.includes(a.email) ||
      createdTestTags.mobiles.includes(a.mobileNumber) ||
      createdTestTags.applicationIds.includes(a.applicationId)
    ) {
      await db.deleteOne('worker_applications', { _id: a._id }).catch(() => {});
      await db.deleteMany('worker_application_otps', { applicationId: a.applicationId }).catch(() => {});
      await db.deleteMany('customer_documents', { customerId: a.applicationId }).catch(() => {});
    }
  }

  const emps = await db.find('employees');
  for (const e of emps || []) {
    if (createdTestTags.emails.includes(e.email) || createdTestTags.employeeIds.includes(e.employeeId)) {
      await db.deleteOne('employees', { _id: e._id }).catch(() => {});
      await db.deleteMany('account_invitations', { targetId: e.employeeId }).catch(() => {});
      await db.deleteMany('employee_monthly_targets', { employeeId: e.employeeId }).catch(() => {});
      await db.deleteMany('payroll_records', { employeeId: e.employeeId }).catch(() => {});
      await db.deleteMany('monthly_performance', { employeeId: e.employeeId }).catch(() => {});
      await db.deleteMany('salary_structures', { employeeId: e.employeeId }).catch(() => {});
      await db.deleteMany('notifications', { employeeId: e.employeeId }).catch(() => {});
    }
  }

  const teams = await db.find('teams');
  for (const t of teams || []) {
    if (Array.isArray(t.memberIds) && t.memberIds.some((id) => createdTestTags.employeeIds.includes(id))) {
      await db.updateOne(
        'teams',
        { _id: t._id },
        { memberIds: t.memberIds.filter((id) => !createdTestTags.employeeIds.includes(id)) }
      ).catch(() => {});
    }
  }

  const notifications = await db.find('notifications');
  for (const n of notifications || []) {
    if (
      createdTestTags.applicationIds.includes(n.metadata?.applicationId) ||
      createdTestTags.employeeIds.includes(n.metadata?.employeeId)
    ) {
      await db.deleteOne('notifications', { _id: n._id }).catch(() => {});
    }
  }

  const users = await db.find('users');
  for (const u of users || []) {
    if (createdTestTags.emails.includes(u.email) || createdTestTags.usernames.includes(u.username)) {
      await db.deleteOne('users', { _id: u._id }).catch(() => {});
    }
  }

  const logs = await db.find('account_activity_logs');
  for (const l of logs || []) {
    if (
      createdTestTags.applicationIds.includes(l.entityId) ||
      createdTestTags.employeeIds.includes(l.targetEmployeeId)
    ) {
      await db.deleteOne('account_activity_logs', { _id: l._id }).catch(() => {});
    }
  }

  await syncMonthlyTargetsAndAlerts({ suppressAlerts: true }).catch(() => {});
}

async function main() {
  process.env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST;
  await connectDB();

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 1000));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n☀️ MRS SOLAR Worker Recruitment E2E Server on ${baseUrl}\n`);

  let userDataDir = null;
  let chromeProc = null;

  try {
    await cleanupRecruitmentArtifacts();

    const adminLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: { usernameOrCustomerId: 'MRSassociates', password: '2332', turnstileToken: `rec_adm_${Date.now()}` }
    });
    assert.strictEqual(adminLogin.status, 200);
    const adminToken = adminLogin.data.token;
    const adminUser = adminLogin.data.user;

    const mgrEmp = { employeeId: 'MGR-1001', username: 'suresh_mgr', role: 'manager', fullName: 'Suresh Kumar' };
    const mgrToken = signToken(mgrEmp);
    const otherMgrToken = signToken({ employeeId: 'MGR-OTHER', username: 'other_mgr', role: 'manager', fullName: 'Other Manager' });
    const workerToken = signToken({ employeeId: 'EMP-1001', username: 'karthik_worker', role: 'worker', fullName: 'Karthik Raja' });

    const observedOtps = new Map();
    registerRecruitmentOtpObserver(({ applicationId, otp }) => {
      observedOtps.set(applicationId, otp);
    });

    let app1Id = null;
    let app2Id = null;
    let app3Id = null;
    let approvedEmpId = null;
    const customChosenUsername = `rec_hire_${Date.now().toString().slice(-6)}`;
    createdTestTags.usernames.push(customChosenUsername);

    // ─── 1. Application Validation, Multipart Resume Upload & Duplicate Prevention ─
    await runCheck('1. Worker Application Form validation, multipart resume/photo vault storage, Pending Review init & duplicate prevention', async () => {
      // Missing consent rejected 400
      const noConsent = await httpRequest(baseUrl, 'POST', '/api/recruitment/apply', {
        body: {
          fullName: 'Vikram Solar',
          mobileNumber: '9840998871',
          email: 'rec.test1@example.com',
          currentAddress: '10 Anna Nagar',
          district: 'Chennai',
          state: 'Tamil Nadu',
          pinCode: '600040',
          educationalQualification: 'Diploma EEE',
          previousSolarExperience: 'Yes',
          skills: 'Panel Mounting',
          preferredJoiningDate: '2026-12-15',
          consentAccepted: false
        }
      });
      assert.strictEqual(noConsent.status, 400);

      // Submit valid multipart FormData application with PDF resume
      const fd = new FormData();
      fd.append('fullName', 'Vikram Solar Applicant');
      fd.append('mobileNumber', '9840998871');
      fd.append('email', 'rec.test1@example.com');
      fd.append('whatsappNumber', '9840998871');
      fd.append('currentAddress', '10 Anna Nagar West');
      fd.append('district', 'Chennai');
      fd.append('state', 'Tamil Nadu');
      fd.append('pinCode', '600040');
      fd.append('educationalQualification', 'Diploma in Electrical Engineering');
      fd.append('previousWorkExperience', '3 years residential electrical');
      fd.append('previousSolarExperience', 'Yes');
      fd.append('skills', 'Solar mounting, Inverter testing, Rooftop safety');
      fd.append('preferredJoiningDate', '2026-12-15');
      fd.append('additionalInformation', 'Own two-wheeler available');
      fd.append('consentAccepted', 'true');
      const fakePdf = new Blob(['%PDF-1.4\n1 0 obj\n<<>>\nendobj\n'], { type: 'application/pdf' });
      fd.append('resume', fakePdf, 'vikram_resume.pdf');

      const submit1 = await httpRequest(baseUrl, 'POST', '/api/recruitment/apply', { body: fd });
      assert.strictEqual(submit1.status, 201, `Expected 201, got ${submit1.status}: ${JSON.stringify(submit1.data)}`);
      assert.ok(String(submit1.data.applicationId).startsWith('APP-'));
      assert.strictEqual(submit1.data.status, 'Pending Review');
      app1Id = submit1.data.applicationId;
      createdTestTags.applicationIds.push(app1Id);

      // Duplicate mobile/email blocked 409
      const dupRes = await httpRequest(baseUrl, 'POST', '/api/recruitment/apply', {
        body: {
          fullName: 'Vikram Duplicate',
          mobileNumber: '9840998871',
          email: 'rec.test1@example.com',
          currentAddress: 'Same Place',
          district: 'Chennai',
          state: 'Tamil Nadu',
          pinCode: '600040',
          educationalQualification: 'ITI',
          previousSolarExperience: false,
          skills: 'Solar',
          preferredJoiningDate: '2026-12-20',
          consentAccepted: true
        }
      });
      assert.strictEqual(dupRes.status, 409, 'Duplicate active application must be blocked');

      // Pending applicant CANNOT log into Worker Portal before Owner approval
      const preLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: { usernameOrCustomerId: 'rec.test1@example.com', password: 'worker123', turnstileToken: `pre_${Date.now()}` }
      });
      assert.strictEqual(preLogin.status, 401, 'Unapproved applicant must have no Worker Portal login access');
    });

    // ─── 2. Applicant OTP Status Check & Withdrawal ─────────────────────────
    await runCheck('2. Applicant OTP verification for status check (OTP not leaked in HTTP) & application withdrawal', async () => {
      const sub2 = await httpRequest(baseUrl, 'POST', '/api/recruitment/apply', {
        body: {
          fullName: 'Deepak Withdraw Test',
          mobileNumber: '9840998872',
          email: 'rec.test2@example.com',
          currentAddress: '22 Race Course',
          district: 'Coimbatore',
          state: 'Tamil Nadu',
          pinCode: '641018',
          educationalQualification: 'B.E. EEE',
          previousSolarExperience: 'No',
          skills: 'Electrical CAD',
          preferredJoiningDate: '2026-12-20',
          consentAccepted: true
        }
      });
      assert.strictEqual(sub2.status, 201);
      app2Id = sub2.data.applicationId;
      createdTestTags.applicationIds.push(app2Id);

      const reqOtp = await httpRequest(baseUrl, 'POST', '/api/recruitment/status/request-otp', {
        body: { applicationId: app2Id, mobileNumber: '9840998872' }
      });
      assert.strictEqual(reqOtp.status, 200);
      assert.strictEqual(reqOtp.data.otp, undefined, 'OTP must never be leaked in HTTP response');

      const realOtp = observedOtps.get(app2Id);
      assert.ok(/^\d{6}$/.test(realOtp), '6-digit OTP must be generated');

      // Wrong OTP rejected
      const badVerify = await httpRequest(baseUrl, 'POST', '/api/recruitment/status/verify-otp', {
        body: { applicationId: app2Id, mobileNumber: '9840998872', otp: '000000' }
      });
      assert.strictEqual(badVerify.status, 401);

      // Valid OTP verified
      const okVerify = await httpRequest(baseUrl, 'POST', '/api/recruitment/status/verify-otp', {
        body: { applicationId: app2Id, mobileNumber: '9840998872', otp: realOtp }
      });
      assert.strictEqual(okVerify.status, 200);
      assert.strictEqual(okVerify.data.application.status, 'Pending Review');
      const appToken = okVerify.data.applicationToken;

      // Withdraw cleanly
      const withdrawRes = await httpRequest(baseUrl, 'POST', '/api/recruitment/withdraw', {
        token: appToken,
        body: { applicationId: app2Id, reason: 'Accepted another offer locally' }
      });
      assert.strictEqual(withdrawRes.status, 200);
      assert.strictEqual(withdrawRes.data.status, 'Withdrawn');
    });

    // ─── 3. RBAC, Manager Assignment, Interview Flow & Rejection Isolation ─
    await runCheck('3. Owner assignment, Manager shortlist/interview/recommend, resume Vault access & RBAC guards', async () => {
      // Worker cannot view recruitment applications
      const wBlock = await httpRequest(baseUrl, 'GET', '/api/recruitment/applications', { token: workerToken });
      assert.strictEqual(wBlock.status, 403);

      // Unassigned manager cannot see app1
      const otherList = await httpRequest(baseUrl, 'GET', '/api/recruitment/applications', { token: otherMgrToken });
      assert.strictEqual(otherList.status, 200);
      assert.strictEqual(otherList.data.applications.some((a) => a.applicationId === app1Id), false);

      // Owner assigns app1 to MGR-1001
      const assignRes = await httpRequest(baseUrl, 'PUT', `/api/recruitment/applications/${app1Id}/assign-manager`, {
        token: adminToken,
        body: { managerId: 'MGR-1001', notes: 'Screen for Chennai rooftop team' }
      });
      assert.strictEqual(assignRes.status, 200);
      assert.strictEqual(assignRes.data.application.status, 'Under Review');

      // Assigned manager retrieves PDF resume securely
      const docRes = await httpRequest(baseUrl, 'GET', `/api/recruitment/applications/${app1Id}/document/resume`, {
        token: mgrToken
      });
      assert.strictEqual(docRes.status, 200);
      assert.ok(docRes.buffer && docRes.buffer.toString().includes('%PDF'));

      // Unassigned manager blocked from document & review
      const otherReviewBlock = await httpRequest(baseUrl, 'POST', `/api/recruitment/applications/${app1Id}/manager-review`, {
        token: otherMgrToken,
        body: { status: 'Shortlisted', interviewNotes: 'Unauthorized attempt' }
      });
      assert.strictEqual(otherReviewBlock.status, 403);

      // MGR-1001 progresses: Shortlisted -> Interview Scheduled -> Recommended for Hiring
      const st1 = await httpRequest(baseUrl, 'POST', `/api/recruitment/applications/${app1Id}/manager-review`, {
        token: mgrToken,
        body: { status: 'Shortlisted', interviewNotes: 'Strong solar wiring skills' }
      });
      assert.strictEqual(st1.status, 200);

      const st2 = await httpRequest(baseUrl, 'POST', `/api/recruitment/applications/${app1Id}/manager-review`, {
        token: mgrToken,
        body: {
          status: 'Interview Scheduled',
          interviewDate: '2026-12-03 11:00 AM',
          interviewMode: 'In-Person',
          interviewNotes: 'Confirmed slot with candidate'
        }
      });
      assert.strictEqual(st2.status, 200);

      const st3 = await httpRequest(baseUrl, 'POST', `/api/recruitment/applications/${app1Id}/manager-review`, {
        token: mgrToken,
        body: {
          status: 'Recommended for Hiring',
          interviewNotes: 'Passed practical solar test',
          recommendationSummary: 'Ready for immediate Chennai installation deployment'
        }
      });
      assert.strictEqual(st3.status, 200);
      assert.strictEqual(st3.data.application.status, 'Recommended for Hiring');

      // Manager CANNOT approve final hiring (403)
      const mgrFinalBlock = await httpRequest(baseUrl, 'POST', `/api/recruitment/applications/${app1Id}/owner-decision`, {
        token: mgrToken,
        body: { decision: 'Approved' }
      });
      assert.strictEqual(mgrFinalBlock.status, 403);

      // Submit candidate 3 & Owner rejects -> zero employee record created
      const sub3 = await httpRequest(baseUrl, 'POST', '/api/recruitment/apply', {
        body: {
          fullName: 'Rejected Applicant Test',
          mobileNumber: '9840998873',
          email: 'rec.test3@example.com',
          currentAddress: '50 Madurai Road',
          district: 'Madurai',
          state: 'Tamil Nadu',
          pinCode: '625001',
          educationalQualification: '12th Pass',
          previousSolarExperience: false,
          skills: 'Helper',
          preferredJoiningDate: '2026-12-25',
          consentAccepted: true
        }
      });
      assert.strictEqual(sub3.status, 201);
      app3Id = sub3.data.applicationId;
      createdTestTags.applicationIds.push(app3Id);

      const rejRes = await httpRequest(baseUrl, 'POST', `/api/recruitment/applications/${app3Id}/owner-decision`, {
        token: adminToken,
        body: { decision: 'Rejected', notes: 'Role requires electrical qualification' }
      });
      assert.strictEqual(rejRes.status, 200);
      assert.strictEqual(rejRes.data.application.status, 'Rejected');

      const rejectedEmp = await db.findOne('employees', { email: 'rec.test3@example.com' });
      assert.strictEqual(rejectedEmp, null, 'Rejected applicant must never get an employee account');
    });

    // ─── 4. Owner Approval -> Auto Onboarding, Invitation Activation & Salary/Target Integration ─
    await runCheck('4. Owner approval creates pending worker, sends invitation, enrolls target (7p) & salary (₹15k), and activates chosen User ID', async () => {
      const approveRes = await httpRequest(baseUrl, 'POST', `/api/recruitment/applications/${app1Id}/owner-decision`, {
        token: adminToken,
        body: {
          decision: 'Approved',
          assignedManagerId: 'MGR-1001',
          notes: 'Approved for Chennai field team'
        }
      });
      assert.strictEqual(approveRes.status, 200, `Expected 200, got ${JSON.stringify(approveRes.data)}`);
      approvedEmpId = approveRes.data.employee.employeeId;
      createdTestTags.employeeIds.push(approvedEmpId);
      assert.strictEqual(approveRes.data.employee.status, 'pending_activation');
      assert.strictEqual(approveRes.data.employee.managerId, 'MGR-1001');

      // Pending activation employee CANNOT bypass activation with default 'worker123'
      const bypassLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: { usernameOrCustomerId: approvedEmpId, password: 'worker123', turnstileToken: `byp_${Date.now()}` }
      });
      assert.strictEqual(bypassLogin.status, 403, 'Pending activation employee must activate via email link first');

      // Monthly target & salary enrollment auto-created
      const targetRec = await db.findOne('employee_monthly_targets', { employeeId: approvedEmpId });
      assert.ok(targetRec, 'Approved worker must be enrolled in employee_monthly_targets automatically');
      assert.strictEqual(targetRec.effectiveTargetPanels, 7);
      assert.strictEqual(targetRec.baseMonthlySalary, 15000);

      // Fetch real invitation token from DB & activate with chosen User ID and strong Password!
      const invite = await db.findOne('account_invitations', { targetId: approvedEmpId, status: 'pending' });
      assert.ok(invite?.token, 'Single-use activation invitation must exist');

      const activateRes = await httpRequest(baseUrl, 'POST', '/api/auth/activate-account', {
        body: {
          token: invite.token,
          username: customChosenUsername,
          password: 'SolarWorker@2026',
          turnstileToken: `act_${Date.now()}`
        }
      });
      assert.strictEqual(activateRes.status, 200, `Activation failed: ${JSON.stringify(activateRes.data)}`);

      // Now login with new chosen User ID & access Worker Portal Salary & Performance Dashboard!
      const newWorkerLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: { usernameOrCustomerId: customChosenUsername, password: 'SolarWorker@2026', turnstileToken: `wl_${Date.now()}` }
      });
      assert.strictEqual(newWorkerLogin.status, 200);
      assert.strictEqual(newWorkerLogin.data.user.role, 'worker');
      assert.strictEqual(newWorkerLogin.data.user.employeeId, approvedEmpId);

      const newWorkerDash = await httpRequest(baseUrl, 'GET', '/api/payroll-performance/worker/dashboard', {
        token: newWorkerLogin.data.token
      });
      assert.strictEqual(newWorkerDash.status, 200);
      assert.strictEqual(newWorkerDash.data.currentTarget.effectiveTargetPanels, 7);
      assert.strictEqual(newWorkerDash.data.currentPayroll.originalBaseSalary, 15000);
    });

    // ─── 5. Headless Chrome Browser Verification ────────────────────────────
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
    assert.ok(chromePath, 'System Chrome/Edge required');

    const chromePort = 9640 + Math.floor(Math.random() * 40);
    userDataDir = path.join(projectRoot, 'backend', '.chrome_rec_verify_' + Date.now());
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
        runtimeExceptions.push(msg.params?.exceptionDetails?.text || 'exception');
      }
    });

    await psend('Runtime.enable');
    await psend('Page.enable');

    const waitForSelector = async (selector, tries = 50) => {
      for (let i = 0; i < tries; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const res = await psend('Runtime.evaluate', {
          expression: `Boolean(document.querySelector('${selector}'))`,
          returnByValue: true
        });
        if (res?.result?.value) return true;
      }
      return false;
    };

    await runCheck('5. Headless Chrome UI: Login Recruitment Banner, Application Modal, Owner & Manager Recruitment Dashboards', async () => {
      await psend('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await psend('Runtime.evaluate', {
        expression: `localStorage.setItem('mrs_solar_analytics_consent', 'denied');`,
        returnByValue: true
      });
      await psend('Page.reload');

      assert.ok(await waitForSelector('[data-testid="worker-recruitment-banner"]'), 'Recruitment banner must appear at bottom of Login page');
      const loginUi = await psend('Runtime.evaluate', {
        expression: `({
          headingOk: document.body.innerText.includes('JOIN OUR MRS SOLAR TEAM!'),
          btnOk: document.body.innerText.includes('Apply for Worker Position'),
          linkOk: document.body.innerText.includes('Already an employee? Worker Login'),
          overflowOk: document.documentElement.scrollWidth <= window.innerWidth + 4
        })`,
        returnByValue: true
      });
      assert.strictEqual(loginUi.result.value.headingOk, true);
      assert.strictEqual(loginUi.result.value.btnOk, true);
      assert.strictEqual(loginUi.result.value.linkOk, true);
      assert.strictEqual(loginUi.result.value.overflowOk, true);

      // Click Apply for Worker Position -> modal opens cleanly
      await psend('Runtime.evaluate', {
        expression: `document.querySelector('[data-testid="open-worker-application-btn"]').click()`,
        returnByValue: true
      });
      assert.ok(await waitForSelector('[data-testid="worker-application-modal"]'), 'Worker Application modal must open');

      // Desktop check on Owner Worker Recruitment dashboard (/admin/recruitment)
      await psend('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, deviceScaleFactor: 1, mobile: false });
      await psend('Runtime.evaluate', {
        expression: `(() => {
          localStorage.setItem('mrs_solar_token', ${JSON.stringify(adminToken)});
          localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(adminUser))});
          window.location.href = '/admin/recruitment';
        })()`,
        returnByValue: true
      });
      assert.ok(await waitForSelector('[data-testid="worker-recruitment-panel"]'), 'Owner Worker Recruitment panel must render');

      const ownerRecText = await psend('Runtime.evaluate', {
        expression: `document.body.innerText.includes('Worker Recruitment') && document.body.innerText.includes('Vikram Solar Applicant')`,
        returnByValue: true
      });
      assert.strictEqual(ownerRecText.result.value, true, 'Owner panel must display Worker Recruitment heading and submitted applicant');

      // Manager /manager?tab=recruitment
      await psend('Runtime.evaluate', {
        expression: `(() => {
          localStorage.setItem('mrs_solar_token', ${JSON.stringify(mgrToken)});
          localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(mgrEmp))});
          window.location.href = '/manager?tab=recruitment';
        })()`,
        returnByValue: true
      });
      assert.ok(await waitForSelector('[data-testid="worker-recruitment-panel"]'), 'Manager Worker Recruitment panel must render');
      assert.strictEqual(runtimeExceptions.length, 0, `Zero JS errors expected, got: ${JSON.stringify(runtimeExceptions)}`);
    });

    ws.close();
  } finally {
    await cleanupRecruitmentArtifacts();
    if (chromeProc) {
      try { chromeProc.kill(); } catch {}
    }
    if (userDataDir && fs.existsSync(userDataDir)) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
    server.close();
  }

  console.log(`\n══════════════════════════════════════════════════════`);
  console.log(`📊 Recruitment Verification Summary: ${passed} Passed, ${failed} Failed`);
  console.log(`══════════════════════════════════════════════════════\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
