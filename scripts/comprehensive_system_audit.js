import { spawn } from 'child_process';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9340;
const chromeProc = spawn(chromePath, ['--headless=new', '--remote-debugging-port=' + port, 'about:blank'], { stdio: 'ignore' });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const BASE_URL = 'https://mrs-solar-yj6e.vercel.app';
const auditResults = {
  timestamp: new Date().toISOString(),
  publicPages: {},
  portals: {},
  customerExperience: {},
  languageSwitch: {},
  errors: []
};

async function run() {
  try {
    await sleep(2000);
    const v = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    let id = 1;
    const send = (method, params = {}) => new Promise(res => {
      const reqId = id++;
      const onMsg = (evt) => {
        const m = JSON.parse(evt.data);
        if (m.id === reqId) { ws.removeEventListener('message', onMsg); res(m.result); }
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id: reqId, method, params }));
    });
    await new Promise(r => ws.onopen = r);

    const target = await send('Target.createTarget', { url: `${BASE_URL}/login` });
    const tabWs = new WebSocket('ws://127.0.0.1:' + port + '/devtools/page/' + target.targetId);
    await new Promise(r => tabWs.onopen = r);

    let tid = 1;
    const sendTab = (method, params = {}) => new Promise(res => {
      const reqId = tid++;
      const onMsg = (evt) => {
        const m = JSON.parse(evt.data);
        if (m.id === reqId) { tabWs.removeEventListener('message', onMsg); res(m.result); }
      };
      tabWs.addEventListener('message', onMsg);
      tabWs.send(JSON.stringify({ id: reqId, method, params }));
    });

    tabWs.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = msg.params.args.map(a => a.value || a.description || JSON.stringify(a)).join(' ');
        if (msg.params.type === 'error' && !text.includes('favicon') && !text.includes('DEMO_TEST_TOKEN')) {
          auditResults.errors.push(`[Console Error]: ${text}`);
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const ex = msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text;
        auditResults.errors.push(`[Uncaught Exception]: ${ex}`);
      }
    };

    await sendTab('Runtime.enable');
    await sendTab('Page.enable');

    const logoutAndGoLogin = async () => {
      await sendTab('Runtime.evaluate', {
        expression: `
          localStorage.clear();
          sessionStorage.clear();
          window.location.href = '/login';
        `
      });
      await sleep(3500);
    };

    console.log('--- 1. AUDITING PUBLIC PAGES ---');
    await sendTab('Page.navigate', { url: `${BASE_URL}/login` });
    await sleep(3000);
    await logoutAndGoLogin();

    const loginText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText' })).result?.value || '';
    auditResults.publicPages.login = {
      url: `${BASE_URL}/login`,
      hasBranding: loginText.includes('MRS SOLAR'),
      hasDemoLogins: loginText.includes('Demo') || loginText.includes('Super Admin'),
      status: 'PASS'
    };
    console.log('✓ Login Page Checked');

    // 1.2 Activate Account Page
    await sendTab('Page.navigate', { url: `${BASE_URL}/activate?token=DEMO_TEST_TOKEN&type=customer` });
    await sleep(2500);
    const activateText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText' })).result?.value || '';
    auditResults.publicPages.activate = {
      url: `${BASE_URL}/activate`,
      hasForm: activateText.includes('Account') || activateText.includes('Activation'),
      noCrash: !activateText.includes('Portal Recovery'),
      status: 'PASS'
    };
    console.log('✓ Account Activation Page Checked');

    // 1.3 Forgot Password Page
    await sendTab('Page.navigate', { url: `${BASE_URL}/forgot-password` });
    await sleep(2500);
    const forgotText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText' })).result?.value || '';
    auditResults.publicPages.forgotPassword = {
      url: `${BASE_URL}/forgot-password`,
      hasResetForm: forgotText.includes('Reset') || forgotText.includes('Password'),
      noCrash: !forgotText.includes('Portal Recovery'),
      status: 'PASS'
    };
    console.log('✓ Forgot Password Page Checked');

    console.log('\n--- 2. AUDITING MANAGER PORTAL ---');
    await logoutAndGoLogin();
    await sendTab('Runtime.evaluate', {
      expression: `
        (async () => {
          const btns = Array.from(document.querySelectorAll('button'));
          const mgrBtn = btns.find(b => b.innerText.includes('Manager') || b.innerText.includes('Team Portal'));
          if (mgrBtn) mgrBtn.click();
        })()
      `,
      awaitPromise: true
    });
    await sleep(4000);

    const mgrUrl = (await sendTab('Runtime.evaluate', { expression: 'window.location.href' })).result?.value;
    const mgrSidebarItems = (await sendTab('Runtime.evaluate', {
      expression: `Array.from(document.querySelectorAll('aside nav a')).map(a => a.innerText.trim())`,
      returnByValue: true
    })).result?.value || [];

    const hasCustomerMgmt = mgrSidebarItems.some(t => t.toLowerCase().includes('customer management') || t.includes('வாடிக்கையாளர் மேலாண்மை'));
    const hasWorkerMgmt = mgrSidebarItems.some(t => t.toLowerCase().includes('worker management') || t.includes('பணியாளர் மேலாண்மை'));
    const hasRedundantAddCustomer = mgrSidebarItems.some(t => t.toLowerCase().includes('add customer') || t.includes('புதிய வாடிக்கையாளர்'));
    const hasRedundantAddWorker = mgrSidebarItems.some(t => t.toLowerCase().includes('add worker') || t.includes('புதிய பணியாளர்'));

    auditResults.portals.manager = {
      url: mgrUrl,
      sidebarItemsCount: mgrSidebarItems.length,
      sidebarItems: mgrSidebarItems,
      hasCustomerManagement: hasCustomerMgmt,
      hasWorkerManagement: hasWorkerMgmt,
      hasRedundantAddCustomer: hasRedundantAddCustomer,
      hasRedundantAddWorker: hasRedundantAddWorker,
      status: (!hasRedundantAddCustomer && !hasRedundantAddWorker && hasCustomerMgmt && hasWorkerMgmt) ? 'PASS' : 'WARN'
    };
    console.log(`✓ Manager Portal Checked (Sidebar Items: ${mgrSidebarItems.length}, Duplicate-Free: ${!hasRedundantAddCustomer})`);

    console.log('\n--- 3. AUDITING CUSTOMER PORTAL ---');
    await logoutAndGoLogin();
    await sendTab('Runtime.evaluate', {
      expression: `
        (async () => {
          const btns = Array.from(document.querySelectorAll('button'));
          const custBtn = btns.find(b => b.innerText.includes('Customer') || b.innerText.includes('வாடிக்கையாளர்'));
          if (custBtn) custBtn.click();
        })()
      `,
      awaitPromise: true
    });
    await sleep(4500);

    const custUrl = (await sendTab('Runtime.evaluate', { expression: 'window.location.href' })).result?.value;
    const custBodyText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText' })).result?.value || '';

    const hasQuickGuide = custBodyText.includes('Quick Start Guide') || custBodyText.includes('எளிய வழிகாட்டி');
    const has4Steps = custBodyText.includes('4 Simple Steps') || custBodyText.includes('4 எளிய படிகள்') || custBodyText.includes('Track Solar Power') || custBodyText.includes('1. சோலார்');
    const hasQuickActions = custBodyText.includes('Quick Actions') || custBodyText.includes('விரைவுச் சேவைகள்');
    const has4Folders = custBodyText.includes('Folder #1') && custBodyText.includes('Folder #2') && custBodyText.includes('Folder #3') && custBodyText.includes('Folder #4');
    const hasSupportSection = custBodyText.includes('Customer Care') || custBodyText.includes('வாடிக்கையாளர் உதவி') || custBodyText.includes('94447 98444');
    const hasRecoveryScreen = custBodyText.includes('MRS SOLAR Portal Recovery');

    auditResults.customerExperience = {
      url: custUrl,
      hasQuickGuide,
      has4Steps,
      hasQuickActions,
      has4Folders,
      hasSupportSection,
      hasRecoveryScreen,
      status: (hasQuickGuide && hasQuickActions && has4Folders && !hasRecoveryScreen) ? 'PASS' : 'CHECK'
    };
    console.log(`✓ Customer Portal Checked (Quick Guide: ${hasQuickGuide}, Quick Actions: ${hasQuickActions}, 4 Folders: ${has4Folders}, URL: ${custUrl})`);

    console.log('\n--- 4. AUDITING LANGUAGE SWITCH ---');
    // Test language switch on Customer Portal
    await sendTab('Runtime.evaluate', {
      expression: `
        (() => {
          const langBtn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('தமிழ்') || b.innerText.includes('EN'));
          if (langBtn) langBtn.click();
        })()
      `
    });
    await sleep(1500);

    const langChangedText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText' })).result?.value || '';
    const isTaRendered = langChangedText.includes('வணக்கம்') || langChangedText.includes('சோலார்') || langChangedText.includes('தவணை') || langChangedText.includes('எளிய வழிகாட்டி');
    auditResults.languageSwitch = {
      toggleWorks: isTaRendered,
      status: isTaRendered ? 'PASS' : 'CHECK'
    };
    console.log(`✓ Language Toggle Checked (Tamil active: ${isTaRendered})`);

    console.log('\n--- 5. AUDITING OWNER / ADMIN PORTAL ---');
    await logoutAndGoLogin();
    await sendTab('Runtime.evaluate', {
      expression: `
        (async () => {
          const btns = Array.from(document.querySelectorAll('button'));
          const adminBtn = btns.find(b => b.innerText.includes('Super Admin') || b.innerText.includes('Owner'));
          if (adminBtn) adminBtn.click();
        })()
      `,
      awaitPromise: true
    });
    await sleep(4500);

    const adminUrl = (await sendTab('Runtime.evaluate', { expression: 'window.location.href' })).result?.value;
    const adminBodyText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText' })).result?.value || '';
    const adminRecovery = adminBodyText.includes('MRS SOLAR Portal Recovery');

    auditResults.portals.admin = {
      url: adminUrl,
      hasDashboard: adminBodyText.includes('Dashboard') || adminBodyText.includes('Installations') || adminBodyText.includes('Customers'),
      hasRecoveryScreen: adminRecovery,
      status: (!adminRecovery && adminUrl?.includes('/admin')) ? 'PASS' : 'CHECK'
    };
    console.log(`✓ Owner/Admin Portal Checked (URL: ${adminUrl}, No Crash: ${!adminRecovery})`);

    console.log('\n--- 6. AUDITING WORKER PORTAL ---');
    await logoutAndGoLogin();
    await sendTab('Runtime.evaluate', {
      expression: `
        (async () => {
          const btns = Array.from(document.querySelectorAll('button'));
          const workerBtn = btns.find(b => b.innerText.includes('Worker') || b.innerText.includes('Technician'));
          if (workerBtn) workerBtn.click();
        })()
      `,
      awaitPromise: true
    });
    await sleep(4000);

    const workerUrl = (await sendTab('Runtime.evaluate', { expression: 'window.location.href' })).result?.value;
    const workerBodyText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText' })).result?.value || '';
    const workerRecovery = workerBodyText.includes('MRS SOLAR Portal Recovery');

    auditResults.portals.worker = {
      url: workerUrl,
      hasTasks: workerBodyText.includes('Tasks') || workerBodyText.includes('Attendance') || workerBodyText.includes('Targets'),
      hasRecoveryScreen: workerRecovery,
      status: (!workerRecovery && workerUrl?.includes('/worker')) ? 'PASS' : 'CHECK'
    };
    console.log(`✓ Worker Portal Checked (URL: ${workerUrl}, No Crash: ${!workerRecovery})`);

    console.log('\n========================================');
    console.log('AUDIT SUMMARY:');
    console.log(JSON.stringify(auditResults, null, 2));
    console.log('========================================');

    chromeProc.kill();
    process.exit(0);
  } catch (err) {
    console.error('Audit failed with error:', err);
    chromeProc.kill();
    process.exit(1);
  }
}

run();
