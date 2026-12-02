/**
 * Comprehensive verification suite for MRS SOLAR ExcelJS Professional Reports.
 *
 * Verifies:
 * 1. Request & Date-Range Validation: Rejects unauthenticated requests (401), invalid reportType (400),
 *    malformed YYYY-MM-DD dates (400), and reversed date ranges fromDate > toDate (400).
 * 2. Strict Role-Based Export Permissions:
 *    - Customer & Worker get 403 on catalog and all export endpoints.
 *    - Manager gets 403 on emi_collections & consolidated financial reports, 403 on unassigned customerId,
 *      403 on another managerId filter, and receives ONLY team-scoped customers, workers, installations,
 *      solar generation & referrals in every Excel sheet (never leaking unassigned customers).
 * 3. All 7 Individual Reports + Consolidated Master Workbook (9 Sheets):
 *    - HTTP 200, XLSX MIME header, Content-Disposition attachment, valid ZIP/XLSX magic bytes.
 *    - Parsed back via ExcelJS to assert MRS SOLAR branding banner, metadata subtitle bar,
 *      KPI strip, frozen header row, INR currency format (₹#,##0.00), percentage format (0.0%),
 *      native Excel Date cells (dd-mmm-yyyy), native SUM/AVERAGE total formulas & formula-injection guard.
 * 4. Date-Range & District Filter Accuracy + Persisted Warehouse Inventory Round-Trip.
 * 5. Headless Chrome UI Verification on Built Frontend (/admin/excel-reports, /admin, /manager?tab=reports).
 *
 * Run with:
 *   node --dns-result-order=ipv4first scripts/verify_exceljs_reports.js
 */

import assert from 'assert';
import bcrypt from 'bcryptjs';
import ExcelJS from 'exceljs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';

process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';

import app from '../backend/app.js';
import { connectDB, db } from '../backend/database/db.js';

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

async function fetchJson(baseUrl, method, urlPath, { headers = {}, body } = {}) {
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
  return { status: res.status, headers: res.headers, data };
}

