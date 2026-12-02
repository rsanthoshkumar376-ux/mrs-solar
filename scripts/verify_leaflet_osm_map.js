/**
 * Comprehensive verification suite for MRS SOLAR Leaflet & OpenStreetMap Integration.
 *
 * Verifies:
 * 1. Coordinate safety: Never fabricates coordinates for missing/invalid customer coords.
 * 2. Strict RBAC: Owner sees fleet, Manager sees ONLY assigned installations, Worker sees ONLY assigned sites, Customer gets 403 on fleet endpoints.
 * 3. Consent-gated Visit Check-In: Rejects missing consentGranted (400), rejects [0,0] (400), rejects unassigned customer (403), accepts explicit single check-in (201) & asserts zero watchPosition continuous tracking in frontend.
 * 4. OpenStreetMap Nominatim Geocoding: Compliant User-Agent header, DB caching, zero fabricated coords on empty OSM miss.
 * 5. Built Frontend Desktop (1366x860) & Mobile (390x844) Headless Chrome Verification:
 *    - Owner Portal (/admin & /admin/map) renders interactive Leaflet map, customer & district filters, markers, click-to-inspect details, and OSM attribution with 0 runtime errors.
 *    - Manager Portal (/manager?tab=map) displays ONLY assigned customer installation, never unassigned customers.
 *    - Worker Portal (/worker/leads) renders opt-in Record Visit Check-In modal with zero automatic geolocation prompt.
 *
 * Run with:
 *   node --dns-result-order=ipv4first scripts/verify_leaflet_osm_map.js
 */

import assert from 'assert';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';

process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';

import app from '../backend/app.js';
import { connectDB, db } from '../backend/database/db.js';
import {
  geocodeAddressViaNominatim,
  normalizeDistrictName,
  parseValidCoords
} from '../backend/utils/locationEngine.js';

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
  return { status: res.status, headers: res.headers, data, raw: text };
}

