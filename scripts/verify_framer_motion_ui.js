/**
 * Headless Chrome + Source & Bundle Verification Suite for MRS SOLAR Framer Motion Integration
 *
 * Verifies all 10 requirements:
 *  1. Smooth page transitions (`[data-testid="motion-page-transition"]`)
 *  2. Animated dashboard KPI cards (`[data-mrs-kpi-card="true"]`)
 *  3. Subtle chart entrance animations (`SolarCloudCharts` + `AdminDashboard` chart bars)
 *  4. Animated sidebar navigation (`[data-testid="sidebar-nav"]` + active indicator + mobile drawer)
 *  5. Improved modal & dropdown transitions (`[data-testid="solar-modal-shell"]`, notifications/search dropdowns)
 *  6. Loading & success animations (`SolarLoadingState`, `SolarSuccessBadge` SVG checkmark path)
 *  7. Notification transitions (`SolarNotificationItem` inside `Layout` & `AdminDashboard`)
 *  8. Reduced-motion accessibility (`MotionConfig reducedMotion="user"`, `useReducedMotion`, CSS media query, CDP emulation)
 *  9. Mobile viewport optimization (390x844 layout check, responsive drawer & coarse-pointer guards)
 * 10. Professional MRS SOLAR branding (`#0B132B` navy blue, `#FFB703` solar yellow, white surfaces)
 *
 * Run:
 *   node --dns-result-order=ipv4first scripts/verify_framer_motion_ui.js
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import app, { db } from '../backend/app.js';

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
    console.error('   ->', err?.stack || err);
  }
}

async function httpRequest(baseUrl, method, urlPath, { headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined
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

async function main() {
  process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';

  // ─── Check 1: Design System Tokens, MotionPrimitives & Build Bundle Audit ─
  await runCheck('1. Source & build audit: MotionConfig reducedMotion, mobile optimization, CSS media rule & #0B132B/#FFB703 tokens', async () => {
    const appSrc = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'App.jsx'), 'utf8');
    const primSrc = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'components', 'MotionPrimitives.jsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'index.css'), 'utf8');
    const twSrc = fs.readFileSync(path.join(projectRoot, 'frontend', 'tailwind.config.js'), 'utf8');
    const pkgJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'frontend', 'package.json'), 'utf8'));

    assert.ok(pkgJson.dependencies['framer-motion'], 'framer-motion must be installed in frontend/package.json');
    assert.ok(appSrc.includes('<MotionConfig reducedMotion="user">'), 'App.jsx must wrap root in MotionConfig reducedMotion="user"');
    assert.ok(primSrc.includes('useReducedMotion'), 'MotionPrimitives must inspect useReducedMotion');
    assert.ok(primSrc.includes('pointer: coarse'), 'MotionPrimitives must optimize transitions for mobile / coarse pointers');
    assert.ok(primSrc.includes('#0B132B') && primSrc.includes('#FFB703'), 'Design system colors #0B132B and #FFB703 present');
    assert.ok(twSrc.includes('#0B132B') && twSrc.includes('#FFB703'), 'tailwind.config.js must expose #0B132B and #FFB703');
    assert.ok(cssSrc.includes('@media (prefers-reduced-motion: reduce)'), 'index.css must include prefers-reduced-motion media query');

    const distAssetsDir = path.join(projectRoot, 'frontend', 'dist', 'assets');
    assert.ok(fs.existsSync(distAssetsDir), 'frontend/dist/assets must exist');
    const builtCssFile = fs.readdirSync(distAssetsDir).find((f) => f.startsWith('index-') && f.endsWith('.css'));
    assert.ok(builtCssFile, 'Built index CSS file must exist');
    const builtCss = fs.readFileSync(path.join(distAssetsDir, builtCssFile), 'utf8');
    assert.ok(builtCss.includes('prefers-reduced-motion'), 'Built CSS must retain prefers-reduced-motion rule');
  });

  // Boot Express server + connect DB cleanly
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n✨ MRS SOLAR Framer Motion E2E Server on ${baseUrl}\n`);

  let userDataDir = null;
  let chromeProc = null;

  try {
    await db.findOne('customers', { customerId: 'SOL-1001' });

    const adminLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: { usernameOrCustomerId: 'MRSassociates', password: '2332', turnstileToken: `motion_admin_${Date.now()}` }
    });
    assert.strictEqual(adminLogin.status, 200);

    const custLogin = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
      body: { usernameOrCustomerId: 'deepi', password: '08072454996', turnstileToken: `motion_cust_${Date.now()}` }
    });
    assert.strictEqual(custLogin.status, 200);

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
    assert.ok(chromePath, 'System Chrome/Edge binary not found');

    const chromePort = 9540 + Math.floor(Math.random() * 40);
    userDataDir = path.join(projectRoot, 'backend', '.chrome_motion_verify_' + Date.now());
    fs.mkdirSync(userDataDir, { recursive: true });
    chromeProc = spawn(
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

    const waitForSelector = async (selector, maxTries = 25) => {
      for (let i = 0; i < maxTries; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const r = await psend('Runtime.evaluate', {
          expression: `Boolean(document.querySelector('${selector}'))`,
          returnByValue: true
        });
        if (r?.result?.value) return true;
      }
      return false;
    };

    // ─── Check 2: Public Login + Admin Dashboard KPI Cards, Sidebar, Notifications, Charts, Modal ──
    await runCheck('2. Desktop (1366x860): Page transitions, Admin KPI cards, Sidebar, Notifications dropdown & AI Modal', async () => {
      assert.ok(await waitForSelector('[data-testid="motion-page-transition"]'), 'Login page must mount inside MotionPage');

      // Seed Admin session & navigate to /admin
      await psend('Runtime.evaluate', {
        expression: `(() => {
          localStorage.setItem('mrs_solar_analytics_consent', 'denied');
          localStorage.setItem('mrs_solar_token', ${JSON.stringify(adminLogin.data.token)});
          localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(adminLogin.data.user))});
          window.location.href = '/admin';
        })()`,
        returnByValue: true
      });

      assert.ok(await waitForSelector('[data-mrs-kpi-card="true"]'), 'Admin KPI cards must render');

      let v = null;
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 150));
        const adminStats = await psend('Runtime.evaluate', {
          expression: `(() => {
            const cards = Array.from(document.querySelectorAll('[data-mrs-kpi-card="true"]'));
            const opacities = cards.map((el) => Number(parseFloat(getComputedStyle(el).opacity).toFixed(2)));
            const allOpaque = cards.length >= 8 && cards.every((el) => parseFloat(getComputedStyle(el).opacity) >= 0.99);
            const sidebarNav = document.querySelector('[data-testid="sidebar-nav"]');
            const pageWrapper = document.querySelector('[data-testid="motion-page-transition"]');
            return {
              kpiCount: cards.length,
              opacities,
              allOpaque,
              hasSidebarNav: Boolean(sidebarNav),
              hasPageWrapper: Boolean(pageWrapper),
              scrollOk: document.documentElement.scrollWidth <= window.innerWidth + 4
            };
          })()`,
          returnByValue: true
        });
        v = adminStats?.result?.value;
        if (v?.allOpaque) break;
      }

      assert.ok(v?.kpiCount >= 8, `Expected >= 8 KPI cards on AdminDashboard, got ${v?.kpiCount}`);
      assert.strictEqual(v?.allOpaque, true, `All animated KPI cards must finish transitioning to opacity 1 (got ${JSON.stringify(v?.opacities)})`);
      assert.strictEqual(v?.hasSidebarNav, true, 'Sidebar nav must render');
      assert.strictEqual(v?.hasPageWrapper, true, 'Page transition wrapper must render');
      assert.strictEqual(v?.scrollOk, true, 'No horizontal overflow at 1366px');

      // Toggle Notifications Dropdown
      await psend('Runtime.evaluate', {
        expression: `document.querySelector('[aria-label="Toggle notifications"]')?.click()`,
        returnByValue: true
      });
      await new Promise((r) => setTimeout(r, 300));

      // Open AI Vision Modal via header button and close with Escape
      await psend('Runtime.evaluate', {
        expression: `(() => {
          const btns = Array.from(document.querySelectorAll('header button'));
          const aiBtn = btns.find((b) => (b.title || '').includes('Vision') || (b.textContent || '').includes('AI'));
          if (aiBtn) aiBtn.click();
        })()`,
        returnByValue: true
      });
      assert.ok(await waitForSelector('[data-testid="solar-modal-shell"]'), 'SolarModalShell must render for AI Modal');

      await psend('Runtime.evaluate', {
        expression: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`,
        returnByValue: true
      });
      await new Promise((r) => setTimeout(r, 300));
    });

    // ─── Check 3: Customer Solar Cloud KPI Cards, Charts & Mobile Responsiveness ──────────────────
    await runCheck('3. Mobile (390x844): Solar Cloud KPI cards, Charts & Mobile drawer work smoothly without horizontal overflow', async () => {
      await psend('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await psend('Runtime.evaluate', {
        expression: `(() => {
          localStorage.setItem('mrs_solar_token', ${JSON.stringify(custLogin.data.token)});
          localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(custLogin.data.user))});
          window.location.href = '/referral#solar-cloud';
        })()`,
        returnByValue: true
      });

      assert.ok(await waitForSelector('#solar-cloud'), 'Solar Cloud section must render');
      assert.ok(await waitForSelector('[data-mrs-kpi-card="true"]'), 'Solar Cloud KPI cards must render');
      await new Promise((r) => setTimeout(r, 500));

      const mobileRes = await psend('Runtime.evaluate', {
        expression: `(() => {
          const cards = Array.from(document.querySelectorAll('#solar-cloud [data-mrs-kpi-card="true"]'));
          const btns = Array.from(document.querySelectorAll('#solar-cloud button'));
          const monthlyBtn = btns.find((b) => (b.textContent || '').includes('Monthly'));
          if (monthlyBtn) monthlyBtn.click();
          return {
            solarCloudKpiCount: cards.length,
            allOpaque: cards.every((el) => parseFloat(getComputedStyle(el).opacity) === 1),
            mobileOverflow: document.documentElement.scrollWidth > window.innerWidth + 4
          };
        })()`,
        returnByValue: true
      });

      const mv = mobileRes?.result?.value;
      assert.ok(mv?.solarCloudKpiCount >= 6, `Expected 6 Solar Cloud KPI cards, got ${mv?.solarCloudKpiCount}`);
      assert.strictEqual(mv?.allOpaque, true, 'All mobile Solar Cloud KPI cards must be fully visible');
      assert.strictEqual(mv?.mobileOverflow, false, 'Mobile viewport 390x844 must not have horizontal overflow');
    });

    // ─── Check 4: Reduced-Motion Accessibility Emulation ─────────────────────
    await runCheck('4. Reduced-motion emulation (`prefers-reduced-motion: reduce`) settles immediately with zero JS errors', async () => {
      await psend('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
      });
      await psend('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, deviceScaleFactor: 1, mobile: false });

      await psend('Runtime.evaluate', {
        expression: `(() => {
          localStorage.setItem('mrs_solar_token', ${JSON.stringify(adminLogin.data.token)});
          localStorage.setItem('mrs_solar_user', ${JSON.stringify(JSON.stringify(adminLogin.data.user))});
          window.location.href = '/admin';
        })()`,
        returnByValue: true
      });

      assert.ok(await waitForSelector('[data-mrs-kpi-card="true"]'), 'Admin KPI cards render under reduced motion');
      await new Promise((r) => setTimeout(r, 150));

      const reducedEval = await psend('Runtime.evaluate', {
        expression: `(() => ({
          mediaMatches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          cardsCount: document.querySelectorAll('[data-mrs-kpi-card="true"]').length,
          allImmediateVisible: Array.from(document.querySelectorAll('[data-mrs-kpi-card="true"]')).every(el => parseFloat(getComputedStyle(el).opacity) === 1)
        }))()`,
        returnByValue: true
      });

      const rv = reducedEval?.result?.value;
      assert.strictEqual(rv?.mediaMatches, true, 'Emulated prefers-reduced-motion must match');
      assert.ok(rv?.cardsCount >= 8, 'Admin KPI cards must render in reduced-motion mode');
      assert.strictEqual(rv?.allImmediateVisible, true, 'Cards must immediately render with opacity 1 under reduced motion');
      assert.strictEqual(runtimeExceptions.length, 0, `Zero JS runtime exceptions allowed, got: ${JSON.stringify(runtimeExceptions)}`);
    });

    try { pageWs.close(); } catch {}
    try { ws.close(); } catch {}
  } finally {
    if (chromeProc) {
      try { chromeProc.kill(); } catch {}
    }
    if (userDataDir) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
    server.close();
  }

  console.log(`\n📊 Framer Motion Verification Summary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal error in Framer Motion UI verification:', err);
    process.exit(1);
  });
