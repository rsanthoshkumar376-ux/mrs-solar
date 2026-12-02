import { spawn } from 'child_process';
import app from '../backend/app.js';

const PORT = 5997;
const CHROME_PORT = 9345;
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function run() {
  console.log('================================================================');
  console.log('   SOLAR CLOUD IN REFERRAL PORTAL - LIVE BROWSER UI CHECK       ');
  console.log('================================================================\n');

  const server = app.listen(PORT);
  const chromeProc = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    `--remote-debugging-port=${CHROME_PORT}`,
    'about:blank'
  ], { stdio: 'ignore' });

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

  try {
    // Wait until backend server & DB are warm
    for (let i = 0; i < 30; i++) {
      try {
        const h = await fetch(`http://127.0.0.1:${PORT}/api/version`);
        if (h.ok) break;
      } catch {}
      await sleep(500);
    }
    await sleep(1000);
    const v = await (await fetch(`http://127.0.0.1:${CHROME_PORT}/json/version`)).json();
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    let cid = 1;
    const send = (method, params = {}) => new Promise(res => {
      const id = cid++;
      const handler = (evt) => {
        const m = JSON.parse(evt.data);
        if (m.id === id) { ws.removeEventListener('message', handler); res(m.result); }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id, method, params }));
    });
    await new Promise(r => ws.onopen = r);

    const target = await send('Target.createTarget', { url: `http://127.0.0.1:${PORT}/referral` });
    const page = new WebSocket(`ws://127.0.0.1:${CHROME_PORT}/devtools/page/${target.targetId}`);
    await new Promise(r => page.onopen = r);
    let pid = 1;
    const psend = (method, params = {}) => new Promise(res => {
      const id = pid++;
      const handler = (evt) => {
        const m = JSON.parse(evt.data);
        if (m.id === id) { page.removeEventListener('message', handler); res(m.result); }
      };
      page.addEventListener('message', handler);
      page.send(JSON.stringify({ id, method, params }));
    });

    const consoleErrors = [];
    page.addEventListener('message', (evt) => {
      const m = JSON.parse(evt.data);
      if (m.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(JSON.stringify(m.params?.exceptionDetails || {}));
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
        consoleErrors.push(m.params?.args?.map(a => a.value || a.description).join(' '));
      }
    });

    await psend('Page.enable');
    await psend('Runtime.enable');
    await psend('Log.enable');

    // Poll until React SPA renders #solar-cloud
    for (let i = 0; i < 25; i++) {
      await sleep(400);
      const mounted = await psend('Runtime.evaluate', {
        expression: `Boolean(document.getElementById('solar-cloud'))`,
        returnByValue: true
      });
      if (mounted?.result?.value) break;
    }

    const debugDom = await psend('Runtime.evaluate', {
      expression: `({ url: window.location.href, title: document.title, len: document.body.innerText.length, snippet: document.body.innerText.slice(0, 300), htmlLen: document.body.innerHTML.length })`,
      returnByValue: true
    });
    console.log('Debug Page:', debugDom?.result?.value);
    if (consoleErrors.length) console.log('Console errors:', consoleErrors);

    // 1. Check Unauthenticated Referral Portal UI
    const guestState = await psend('Runtime.evaluate', {
      expression: `({
        hasSolarCloudNav: document.body.innerText.includes('Solar Cloud'),
        hasSolarCloudSection: Boolean(document.getElementById('solar-cloud')),
        hasSignInGate: document.body.innerText.includes('Sign In to Access Your Private Solar Cloud'),
        hasReferralCalc: Boolean(document.getElementById('calculator')),
        leaksCustomerName: document.body.innerText.includes('SOL-1001') || document.body.innerText.includes('deepi')
      })`,
      returnByValue: true
    });
    const g = guestState?.result?.value || {};
    assert(g.hasSolarCloudNav, 'Solar Cloud navigation button renders in Referral Portal');
    assert(g.hasSolarCloudSection, 'Dedicated #solar-cloud section renders inside Referral Portal');
    assert(g.hasSignInGate, 'Unauthenticated user sees private Solar Cloud sign-in gate');
    assert(g.hasReferralCalc, 'Existing Referral Portal calculator section preserved intact');
    assert(!g.leaksCustomerName, 'Zero customer names/IDs exposed on unauthenticated Referral Portal');

    // 2. Test Inline Sign-In right inside Referral Portal Solar Cloud section as Customer SOL-1001
    await psend('Runtime.evaluate', {
      expression: `(() => {
        const sc = document.getElementById('solar-cloud');
        const inputs = sc.querySelectorAll('input');
        const setVal = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(inputs[0], 'deepi');
        setVal(inputs[1], 'customer123');
        const form = sc.querySelector('form');
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      })()`
    });
    // Wait until customer Solar Cloud dashboard finishes loading from DB
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      const ready = await psend('Runtime.evaluate', {
        expression: `(document.getElementById('solar-cloud')?.textContent || '').includes('Daily (14D)')`,
        returnByValue: true
      });
      if (ready?.result?.value) break;
    }

    const authedState = await psend('Runtime.evaluate', {
      expression: `(() => {
        const sc = document.getElementById('solar-cloud');
        const txt = (sc?.innerText || '').toLowerCase();
        const raw = sc?.textContent || '';
        return {
          hasTotalGen: txt.includes('total solar energy generated'),
          hasTodayGen: txt.includes("today's solar generation"),
          hasMonthlyGen: txt.includes('monthly solar generation'),
          hasGridExport: txt.includes('total eb grid export'),
          hasSavings: txt.includes('estimated electricity savings'),
          hasPerf: txt.includes('solar system performance'),
          hasCharts: raw.includes('Daily (14D)') && raw.includes('Monthly (12M)') && raw.includes('Yearly'),
          hasHistory: raw.includes('Solar Generation History'),
          hasSyncTime: raw.includes('Latest Sync Time'),
          hasAndroidSync: raw.includes('Android & Web Cloud'),
          hasAiAnalytics: raw.includes('AI Solar Analytics') && raw.includes('Unusual Generation Drop Alerts') && raw.includes('Automated Monthly Solar Report'),
          hasCustomerScope: raw.includes('SOL-1001'),
          exposesOtherCustomer: raw.includes('SOL-1002')
        };
      })()`,
      returnByValue: true
    });
    const a = authedState?.result?.value || {};
    assert(a.hasTotalGen && a.hasTodayGen && a.hasMonthlyGen && a.hasGridExport && a.hasSavings && a.hasPerf, 'All 6 Solar Cloud KPI cards rendered for authenticated customer');
    assert(a.hasCharts, 'Daily, Monthly, and Yearly interactive chart tabs rendered');
    assert(a.hasHistory, 'Solar Generation History table rendered');
    assert(a.hasSyncTime && a.hasAndroidSync, 'Latest Sync Time & Web/Android sync status displayed');
    assert(a.hasAiAnalytics, 'AI Predictions, Drop Alerts & Automated Monthly Report rendered');
    assert(a.hasCustomerScope && !a.exposesOtherCustomer, 'Customer sees only own SOL-1001 account and zero other customers');

    // 3. Test Mobile/Android viewport horizontal fit (390x844)
    await psend('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true
    });
    await sleep(600);
    const mobileFit = await psend('Runtime.evaluate', {
      expression: `({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`,
      returnByValue: true
    });
    const mf = mobileFit?.result?.value || {};
    assert(mf.sw <= mf.iw + 2, `Mobile 390px layout fits without horizontal overflow (scrollWidth=${mf.sw}, innerWidth=${mf.iw})`);

    // 4. Test Sign Out + Admin Referral-Linked Monitor inside Referral Portal
    await psend('Runtime.evaluate', {
      expression: `(() => {
        const sc = document.getElementById('solar-cloud');
        const signOutBtn = Array.from(sc.querySelectorAll('button')).find(b => b.textContent.includes('Sign Out'));
        if (signOutBtn) signOutBtn.click();
      })()`
    });
    await sleep(1000);
    await psend('Runtime.evaluate', {
      expression: `(() => {
        const sc = document.getElementById('solar-cloud');
        const inputs = sc.querySelectorAll('input');
        const setVal = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(inputs[0], 'MRSassociates');
        setVal(inputs[1], '2332');
        sc.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      })()`
    });
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      const readyAdm = await psend('Runtime.evaluate', {
        expression: `(document.getElementById('solar-cloud')?.textContent || '').includes('Referral-Linked & Customer Solar Cloud Monitor')`,
        returnByValue: true
      });
      if (readyAdm?.result?.value) break;
    }
    const adminUi = await psend('Runtime.evaluate', {
      expression: `(() => {
        const raw = document.getElementById('solar-cloud')?.textContent || '';
        return {
          hasAdminFleet: raw.includes('Referral-Linked & Customer Solar Cloud Monitor'),
          hasReferralFilter: raw.includes('Referral-Linked ('),
          seesSites: raw.includes('SOL-1001') && raw.includes('SOL-1002')
        };
      })()`,
      returnByValue: true
    });
    const adm = adminUi?.result?.value || {};
    assert(adm.hasAdminFleet && adm.hasReferralFilter && adm.seesSites, 'Admin sees Referral-Linked & Customer Fleet Monitor inside Referral Portal');
    assert(consoleErrors.length === 0, `Zero runtime JS exceptions in browser (${consoleErrors.length})`);

    console.log('\n================================================================');
    console.log(`   BROWSER UI CHECK RESULTS: ${passed} / ${total} PASSED`);
    console.log('================================================================');
  } catch (err) {
    console.error('Browser check error:', err);
  } finally {
    chromeProc.kill();
    server.close();
    process.exit(passed === total ? 0 : 1);
  }
}

run();