async function fetchWorkbook(baseUrl, urlPath, token) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` }
  });
  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  let json = null;
  if (res.status !== 200) {
    try {
      json = JSON.parse(buffer.toString('utf8'));
    } catch {}
  }
  return { status: res.status, headers: res.headers, buffer, json };
}

function sheetAllText(ws) {
  const parts = [];
  ws.eachRow((row) => {
    row.eachCell((cell) => {
      if (cell.value !== null && cell.value !== undefined) {
        if (typeof cell.value === 'object' && cell.value.formula) {
          parts.push(`=${cell.value.formula}`);
        } else {
          parts.push(String(cell.value));
        }
      }
    });
  });
  return parts.join(' | ');
}

async function main() {
  console.log('\n=======================================================');
  console.log('📊 MRS SOLAR - ExcelJS Branded Reports Verification');
  console.log('=======================================================\n');

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 900));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`🌐 Ephemeral server running on ${baseUrl}\n`);

  const uniq = Date.now().toString().slice(-6);
  const cleanup = {
    employees: [],
    customers: [],
    tasks: [],
    projects: [],
    referrals: [],
    cloudRecords: [],
    payments: []
  };
  let originalModStock = null;

  try {
    await connectDB();

    const salt = await bcrypt.genSalt(10);
    const passHash = await bcrypt.hash('ExcelPass@123', salt);

    // Seed isolated managers & workers
    const mgrA = await db.create('employees', {
      employeeId: `MGR-XLA-${uniq}`,
      username: `mgr_xla_${uniq}`,
      fullName: `Excel Manager Alpha ${uniq}`,
      role: 'manager',
      status: 'active',
      password: passHash,
      department: 'North Solar',
      designation: 'Regional Manager'
    });
    const mgrB = await db.create('employees', {
      employeeId: `MGR-XLB-${uniq}`,
      username: `mgr_xlb_${uniq}`,
      fullName: `Excel Manager Beta ${uniq}`,
      role: 'manager',
      status: 'active',
      password: passHash,
      department: 'South Solar',
      designation: 'Regional Manager'
    });
    const workerA = await db.create('employees', {
      employeeId: `WRK-XLA-${uniq}`,
      username: `wrk_xla_${uniq}`,
      fullName: `Tech Alpha ${uniq}`,
      role: 'worker',
      status: 'active',
      managerId: mgrA.employeeId,
      password: passHash,
      department: 'Field Ops',
      designation: 'Lead Installer'
    });
    const workerB = await db.create('employees', {
      employeeId: `WRK-XLB-${uniq}`,
      username: `wrk_xlb_${uniq}`,
      fullName: `Tech Beta ${uniq}`,
      role: 'worker',
      status: 'active',
      managerId: mgrB.employeeId,
      password: passHash,
      department: 'Field Ops',
      designation: 'Solar Technician'
    });
    cleanup.employees.push(mgrA._id, mgrB._id, workerA._id, workerB._id);

    // Assigned customer in Oct 2026 (Chennai) + Formula-injection payload test in address
    const custA = await db.create('customers', {
      customerId: `XLS-CA-${uniq}`,
      fullName: `Karthik Solar ${uniq}`,
      mobileNumber: `9840${uniq}`.slice(0, 10),
      email: `karthik.${uniq}@example.com`,
      aadhaarNumber: '456789123456',
      district: 'Chennai',
      installationAddress: '=CMD|calc!A0 No.14 Anna Nagar, Chennai',
      solarCapacity: 5,
      solarCost: 295000,
      loanAmount: 240000,
      monthlyEmi: 4800,
      totalMonths: 60,
      paidMonths: 12,
      loanStartDate: '2026-10-10T00:00:00.000Z',
      installationDate: '2026-10-12T00:00:00.000Z',
      assignedManagerId: mgrA.employeeId,
      assignedManagerName: mgrA.fullName,
      assignedWorkerId: workerA.employeeId,
      assignedWorkerName: workerA.fullName,
      loanStatus: 'Active'
    });

    // Unassigned customer belonging to Manager B in Jan 2026 (Coimbatore)
    const custB = await db.create('customers', {
      customerId: `XLS-CB-${uniq}`,
      fullName: `Secret Beta ${uniq}`,
      mobileNumber: `9841${uniq}`.slice(0, 10),
      email: `beta.${uniq}@example.com`,
      aadhaarNumber: '998877665544',
      district: 'Coimbatore',
      installationAddress: '45 Race Course Road, Coimbatore',
      solarCapacity: 10,
      solarCost: 580000,
      loanAmount: 480000,
      monthlyEmi: 9600,
      totalMonths: 60,
      paidMonths: 6,
      loanStartDate: '2026-01-15T00:00:00.000Z',
      installationDate: '2026-01-18T00:00:00.000Z',
      assignedManagerId: mgrB.employeeId,
      assignedManagerName: mgrB.fullName,
      assignedWorkerId: workerB.employeeId,
      assignedWorkerName: workerB.fullName,
      loanStatus: 'Active'
    });
    cleanup.customers.push(custA._id, custB._id);

    // Seed tasks, projects, cloud records, referrals & payments
    const taskA = await db.create('tasks', {
      taskId: `TSK-XLA-${uniq}`,
      title: `Commissioning (${custA.customerId})`,
      status: 'Approved',
      assignedToId: workerA.employeeId,
      assignedToName: workerA.fullName,
      assignedById: mgrA.employeeId,
      managerId: mgrA.employeeId,
      customerId: custA.customerId,
      customerName: custA.fullName,
      submittedAt: '2026-10-14T10:00:00.000Z',
      approvedAt: '2026-10-15T12:00:00.000Z'
    });
    const taskB = await db.create('tasks', {
      taskId: `TSK-XLB-${uniq}`,
      title: `Secret Commissioning (${custB.customerId})`,
      status: 'Approved',
      assignedToId: workerB.employeeId,
      assignedToName: workerB.fullName,
      assignedById: mgrB.employeeId,
      managerId: mgrB.employeeId,
      customerId: custB.customerId,
      customerName: custB.fullName,
      submittedAt: '2026-01-20T10:00:00.000Z'
    });
    cleanup.tasks.push(taskA._id, taskB._id);

    const projA = await db.create('solar_projects', {
      projectId: `PRJ-XLA-${uniq}`,
      customerId: custA.customerId,
      customerName: custA.fullName,
      district: 'Chennai',
      siteAddress: 'Anna Nagar, Chennai',
      capacityKWp: 5,
      panelCount: 10,
      startDate: '2026-10-05T00:00:00.000Z',
      expectedCompletionDate: '2026-10-25T00:00:00.000Z',
      completionPct: 85,
      managerId: mgrA.employeeId,
      teamName: 'North Solar Squad',
      assignedWorkers: [workerA.employeeId],
      status: 'Ongoing',
      milestones: [
        { title: 'Site Survey', status: 'Completed' },
        { title: 'MMS Structure', status: 'Completed' },
        { title: 'Net Metering', status: 'In Progress' }
      ]
    });
    const projB = await db.create('solar_projects', {
      projectId: `PRJ-XLB-${uniq}`,
      customerId: custB.customerId,
      customerName: custB.fullName,
      district: 'Coimbatore',
      siteAddress: 'Coimbatore Site',
      capacityKWp: 10,
      panelCount: 20,
      startDate: '2026-01-10T00:00:00.000Z',
      completionPct: 100,
      managerId: mgrB.employeeId,
      assignedWorkers: [workerB.employeeId],
      status: 'Completed'
    });
    cleanup.projects.push(projA._id, projB._id);

    const refA = await db.create('referrals', {
      referralId: `REF-XLA-${uniq}`,
      referrerCustomerId: custA.customerId,
      referrerName: custA.fullName,
      referredName: `Friend Alpha ${uniq}`,
      referredMobile: '9000112233',
      district: 'Chennai',
      systemCapacityKw: 4,
      referralTier: 2,
      rewardAmount: 1500,
      status: 'approved',
      createdAt: '2026-10-16T00:00:00.000Z',
      approvedAt: '2026-10-18T00:00:00.000Z'
    });
    const refB = await db.create('referrals', {
      referralId: `REF-XLB-${uniq}`,
      referrerCustomerId: custB.customerId,
      referrerName: custB.fullName,
      referredName: `Secret Referral ${uniq}`,
      referredMobile: '9000445566',
      district: 'Coimbatore',
      systemCapacityKw: 6,
      referralTier: 3,
      rewardAmount: 2000,
      status: 'approved',
      createdAt: '2026-01-22T00:00:00.000Z',
      approvedAt: '2026-01-24T00:00:00.000Z'
    });
    cleanup.referrals.push(refA._id, refB._id);

    const payA = await db.create('payments', {
      receiptId: `RCP-XLA-${uniq}`,
      customerId: custA.customerId,
      customerName: custA.fullName,
      emiNumber: 1,
      paymentDate: '2026-10-20T00:00:00.000Z',
      paidAmount: 4800,
      utrNumber: `UTR${uniq}`,
      remarks: 'EMI #1 On-Time UPI',
      status: 'Paid'
    });
    cleanup.payments.push(payA._id);

    // Log in all 4 roles
    const login = async (username, password) => {
      const r = await fetchJson(baseUrl, 'POST', '/api/auth/login', {
        body: { usernameOrCustomerId: username, password, turnstileToken: `xl_${username}_${uniq}` }
      });
      assert.strictEqual(r.status, 200, `Login failed for ${username}: ${JSON.stringify(r.data)}`);
      return r.data;
    };

    const adminAuth = await login('MRSassociates', '2332');
    const mgrAAuth = await login(mgrA.username, 'ExcelPass@123');
    const workerAAuth = await login(workerA.username, 'ExcelPass@123');
    const custAuth = await login('deepi', '08072454996');

    // ─── Check 1: Request & Date-Range Validation ────────────────────────────
    await runCheck('1. Enforces auth (401), valid reportType (400), and strict YYYY-MM-DD date validation (400)', async () => {
      const unauth = await fetchWorkbook(baseUrl, '/api/reports/export?reportType=customers', '');
      assert.strictEqual(unauth.status, 401);

      const badType = await fetchWorkbook(baseUrl, '/api/reports/export?reportType=invalid_sheet', adminAuth.token);
      assert.strictEqual(badType.status, 400);
      assert.strictEqual(badType.json?.code, 'INVALID_REPORT_TYPE');

      const badFmt = await fetchWorkbook(
        baseUrl,
        '/api/reports/export?reportType=customers&fromDate=10-10-2026',
        adminAuth.token
      );
      assert.strictEqual(badFmt.status, 400);
      assert.strictEqual(badFmt.json?.code, 'INVALID_DATE_RANGE');

      const reversed = await fetchWorkbook(
        baseUrl,
        '/api/reports/export?reportType=customers&fromDate=2026-10-20&toDate=2026-10-01',
        adminAuth.token
      );
      assert.strictEqual(reversed.status, 400);
      assert.strictEqual(reversed.json?.code, 'INVALID_DATE_RANGE');
    });

    // ─── Check 2: Strict RBAC Isolation Across Roles ─────────────────────────
    await runCheck('2. Enforces strict RBAC across Customer (403), Worker (403) & Manager (403 financial / team-scoped)', async () => {
      const custCatalog = await fetchJson(baseUrl, 'GET', '/api/reports/catalog', {
        headers: { Authorization: `Bearer ${custAuth.token}` }
      });
      assert.strictEqual(custCatalog.status, 403);

      const custExport = await fetchWorkbook(baseUrl, '/api/reports/export?reportType=customers', custAuth.token);
      assert.strictEqual(custExport.status, 403);

      const workerExport = await fetchWorkbook(
        baseUrl,
        '/api/reports/export?reportType=worker_performance',
        workerAAuth.token
      );
      assert.strictEqual(workerExport.status, 403);

      // Manager denied confidential Owner financial & consolidated exports
      const mgrEmi = await fetchWorkbook(baseUrl, '/api/reports/export?reportType=emi_collections', mgrAAuth.token);
      assert.strictEqual(mgrEmi.status, 403);
      assert.strictEqual(mgrEmi.json?.code, 'FORBIDDEN_REPORT_EXPORT');

      const mgrConsolidated = await fetchWorkbook(
        baseUrl,
        '/api/reports/export?reportType=consolidated',
        mgrAAuth.token
      );
      assert.strictEqual(mgrConsolidated.status, 403);

      // Manager denied explicit request for unassigned Cust B or Manager B
      const mgrUnassignedCust = await fetchWorkbook(
        baseUrl,
        `/api/reports/export?reportType=customers&customerId=${encodeURIComponent(custB.customerId)}`,
        mgrAAuth.token
      );
      assert.strictEqual(mgrUnassignedCust.status, 403);

      const mgrOtherMgr = await fetchWorkbook(
        baseUrl,
        `/api/reports/export?reportType=worker_performance&managerId=${encodeURIComponent(mgrB.employeeId)}`,
        mgrAAuth.token
      );
      assert.strictEqual(mgrOtherMgr.status, 403);

      // Manager catalog must NOT include emi_collections or custB
      const mgrCatalog = await fetchJson(baseUrl, 'GET', '/api/reports/catalog', {
        headers: { Authorization: `Bearer ${mgrAAuth.token}` }
      });
      assert.strictEqual(mgrCatalog.status, 200);
      const types = mgrCatalog.data.reports.map((r) => r.type);
      assert.ok(!types.includes('emi_collections') && !types.includes('consolidated'));
      assert.ok(mgrCatalog.data.customers.some((c) => c.customerId === custA.customerId));
      assert.ok(!mgrCatalog.data.customers.some((c) => c.customerId === custB.customerId), 'Manager catalog leaked Cust B!');

      // Verify Manager's permitted exports include Cust A / Worker A / Proj A / Ref A and NEVER leak Beta records
      for (const rType of ['customers', 'worker_performance', 'installation_progress', 'solar_generation', 'referrals']) {
        const res = await fetchWorkbook(baseUrl, `/api/reports/export?reportType=${rType}`, mgrAAuth.token);
        assert.strictEqual(res.status, 200, `Manager export failed for ${rType}`);
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(res.buffer);
        const fullTxt = wb.worksheets.map(sheetAllText).join(' ');
        assert.ok(!fullTxt.includes(custB.customerId), `Manager ${rType} leaked ${custB.customerId}`);
        assert.ok(!fullTxt.includes(custB.fullName), `Manager ${rType} leaked ${custB.fullName}`);
        assert.ok(!fullTxt.includes(workerB.employeeId), `Manager ${rType} leaked ${workerB.employeeId}`);
        assert.ok(!fullTxt.includes(refB.referralId), `Manager ${rType} leaked ${refB.referralId}`);
      }
    });

    // ─── Check 3: All 7 Individual Reports + Consolidated Master Workbook ─────
    await runCheck('3. Generates all 7 XLSX reports + Consolidated workbook with branding, formulas & INR/date/% formats', async () => {
      const expectedSingle = [
        { type: 'customers', sheet: 'Customer Records', hasDate: true, hasCurrency: true, hasPct: true },
        { type: 'worker_performance', sheet: 'Worker Performance', hasDate: true, hasCurrency: false, hasPct: true },
        { type: 'installation_progress', sheet: 'Installation Progress', hasDate: true, hasCurrency: false, hasPct: true },
        { type: 'solar_generation', sheet: 'Solar Generation', hasDate: true, hasCurrency: true, hasPct: true },
        { type: 'emi_collections', sheet: 'EMI Collections', hasDate: true, hasCurrency: true, hasPct: true },
        { type: 'inventory', sheet: 'Inventory & Stock', hasDate: true, hasCurrency: true, hasPct: true },
        { type: 'referrals', sheet: 'Referrals & Commissions', hasDate: true, hasCurrency: true, hasPct: true }
      ];

      for (const spec of expectedSingle) {
        const resp = await fetchWorkbook(baseUrl, `/api/reports/export?reportType=${spec.type}`, adminAuth.token);
        assert.strictEqual(resp.status, 200, `${spec.type} returned ${resp.status}`);
        assert.ok(
          (resp.headers.get('content-type') || '').includes('openxmlformats-officedocument.spreadsheetml.sheet'),
          `${spec.type} missing XLSX Content-Type`
        );
        assert.ok(
          (resp.headers.get('content-disposition') || '').includes('.xlsx'),
          `${spec.type} missing .xlsx attachment filename`
        );
        // ZIP local file header PK\x03\x04
        assert.strictEqual(resp.buffer[0], 0x50);
        assert.strictEqual(resp.buffer[1], 0x4b);

        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(resp.buffer);
        const ws = wb.getWorksheet(spec.sheet);
        assert.ok(ws, `Missing worksheet "${spec.sheet}" in ${spec.type}`);

        // Brand Banner + Metadata Bar
        assert.ok(String(ws.getCell('A1').value).startsWith('MRS SOLAR •'), `${spec.type} A1 missing MRS SOLAR branding`);
        assert.ok(String(ws.getCell('A2').value).includes('MRS Associates'), `${spec.type} A2 missing org subtitle`);

        // Frozen header pane + Totals SUM/AVERAGE formula
        assert.strictEqual(ws.views?.[0]?.state, 'frozen', `${spec.type} header row should be frozen`);
        const textBlob = sheetAllText(ws);
        assert.ok(textBlob.includes('TOTALS ('), `${spec.type} missing TOTALS footer row`);
        assert.ok(/=(SUM|AVERAGE)\(/.test(textBlob), `${spec.type} totals row missing native Excel SUM/AVERAGE formula`);

        // Inspect formats across cells
        let sawCurrency = false;
        let sawPercent = false;
        let sawDateFmt = false;
        let sawSanitizedFormula = false;
        ws.eachRow((row) => {
          row.eachCell((cell) => {
            if (cell.numFmt === '₹#,##0.00') sawCurrency = true;
            if (cell.numFmt === '0.0%') sawPercent = true;
            if (cell.numFmt === 'dd-mmm-yyyy' || cell.numFmt === 'dd-mmm-yyyy hh:mm') sawDateFmt = true;
            if (typeof cell.value === 'string' && cell.value.startsWith("'=CMD|calc")) sawSanitizedFormula = true;
          });
        });

        if (spec.hasCurrency) assert.strictEqual(sawCurrency, true, `${spec.type} missing ₹#,##0.00 INR format`);
        if (spec.hasPct) assert.strictEqual(sawPercent, true, `${spec.type} missing 0.0% percentage format`);
        if (spec.hasDate) assert.strictEqual(sawDateFmt, true, `${spec.type} missing dd-mmm-yyyy date format`);
        if (spec.type === 'customers') {
          assert.strictEqual(sawSanitizedFormula, true, 'Customer address formula-injection must be neutralized with leading quote');
        }
      }

      // Verify Consolidated multi-sheet executive workbook
      const consResp = await fetchWorkbook(baseUrl, '/api/reports/export?reportType=consolidated', adminAuth.token);
      assert.strictEqual(consResp.status, 200);
      const consWb = new ExcelJS.Workbook();
      await consWb.xlsx.load(consResp.buffer);
      assert.strictEqual(consWb.worksheets.length, 8, `Expected 8 tabs in consolidated workbook, got ${consWb.worksheets.length}`);
    });

    // ─── Check 4: Date-Range, District Filters & Persisted Inventory Sync ────
    await runCheck('4. Applies date-range & district filters accurately and persists warehouse inventory adjustments', async () => {
      // Narrow Oct 2026 date window: should include Cust A (Oct 10) and exclude Cust B (Jan 15)
      const octResp = await fetchWorkbook(
        baseUrl,
        '/api/reports/export?reportType=customers&fromDate=2026-10-01&toDate=2026-10-31&district=Chennai',
        adminAuth.token
      );
      assert.strictEqual(octResp.status, 200);
      const octWb = new ExcelJS.Workbook();
      await octWb.xlsx.load(octResp.buffer);
      const octText = sheetAllText(octWb.getWorksheet('Customer Records'));
      assert.ok(octText.includes(custA.customerId), 'Oct/Chennai filter should include Cust A');
      assert.ok(!octText.includes(custB.customerId), 'Oct/Chennai filter must exclude Jan/Coimbatore Cust B');
      assert.ok(octText.includes('2026-10-01 to 2026-10-31'), 'Metadata banner must echo requested date range');

      // Inventory DB Read + Update + Export reflection
      const invBefore = await fetchJson(baseUrl, 'GET', '/api/reports/inventory', {
        headers: { Authorization: `Bearer ${mgrAAuth.token}` }
      });
      assert.strictEqual(invBefore.status, 200);
      assert.ok(invBefore.data.items.length >= 10, 'Warehouse inventory must seed default SKUs cleanly');
      const panelItem = invBefore.data.items.find((i) => i.skuId === 'INV-MOD-550' || i.id === 'INV-MOD-550');
      assert.ok(panelItem, 'INV-MOD-550 SKU must exist');
      originalModStock = Number(panelItem.stock);

      const testNewStock = originalModStock + 17;
      const updRes = await fetchJson(baseUrl, 'PUT', '/api/reports/inventory/INV-MOD-550', {
        headers: { Authorization: `Bearer ${mgrAAuth.token}` },
        body: { stock: testNewStock }
      });
      assert.strictEqual(updRes.status, 200);

      const invExport = await fetchWorkbook(baseUrl, '/api/reports/export?reportType=inventory', mgrAAuth.token);
      assert.strictEqual(invExport.status, 200);
      const invWb = new ExcelJS.Workbook();
      await invWb.xlsx.load(invExport.buffer);
      const invText = sheetAllText(invWb.getWorksheet('Inventory & Stock'));
      assert.ok(invText.includes('INV-MOD-550') && invText.includes(String(testNewStock)), 'Inventory XLSX must reflect persisted DB stock');
    });

    // ─── Check 5: Headless Chrome Built Frontend Verification ────────────────
    await runCheck('5. Built Frontend renders Owner & RBAC-scoped Manager Excel Reports Centers cleanly', async () => {
      const distIndex = path.join(projectRoot, 'frontend', 'dist', 'index.html');
      assert.ok(fs.existsSync(distIndex), 'frontend/dist must be built before running browser verification');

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

      const chromePort = 9440 + Math.floor(Math.random() * 40);
      const userDataDir = path.join(projectRoot, 'backend', '.chrome_excel_verify_' + Date.now());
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
        await psend('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, deviceScaleFactor: 1, mobile: false });
        await new Promise((r) => setTimeout(r, 600));

        // 5a. Owner Excel Reports Center (/admin/excel-reports)
        await psend('Runtime.evaluate', {
          expression: `localStorage.setItem('mrs_solar_token', ${JSON.stringify(adminAuth.token)}); localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(adminAuth.user))});`,
          returnByValue: true
        });
        await psend('Page.navigate', { url: `${baseUrl}/admin/excel-reports` });

        let ownerUi = {};
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 350));
          const ev = await psend('Runtime.evaluate', {
            expression: `(() => {
              const center = document.querySelector('[data-testid="excel-reports-center"]');
              return {
                hasCenter: Boolean(center),
                scopeText: document.querySelector('[data-testid="excel-scope-badge"]')?.innerText || '',
                hasEmiCard: Boolean(document.querySelector('[data-testid="excel-card-emi_collections"]')),
                hasInventoryCard: Boolean(document.querySelector('[data-testid="excel-card-inventory"]')),
                hasConsolidatedBtn: Boolean(document.querySelector('[data-testid="excel-download-consolidated"]')),
                hasDateInputs: Boolean(document.querySelector('[data-testid="excel-from-date"]') && document.querySelector('[data-testid="excel-to-date"]')),
                url: window.location.href
              };
            })()`,
            returnByValue: true
          });
          ownerUi = ev?.result?.value || {};
          if (ownerUi.hasCenter && ownerUi.hasEmiCard && ownerUi.hasConsolidatedBtn) break;
        }
        assert.strictEqual(ownerUi.hasCenter, true, `Owner ExcelReportsCenter must render (${ownerUi.url})`);
        assert.strictEqual(ownerUi.hasEmiCard, true, 'Owner must see EMI Collections Excel card');
        assert.strictEqual(ownerUi.hasInventoryCard, true, 'Owner must see Inventory Excel card');
        assert.strictEqual(ownerUi.hasConsolidatedBtn, true, 'Owner must see Master Consolidated export button');
        assert.strictEqual(ownerUi.hasDateInputs, true, 'Date range inputs must render');

        // 5b. Manager Portal (/manager?tab=reports) - Strict RBAC UI Check
        await psend('Runtime.evaluate', {
          expression: `localStorage.setItem('mrs_solar_token', ${JSON.stringify(mgrAAuth.token)}); localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(mgrAAuth.user))});`,
          returnByValue: true
        });
        await psend('Page.navigate', { url: `${baseUrl}/manager?tab=reports` });

        let mgrUi = {};
        for (let i = 0; i < 32; i++) {
          await new Promise((r) => setTimeout(r, 350));
          const ev = await psend('Runtime.evaluate', {
            expression: `(() => {
              const center = document.querySelector('[data-testid="excel-reports-center"]');
              const custSelect = document.querySelector('[data-testid="excel-customer-filter"]');
              const custOpts = custSelect ? Array.from(custSelect.options).map(o => o.value) : [];
              return {
                hasCenter: Boolean(center),
                scopeText: document.querySelector('[data-testid="excel-scope-badge"]')?.innerText || '',
                hasCustomersCard: Boolean(document.querySelector('[data-testid="excel-card-customers"]')),
                hasSolarCard: Boolean(document.querySelector('[data-testid="excel-card-solar_generation"]')),
                hasEmiCard: Boolean(document.querySelector('[data-testid="excel-card-emi_collections"]')),
                hasConsolidatedBtn: Boolean(document.querySelector('[data-testid="excel-download-consolidated"]')),
                hasCustA: custOpts.includes(${JSON.stringify(custA.customerId)}),
                leaksCustB: custOpts.includes(${JSON.stringify(custB.customerId)}),
                url: window.location.href
              };
            })()`,
            returnByValue: true
          });
          mgrUi = ev?.result?.value || {};
          if (mgrUi.hasCenter && mgrUi.hasCustomersCard && mgrUi.hasCustA) break;
        }
        assert.strictEqual(mgrUi.hasCenter, true, `Manager Excel Reports tab must render (${mgrUi.url})`);
        assert.strictEqual(mgrUi.hasCustomersCard && mgrUi.hasSolarCard, true, 'Manager must see Customers & Solar Generation Excel cards');
        assert.strictEqual(mgrUi.hasEmiCard, false, 'Manager must NEVER see Owner-only EMI Collections Excel card');
        assert.strictEqual(mgrUi.hasConsolidatedBtn, false, 'Manager must NEVER see Owner-only Consolidated Excel button');
        assert.strictEqual(mgrUi.hasCustA, true, 'Manager customer filter must contain assigned Cust A');
        assert.strictEqual(mgrUi.leaksCustB, false, 'Manager customer filter must NEVER leak unassigned Cust B');

        assert.strictEqual(runtimeExceptions.length, 0, `Browser runtime errors: ${runtimeExceptions.join('; ')}`);

        pageWs.close();
        ws.close();
      } finally {
        try { chromeProc.kill(); } catch {}
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
      }
    });
  } finally {
    // Restore modified stock count & remove synthetic test fixtures cleanly
    if (originalModStock !== null) {
      const invDoc = await db.findOne('inventory', { skuId: 'INV-MOD-550' }).catch(() => null);
      if (invDoc) {
        await db.updateOne('inventory', { _id: invDoc._id }, { stock: originalModStock, quantity: originalModStock }).catch(() => {});
      }
    }
    for (const id of cleanup.payments) await db.deleteOne('payments', { _id: id }).catch(() => {});
    for (const id of cleanup.referrals) await db.deleteOne('referrals', { _id: id }).catch(() => {});
    for (const id of cleanup.projects) await db.deleteOne('solar_projects', { _id: id }).catch(() => {});
    for (const id of cleanup.tasks) await db.deleteOne('tasks', { _id: id }).catch(() => {});
    for (const id of cleanup.customers) await db.deleteOne('customers', { _id: id }).catch(() => {});
    for (const id of cleanup.employees) await db.deleteOne('employees', { _id: id }).catch(() => {});
    await new Promise((r) => server.close(r));
  }

  console.log('\n=======================================================');
  console.log(`📊 ExcelJS Reports Verification Summary: ${passed} passed, ${failed} failed`);
  console.log('=======================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal error during ExcelJS verification:', err);
  process.exit(1);
});