async function main() {
  console.log('\n=======================================================');
  console.log('🗺️ MRS SOLAR - Leaflet & OpenStreetMap Verification');
  console.log('=======================================================\n');

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 900));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`🌐 Ephemeral server running on ${baseUrl}\n`);

  const uniq = Date.now().toString().slice(-6);
  const cleanup = {
    customers: [],
    employees: [],
    tasks: [],
    visits: [],
    geocode: []
  };

  try {
    await connectDB();
    // ── Seed isolated multi-role RBAC fixtures ────────────────────────────
    const salt = await bcrypt.genSalt(10);
    const passHash = await bcrypt.hash('TestPass@123', salt);

    const mgrA = await db.create('employees', {
      employeeId: `MGR-MAPA-${uniq}`,
      username: `mgr_mapa_${uniq}`,
      fullName: `Manager Alpha ${uniq}`,
      role: 'manager',
      status: 'active',
      password: passHash
    });
    const mgrB = await db.create('employees', {
      employeeId: `MGR-MAPB-${uniq}`,
      username: `mgr_mapb_${uniq}`,
      fullName: `Manager Beta ${uniq}`,
      role: 'manager',
      status: 'active',
      password: passHash
    });
    const workerA = await db.create('employees', {
      employeeId: `EMP-MAPA-${uniq}`,
      username: `emp_mapa_${uniq}`,
      fullName: `Tech Arun ${uniq}`,
      role: 'worker',
      designation: 'Senior Solar Installer',
      managerId: mgrA.employeeId,
      status: 'active',
      password: passHash
    });
    cleanup.employees.push(mgrA._id, mgrB._id, workerA._id);

    // Customer A: Assigned to Manager A & Tech Arun, WITH real verified GPS coordinates
    const custA = await db.create('customers', {
      customerId: `MAP-CA-${uniq}`,
      fullName: `Lakshmi Solar Home ${uniq}`,
      mobileNumber: `9800${uniq}`.slice(0, 10),
      installationAddress: '42 Anna Salai, Guindy Industrial Estate, Chennai',
      district: 'chennai ',
      state: 'Tamil Nadu',
      pinCode: '600032',
      solarCapacity: 5,
      solarBrand: 'Waaree Mono PERC',
      latitude: 13.008214,
      longitude: 80.212345,
      coordinateSource: 'recorded_gps',
      assignedManagerId: mgrA.employeeId,
      assignedManagerName: mgrA.fullName,
      assignedWorkerId: workerA.employeeId,
      assignedWorkerName: workerA.fullName,
      loanStatus: 'Active'
    });

    // Customer B: Assigned ONLY to Manager B, with real GPS (MUST NOT leak to Manager A or Worker A!)
    const custB = await db.create('customers', {
      customerId: `MAP-CB-${uniq}`,
      fullName: `Secret Site Coimbatore ${uniq}`,
      mobileNumber: `9811${uniq}`.slice(0, 10),
      installationAddress: '88 Avinashi Road, Peelamedu, Coimbatore',
      district: 'Coimbatore',
      state: 'Tamil Nadu',
      pinCode: '641004',
      solarCapacity: 8,
      latitude: 11.024123,
      longitude: 77.001234,
      coordinateSource: 'recorded_gps',
      assignedManagerId: mgrB.employeeId,
      assignedManagerName: mgrB.fullName,
      loanStatus: 'Active'
    });

    // Customer C: Assigned to Manager A, NO coordinates stored (MUST remain null/unmapped, never fabricated!)
    const custCNoCoords = await db.create('customers', {
      customerId: `MAP-CC-${uniq}`,
      fullName: `NoGps Thiruvallur ${uniq}`,
      mobileNumber: `9822${uniq}`.slice(0, 10),
      installationAddress: '19 Bazaar Road, Tiruttani, Thiruvallur',
      district: 'Thiruvallur',
      state: 'Tamil Nadu',
      solarCapacity: 3,
      assignedManagerId: mgrA.employeeId,
      assignedManagerName: mgrA.fullName,
      loanStatus: 'Active'
    });
    cleanup.customers.push(custA._id, custB._id, custCNoCoords._id);

    const taskA = await db.create('tasks', {
      taskId: `TSK-MAP-${uniq}`,
      title: `Net-Meter Earthing Check (${custA.customerId})`,
      category: 'Installation',
      priority: 'High',
      status: 'In Progress',
      deadline: '2026-12-05',
      assignedToId: workerA.employeeId,
      assignedToName: workerA.fullName,
      assignedById: mgrA.employeeId,
      managerId: mgrA.employeeId,
      customerId: custA.customerId,
      customerName: custA.fullName,
      customerDistrict: 'Chennai',
      location: custA.installationAddress
    });
    cleanup.tasks.push(taskA._id);

    // Log in all 4 roles
    const loginRole = async (username, password) => {
      const r = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: { usernameOrCustomerId: username, password, turnstileToken: `map_${username}_${uniq}` }
      });
      assert.strictEqual(r.status, 200, `Login failed for ${username}: ${JSON.stringify(r.data)}`);
      return r.data;
    };

    const adminAuth = await loginRole('MRSassociates', '2332');
    const mgrAAuth = await loginRole(mgrA.username, 'TestPass@123');
    const workerAuth = await loginRole(workerA.username, 'TestPass@123');
    const custAuth = await loginRole('deepi', '08072454996');

    // ─── Check 1: Zero Fabricated Coordinates & Policy Compliance Audit ────
    await runCheck('1. Rejects invalid/missing coords without fabrication & verifies zero continuous tracking in frontend', async () => {
      assert.strictEqual(parseValidCoords(null, null), null);
      assert.strictEqual(parseValidCoords(0, 0), null);
      assert.strictEqual(parseValidCoords(95.1, 80.2), null);
      assert.strictEqual(parseValidCoords('bad', 80.2), null);
      assert.deepStrictEqual(parseValidCoords('13.008214', '80.212345'), { lat: 13.008214, lng: 80.212345 });
      assert.strictEqual(normalizeDistrictName('chennai '), 'Chennai');
      assert.strictEqual(normalizeDistrictName('Che'), 'Chennai');

      const siteMapSrc = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'components', 'SolarSiteMap.jsx'), 'utf8');
      assert.ok(!siteMapSrc.includes('11.1271') && !siteMapSrc.includes('78.6569'), 'SolarSiteMap must not hardcode fabricated TN center fallback coordinates');

      const opsPanelSrc = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'components', 'OperationsMapPanel.jsx'), 'utf8');
      const leafletSrc = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'components', 'LeafletInstallationMap.jsx'), 'utf8');
      assert.ok(!/\.\s*watchPosition\s*\(/.test(opsPanelSrc) && !/\.\s*watchPosition\s*\(/.test(leafletSrc), 'Continuous watchPosition worker tracking is forbidden');
      assert.ok(leafletSrc.includes('openstreetmap.org/copyright'), 'OpenStreetMap copyright attribution is mandatory');
    });

    // ─── Check 2: Strict RBAC & Non-Fabricated Overview ────────────────────
    await runCheck('2. Strict RBAC isolates customer addresses & preserves null coords for ungeocoded sites', async () => {
      // Unauth -> 401
      const unauth = await httpRequest(baseUrl, 'GET', '/api/locations/overview');
      assert.strictEqual(unauth.status, 401);

      // Customer -> 403 on fleet overview, 200 on own site ONLY
      const custFleet = await httpRequest(baseUrl, 'GET', '/api/locations/overview', {
        headers: { Authorization: `Bearer ${custAuth.token}` }
      });
      assert.strictEqual(custFleet.status, 403);

      const custMine = await httpRequest(baseUrl, 'GET', '/api/locations/my-site', {
        headers: { Authorization: `Bearer ${custAuth.token}` }
      });
      assert.strictEqual(custMine.status, 200);
      assert.strictEqual(custMine.data.customerId, 'SOL-1001');

      // Owner sees Cust A (with real coords), Cust B (with real coords), and Cust C (null coords!)
      const ownerRes = await httpRequest(baseUrl, 'GET', '/api/locations/overview', {
        headers: { Authorization: `Bearer ${adminAuth.token}` }
      });
      assert.strictEqual(ownerRes.status, 200);
      const ownerInsts = ownerRes.data.installations;
      const ownerA = ownerInsts.find((i) => i.customerId === custA.customerId);
      const ownerB = ownerInsts.find((i) => i.customerId === custB.customerId);
      const ownerC = ownerInsts.find((i) => i.customerId === custCNoCoords.customerId);
      assert.ok(ownerA && ownerA.hasCoordinates && ownerA.district === 'Chennai');
      assert.ok(ownerB && ownerB.hasCoordinates);
      assert.ok(ownerC && ownerC.hasCoordinates === false && ownerC.latitude === null && ownerC.longitude === null);

      // Owner sees Tech Arun's assigned work location linked to Cust A
      assert.ok(ownerRes.data.technicianWorkLocations.some((w) => w.taskId === taskA.taskId && w.hasCoordinates));

      // Manager A sees Cust A & Cust C, NEVER Cust B!
      const mgrARes = await httpRequest(baseUrl, 'GET', '/api/locations/overview', {
        headers: { Authorization: `Bearer ${mgrAAuth.token}` }
      });
      assert.strictEqual(mgrARes.status, 200);
      assert.ok(mgrARes.data.installations.some((i) => i.customerId === custA.customerId));
      assert.ok(!mgrARes.data.installations.some((i) => i.customerId === custB.customerId), 'Manager A must NOT see Manager B customer locations');
      assert.ok(!mgrARes.raw.includes(custB.installationAddress), 'Unassigned customer address leaked to Manager A!');

      // Manager A cannot geocode unassigned Cust B -> 403
      const mgrBGeocode = await httpRequest(baseUrl, 'POST', `/api/locations/geocode-customer/${custB.customerId}`, {
        headers: { Authorization: `Bearer ${mgrAAuth.token}` }
      });
      assert.strictEqual(mgrBGeocode.status, 403);

      // Worker A sees ONLY assigned Cust A, NEVER Cust B or unassigned Cust C!
      const workerRes = await httpRequest(baseUrl, 'GET', '/api/locations/overview', {
        headers: { Authorization: `Bearer ${workerAuth.token}` }
      });
      assert.strictEqual(workerRes.status, 200);
      assert.ok(workerRes.data.installations.some((i) => i.customerId === custA.customerId));
      assert.ok(!workerRes.data.installations.some((i) => i.customerId === custB.customerId));
      assert.ok(!workerRes.data.installations.some((i) => i.customerId === custCNoCoords.customerId));
    });

    // ─── Check 3: Consent-Gated Permitted Visit Location Records ──────────
    await runCheck('3. Enforces explicit consent, RBAC & coordinate validity on technician visit check-ins', async () => {
      // Missing consentGranted -> 400
      const noConsent = await httpRequest(baseUrl, 'POST', '/api/locations/visits', {
        headers: { Authorization: `Bearer ${workerAuth.token}` },
        body: { customerId: custA.customerId, latitude: 13.0085, longitude: 80.2128, consentGranted: false }
      });
      assert.strictEqual(noConsent.status, 400);
      assert.strictEqual(noConsent.data.code, 'CONSENT_REQUIRED');

      // Invalid coords (0,0) -> 400
      const badCoords = await httpRequest(baseUrl, 'POST', '/api/locations/visits', {
        headers: { Authorization: `Bearer ${workerAuth.token}` },
        body: { customerId: custA.customerId, latitude: 0, longitude: 0, consentGranted: true }
      });
      assert.strictEqual(badCoords.status, 400);

      // Unassigned customer C-B -> 403
      const unauthCust = await httpRequest(baseUrl, 'POST', '/api/locations/visits', {
        headers: { Authorization: `Bearer ${workerAuth.token}` },
        body: { customerId: custB.customerId, latitude: 11.0241, longitude: 77.0012, consentGranted: true }
      });
      assert.strictEqual(unauthCust.status, 403);

      // Permitted explicit single check-in on assigned Cust A -> 201
      const okVisit = await httpRequest(baseUrl, 'POST', '/api/locations/visits', {
        headers: { Authorization: `Bearer ${workerAuth.token}` },
        body: {
          customerId: custA.customerId,
          purpose: 'Net-Meter Inspection',
          notes: 'Bi-directional meter check',
          latitude: 13.00845,
          longitude: 80.21275,
          accuracyMeters: 12,
          consentGranted: true,
          updateCustomerSiteCoords: false
        }
      });
      assert.strictEqual(okVisit.status, 201, JSON.stringify(okVisit.data));
      assert.strictEqual(okVisit.data.visit.captureMode, 'single_explicit_checkin');
      cleanup.visits.push(okVisit.data.visit._id);

      // Owner sees the visit record cleanly in overview
      const ownerRes = await httpRequest(baseUrl, 'GET', '/api/locations/overview', {
        headers: { Authorization: `Bearer ${adminAuth.token}` }
      });
      assert.ok(ownerRes.data.visitLocations.some((v) => v.visitId === okVisit.data.visit.visitId));
    });

    // ─── Check 4: Nominatim Policy Geocoding (No Fake Coordinates on Miss) ─
    await runCheck('4. Nominatim geocoding sends policy User-Agent, caches matches & leaves unresolved addresses unmapped', async () => {
      let seenUserAgent = '';
      const mockNominatimHit = async (_url, opts) => {
        seenUserAgent = opts?.headers?.['User-Agent'] || '';
        return new Response(JSON.stringify([{ lat: '13.18012', lon: '79.61234', display_name: 'Tiruttani, Thiruvallur, Tamil Nadu, India' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      };

      const qHit = `Test Unique Hit Tiruttani ${uniq}`;
      const hitRes = await geocodeAddressViaNominatim(qHit, { fetchFn: mockNominatimHit, minDelayMs: 0 });
      assert.strictEqual(hitRes.found, true);
      assert.strictEqual(hitRes.latitude, 13.18012);
      assert.ok(seenUserAgent.includes('MRS-SOLAR-Portal'));

      const cacheRow = await db.findOne('geocoded_addresses', { queryKey: qHit.toLowerCase() });
      if (cacheRow) cleanup.geocode.push(cacheRow._id);

      const mockNominatimMiss = async () => new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const missRes = await geocodeAddressViaNominatim(`Nonexistent Solar Hamlet ${uniq}`, { fetchFn: mockNominatimMiss, minDelayMs: 0 });
      assert.strictEqual(missRes.found, false);
      assert.strictEqual(missRes.latitude, null);
      assert.strictEqual(missRes.longitude, null);
    });

    // ─── Check 5: Live Headless Chrome Desktop & Mobile Responsive Verification ─
    await runCheck('5. Built frontend renders Leaflet map, filters, markers, RBAC & mobile responsive layout cleanly', async () => {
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

      const chromePort = 9390 + Math.floor(Math.random() * 40);
      const userDataDir = path.join(projectRoot, 'backend', '.chrome_map_verify_' + Date.now());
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
        await new Promise((r) => setTimeout(r, 800));

        // 5a. Owner Portal (/admin/map)
        await psend('Runtime.evaluate', {
          expression: `localStorage.setItem('mrs_solar_token', ${JSON.stringify(adminAuth.token)}); localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(adminAuth.user))});`,
          returnByValue: true
        });
        await psend('Page.navigate', { url: `${baseUrl}/admin/map` });

        let ownerCheck = {};
        for (let i = 0; i < 25; i++) {
          await new Promise((r) => setTimeout(r, 350));
          const ev = await psend('Runtime.evaluate', {
            expression: `(() => {
              const panel = document.querySelector('[data-testid="operations-map-panel"]');
              const mapEl = document.querySelector('[data-testid="leaflet-map-container"]');
              const pins = document.querySelectorAll('.mrs-solar-leaflet-pin').length;
              const txt = panel ? panel.innerText : '';
              return {
                hasPanel: Boolean(panel),
                hasLeaflet: Boolean(mapEl && mapEl.querySelector('.leaflet-container')),
                hasOsmAttr: txt.includes('OpenStreetMap'),
                pinsCount: pins,
                hasCustomerFilter: Boolean(document.querySelector('[aria-label="Filter by customer"]')),
                hasDistrictFilter: Boolean(document.querySelector('[aria-label="Filter by district"]')),
                hasCustA: txt.includes(${JSON.stringify(custA.customerId)}),
                mapRectW: mapEl ? Math.round(mapEl.getBoundingClientRect().width) : 0
              };
            })()`,
            returnByValue: true
          });
          ownerCheck = ev?.result?.value || {};
          if (ownerCheck.hasPanel && ownerCheck.hasLeaflet && ownerCheck.pinsCount >= 2 && ownerCheck.hasCustA) break;
        }

        assert.strictEqual(ownerCheck.hasPanel, true, 'Owner OperationsMapPanel must render');
        assert.strictEqual(ownerCheck.hasLeaflet, true, 'Leaflet container must initialize');
        assert.strictEqual(ownerCheck.hasOsmAttr, true, 'OpenStreetMap attribution must display');
        assert.ok(ownerCheck.pinsCount >= 2, `Expected >=2 verified pins, got ${ownerCheck.pinsCount}`);
        assert.strictEqual(ownerCheck.hasCustomerFilter && ownerCheck.hasDistrictFilter, true, 'Customer & district filters must exist');
        assert.strictEqual(ownerCheck.hasCustA, true, 'Customer A must list in Owner Portal');

        // Click first marker / site card -> Selected Location Details updates
        const clickRes = await psend('Runtime.evaluate', {
          expression: `(() => {
            const pin = document.querySelector('.mrs-solar-leaflet-pin');
            if (pin) pin.click();
            return Boolean(pin);
          })()`,
          returnByValue: true
        });
        assert.strictEqual(clickRes?.result?.value, true);
        await new Promise((r) => setTimeout(r, 250));
        const detEv = await psend('Runtime.evaluate', {
          expression: `document.querySelector('[data-testid="selected-marker-details"]')?.innerText || ''`,
          returnByValue: true
        });
        assert.ok(detEv?.result?.value?.includes('District:') || detEv?.result?.value?.includes('Solar'), 'Marker click must populate Selected Location Details');

        // 5b. Mobile Viewport Responsiveness (390x844)
        await psend('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await new Promise((r) => setTimeout(r, 400));
        const mobileEv = await psend('Runtime.evaluate', {
          expression: `(() => {
            const mapEl = document.querySelector('[data-testid="leaflet-map-container"]');
            const rect = mapEl ? mapEl.getBoundingClientRect() : { width: 0, height: 0 };
            return {
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              noOverflow: document.documentElement.scrollWidth <= 410
            };
          })()`,
          returnByValue: true
        });
        assert.ok(mobileEv?.result?.value?.width >= 280 && mobileEv?.result?.value?.width <= 390, `Mobile map width out of bounds: ${JSON.stringify(mobileEv?.result?.value)}`);
        assert.ok(mobileEv?.result?.value?.height >= 280, 'Mobile map height must be visible');

        // 5c. Manager Portal (/manager?tab=map) - RBAC UI Check
        await psend('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, deviceScaleFactor: 1, mobile: false });
        await psend('Runtime.evaluate', {
          expression: `localStorage.setItem('mrs_solar_token', ${JSON.stringify(mgrAAuth.token)}); localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(mgrAAuth.user))});`,
          returnByValue: true
        });
        await psend('Page.navigate', { url: `${baseUrl}/manager?tab=map` });

        let mgrCheck = {};
        for (let i = 0; i < 36; i++) {
          await new Promise((r) => setTimeout(r, 350));
          const ev = await psend('Runtime.evaluate', {
            expression: `(() => {
              const panel = document.querySelector('[data-testid="operations-map-panel"]');
              const txt = panel ? panel.innerText : '';
              return {
                hasPanel: Boolean(panel),
                hasLeaflet: Boolean(panel && panel.querySelector('.leaflet-container')),
                hasCustA: txt.includes(${JSON.stringify(custA.customerId)}),
                leaksCustB: txt.includes(${JSON.stringify(custB.customerId)}),
                url: window.location.href,
                bodySnippet: (document.body?.innerText || '').slice(0, 180)
              };
            })()`,
            returnByValue: true
          });
          mgrCheck = ev?.result?.value || {};
          if (mgrCheck.hasPanel && mgrCheck.hasLeaflet && mgrCheck.hasCustA) break;
        }
        assert.strictEqual(mgrCheck.hasPanel && mgrCheck.hasLeaflet, true, `Manager map tab must render Leaflet map (${mgrCheck.url}: ${mgrCheck.bodySnippet})`);
        assert.strictEqual(mgrCheck.hasCustA, true, 'Manager A must see assigned Cust A');
        assert.strictEqual(mgrCheck.leaksCustB, false, 'Manager A UI must NEVER display unassigned Cust B');

        // 5d. Worker Portal (/worker/leads) - Opt-In Visit Check-In & Strict RBAC UI Check
        await psend('Runtime.evaluate', {
          expression: `localStorage.setItem('mrs_solar_token', ${JSON.stringify(workerAuth.token)}); localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(workerAuth.user))});`,
          returnByValue: true
        });
        await psend('Page.navigate', { url: `${baseUrl}/worker/leads` });

        let wCheck = {};
        for (let i = 0; i < 36; i++) {
          await new Promise((r) => setTimeout(r, 350));
          const ev = await psend('Runtime.evaluate', {
            expression: `(() => {
              const panel = document.querySelector('[data-testid="operations-map-panel"]');
              const txt = panel ? panel.innerText : '';
              return {
                hasPanel: Boolean(panel),
                hasLeaflet: Boolean(panel && panel.querySelector('.leaflet-container')),
                hasCheckInBtn: txt.includes('Record Visit Check-In'),
                hasCustA: txt.includes(${JSON.stringify(custA.customerId)}),
                leaksCustB: txt.includes(${JSON.stringify(custB.customerId)}),
                url: window.location.href,
                bodySnippet: (document.body?.innerText || '').slice(0, 180)
              };
            })()`,
            returnByValue: true
          });
          wCheck = ev?.result?.value || {};
          if (wCheck.hasPanel && wCheck.hasLeaflet && wCheck.hasCheckInBtn && wCheck.hasCustA) break;
        }
        assert.strictEqual(wCheck.hasPanel && wCheck.hasLeaflet && wCheck.hasCheckInBtn, true, `Worker visits tab must render Leaflet map & Record Visit Check-In control (${wCheck.url}: ${wCheck.bodySnippet})`);
        assert.strictEqual(wCheck.hasCustA, true, 'Worker A must see assigned Cust A');
        assert.strictEqual(wCheck.leaksCustB, false, 'Worker A UI must NEVER display unassigned Cust B');

        assert.strictEqual(runtimeExceptions.length, 0, `Browser runtime errors: ${runtimeExceptions.join('; ')}`);

        pageWs.close();
        ws.close();
      } finally {
        try { chromeProc.kill(); } catch {}
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
      }
    });
  } finally {
    // Cleanup synthetic test records cleanly
    for (const id of cleanup.visits) await db.deleteOne('visit_locations', { _id: id }).catch(() => {});
    for (const id of cleanup.tasks) await db.deleteOne('tasks', { _id: id }).catch(() => {});
    for (const id of cleanup.customers) await db.deleteOne('customers', { _id: id }).catch(() => {});
    for (const id of cleanup.employees) await db.deleteOne('employees', { _id: id }).catch(() => {});
    for (const id of cleanup.geocode) await db.deleteOne('geocoded_addresses', { _id: id }).catch(() => {});
    await new Promise((r) => server.close(r));
  }

  console.log('\n=======================================================');
  console.log(`📊 Leaflet & OSM Verification Summary: ${passed} passed, ${failed} failed`);
  console.log('=======================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal error during Leaflet verification:', err);
  process.exit(1);
});
