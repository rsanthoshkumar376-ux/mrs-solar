import http from 'http';
import app from '../backend/app.js';
import { db } from '../backend/database/db.js';
import { resolveReferralAssociations } from '../backend/utils/solarCloudEngine.js';

const PORT = 5998;
let server;

function request(options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = data ? JSON.parse(data) : {};
          resolve({ status: res.statusCode, headers: res.headers, data: parsed, raw: data });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, data, raw: data });
        }
      });
    });
    req.on('error', reject);
    if (body) {
      const payload = typeof body === 'string' ? body : JSON.stringify(body);
      req.setHeader('Content-Type', 'application/json');
      req.setHeader('Content-Length', Buffer.byteLength(payload));
      req.write(payload);
    }
    req.end();
  });
}

async function run() {
  console.log('================================================================');
  console.log('   MRS SOLAR CLOUD REFERRAL PORTAL INTEGRATION TEST SUITE       ');
  console.log('================================================================\n');

  server = app.listen(PORT);
  await new Promise(r => setTimeout(r, 1000));

  let passed = 0;
  let total = 0;

  function assert(cond, label, details = '') {
    total++;
    if (cond) {
      console.log(`  [PASS] ${label}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${label}${details ? ' -> ' + details : ''}`);
    }
  }

  let origSol1001Logs = null;

  try {
    // Save snapshot of SOL-1001 logs for clean restore after test
    const origCust = await db.findOne('customers', { customerId: 'SOL-1001' });
    origSol1001Logs = origCust?.solarLogs ? JSON.parse(JSON.stringify(origCust.solarLogs)) : [];

    // ---------------------------------------------------------------
    // PHASE 1: Unauthenticated Access Protection
    // ---------------------------------------------------------------
    console.log('[Phase 1] Testing Unauthenticated Access Rejection...');
    const unauthDash = await request({ hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/dashboard', method: 'GET' });
    const unauthSync = await request({ hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/sync', method: 'POST' }, {});
    const unauthReport = await request({ hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/report', method: 'GET' });
    assert(unauthDash.status === 401, 'Unauthenticated GET /solar-cloud/dashboard rejected (401)');
    assert(unauthSync.status === 401, 'Unauthenticated POST /solar-cloud/sync rejected (401)');
    assert(unauthReport.status === 401, 'Unauthenticated GET /solar-cloud/report rejected (401)');

    // ---------------------------------------------------------------
    // PHASE 2: Customer Auth, Strict Isolation & Dashboard Completeness
    // ---------------------------------------------------------------
    console.log('\n[Phase 2] Testing Customer Auth, Isolation & Dashboard Metrics...');
    const custLogin = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/auth/login', method: 'POST'
    }, { username: 'deepi', password: 'customer123', turnstileToken: `solar_cloud_test_cust_${Date.now()}` });

    assert(custLogin.status === 200 && Boolean(custLogin.data?.token), 'Customer SOL-1001 (deepi) logged in');
    const custToken = custLogin.data?.token;

    const custDashRes = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/dashboard', method: 'GET',
      headers: { Authorization: `Bearer ${custToken}` }
    });

    assert(custDashRes.status === 200, 'Customer fetched own Solar Cloud dashboard (200)');
    const dash = custDashRes.data?.dashboard;
    assert(custDashRes.data?.authorizedRole === 'customer' && custDashRes.data?.fleetOverview === null, 'Customer receives strictly own scope (fleetOverview null)');
    assert(dash?.account?.customerId === 'SOL-1001', 'Dashboard matches logged-in customerId SOL-1001');
    assert(
      typeof dash?.kpis?.totalEnergyGeneratedKwh === 'number' &&
      typeof dash?.kpis?.todayGenerationKwh === 'number' &&
      typeof dash?.kpis?.monthlyGenerationKwh === 'number' &&
      typeof dash?.kpis?.totalEbGridExportKwh === 'number' &&
      typeof dash?.kpis?.estimatedElectricitySavingsInr === 'number' &&
      typeof dash?.kpis?.solarSystemPerformancePct === 'number',
      'All 6 KPI metrics present cleanly'
    );
    assert(
      Array.isArray(dash?.charts?.daily) && dash.charts.daily.length === 14 &&
      Array.isArray(dash?.charts?.monthly) && dash.charts.monthly.length === 12 &&
      Array.isArray(dash?.charts?.yearly) && dash.charts.yearly.length >= 3,
      'Daily (14D), Monthly (12M), and Yearly chart arrays populated'
    );
    assert(Array.isArray(dash?.history) && dash.history.length > 0, 'Generation history rows populated');
    assert(
      Boolean(dash?.aiAnalytics?.predictions) &&
      Array.isArray(dash?.aiAnalytics?.dropAlerts) &&
      Array.isArray(dash?.aiAnalytics?.recommendations) &&
      Boolean(dash?.aiAnalytics?.monthlyReport),
      'AI Analytics predictions, dropAlerts, recommendations & monthlyReport present'
    );
    assert(!/batter/i.test(JSON.stringify(custDashRes.data)), 'Zero battery concepts introduced in Solar Cloud API response');

    // Cross-customer isolation tests
    const crossDash = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/dashboard?customerId=SOL-1002', method: 'GET',
      headers: { Authorization: `Bearer ${custToken}` }
    });
    const crossSync = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/sync', method: 'POST',
      headers: { Authorization: `Bearer ${custToken}` }
    }, { customerId: 'SOL-1002', reading: { date: '2026-11-25', unitsGenerated: 10 } });
    const crossRep = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/report?customerId=SOL-1002', method: 'GET',
      headers: { Authorization: `Bearer ${custToken}` }
    });
    assert(crossDash.status === 403, 'Cross-customer dashboard view blocked (403)');
    assert(crossSync.status === 403, 'Cross-customer cloud sync blocked (403)');
    assert(crossRep.status === 403, 'Cross-customer report access blocked (403)');

    // ---------------------------------------------------------------
    // PHASE 3: Web + Android Cross-Platform & Offline Batch Sync + Drop Alert
    // ---------------------------------------------------------------
    console.log('\n[Phase 3] Testing Web/Android Sync, Offline Batch Flush & Drop Detection...');
    const nowIstMs = Date.now() + 5.5 * 60 * 60 * 1000;
    const todayDateStr = new Date(nowIstMs).toISOString().split('T')[0];
    const yesterdayDateStr = new Date(nowIstMs - 86400000).toISOString().split('T')[0];
    const syncRes = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/sync', method: 'POST',
      headers: { Authorization: `Bearer ${custToken}` }
    }, {
      devicePlatform: 'Android App',
      syncType: 'offline_flush',
      readings: [
        { date: yesterdayDateStr, unitsGenerated: 4.5, gridExport: 1.5, syncedFromOffline: true },
        { date: todayDateStr, unitsGenerated: 0.5, gridExport: 0.0, syncedFromOffline: true, notes: 'Offline meter sync test low output' }
      ]
    });

    assert(syncRes.status === 200 && syncRes.data?.syncedCount === 2, `Synced 2 offline Android App readings cleanly (got ${syncRes.data?.syncedCount})`);
    const syncedDash = syncRes.data?.dashboard;
    assert(syncedDash?.kpis?.todayIsActual === true && syncedDash?.kpis?.todayGenerationKwh === 0.5, 'Today metric reflects Actual Reading synced from offline Android queue');
    assert(syncedDash?.cloudSync?.lastSyncDevice === 'Android App', 'Cloud sync records Android App platform provenance');
    assert(syncedDash?.aiAnalytics?.dropAlerts?.some(a => a.date === todayDateStr), 'Unusual generation drop alert triggered on low actual output (0.5 kWh)');

    // Automated Report persistence test
    const repRes = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/report', method: 'GET',
      headers: { Authorization: `Bearer ${custToken}` }
    });
    assert(repRes.status === 200 && Boolean(repRes.data?.report?.reportId), 'Automated monthly report generated & saved to cloud');

    // ---------------------------------------------------------------
    // PHASE 4: Referral Association & Admin Referral-Linked Monitoring
    // ---------------------------------------------------------------
    console.log('\n[Phase 4] Testing Referral Association & Admin Fleet Monitoring...');
    const adminLogin = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/auth/login', method: 'POST'
    }, { username: 'MRSassociates', password: '2332', turnstileToken: `solar_cloud_test_admin_${Date.now()}` });
    assert(adminLogin.status === 200 && Boolean(adminLogin.data?.token), 'Owner/Admin logged in');
    const adminToken = adminLogin.data?.token;

    const adminFleetRes = await request({
      hostname: '127.0.0.1', port: PORT, path: '/api/solar-cloud/dashboard', method: 'GET',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert(adminFleetRes.status === 200 && Boolean(adminFleetRes.data?.fleetOverview), 'Admin receives fleetOverview inside Solar Cloud');
    assert(Array.isArray(adminFleetRes.data?.fleetOverview?.installations) && adminFleetRes.data.fleetOverview.installations.length >= 2, 'Admin sees registered solar customer installations');

    // Verify resolveReferralAssociations binds referred customer cleanly by mobile match
    const sampleCustomers = [
      { customerId: 'SOL-1001', fullName: 'deepi', mobileNumber: '9876543210' },
      { customerId: 'SOL-1002', fullName: 'Kavitha R', mobileNumber: '9876543299' }
    ];
    const sampleReferrals = [
      { referralId: 'REF-1001', referrerCustomerId: 'SOL-1001', referrerName: 'deepi', referredName: 'Kavitha R', referredMobile: '9876543299', status: 'approved', rewardAmount: 1000 }
    ];
    const assocMap = resolveReferralAssociations(sampleCustomers, sampleReferrals, []);
    const linked = assocMap.get('SOL-1002');
    assert(linked?.isReferralLinked === true && linked?.referrerCustomerId === 'SOL-1001', 'Referral-linked customer installation automatically associated with referrer & account');

    console.log('\n================================================================');
    console.log(`   SOLAR CLOUD TEST RESULTS: ${passed} / ${total} PASSED`);
    console.log('================================================================');
  } catch (err) {
    console.error('Fatal test error:', err);
  } finally {
    // Restore original SOL-1001 solarLogs cleanly
    if (origSol1001Logs !== null) {
      try {
        const cust = await db.findOne('customers', { customerId: 'SOL-1001' });
        if (cust) {
          await db.updateOne('customers', { _id: cust._id }, { solarLogs: origSol1001Logs });
        }
      } catch {}
    }
    if (server) server.close();
    process.exit(passed === total ? 0 : 1);
  }
}

run();
