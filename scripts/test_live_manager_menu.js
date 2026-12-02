import { spawn } from 'child_process';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9336;
const chromeProc = spawn(chromePath, ['--headless=new', '--remote-debugging-port=' + port, 'about:blank'], { stdio: 'ignore' });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function run() {
  try {
    await sleep(1500);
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

    const target = await send('Target.createTarget', { url: 'https://mrs-solar-yj6e.vercel.app/login' });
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

    await sendTab('Runtime.enable');
    await sendTab('Page.enable');

    console.log('Waiting for login page...');
    await sleep(3500);

    console.log('Clicking Manager Demo login...');
    await sendTab('Runtime.evaluate', {
      expression: `
        (async () => {
          const btns = Array.from(document.querySelectorAll('button'));
          const managerBtn = btns.find(b => b.innerText.includes('Manager') || b.innerText.includes('Team Portal'));
          if (managerBtn) managerBtn.click();
        })()
      `,
      awaitPromise: true
    });

    await sleep(4000);

    const sidebarItemsRes = await sendTab('Runtime.evaluate', {
      expression: `
        Array.from(document.querySelectorAll('aside nav a')).map(a => a.innerText.trim())
      `,
      returnByValue: true
    });

    console.log('=== LIVE MANAGER SIDEBAR ITEMS ===');
    const items = sidebarItemsRes.result?.value || [];
    items.forEach((item, i) => console.log(` ${i + 1}. ${item}`));

    const hasAddCustomer = items.some(t => t.toLowerCase().includes('add customer') || t.includes('புதிய வாடிக்கையாளர்'));
    const hasAddWorker = items.some(t => t.toLowerCase().includes('add worker') || t.includes('புதிய பணியாளர்'));
    const hasCustomerMgmt = items.some(t => t.toLowerCase().includes('customer management') || t.includes('வாடிக்கையாளர் மேலாண்மை'));
    const hasWorkerMgmt = items.some(t => t.toLowerCase().includes('worker management') || t.includes('பணியாளர் மேலாண்மை'));

    console.log('\n--- VERIFICATION CHECKS ---');
    console.log('Customer Management Present:', hasCustomerMgmt);
    console.log('Worker Management Present:', hasWorkerMgmt);
    console.log('Redundant Add Customer Item Present:', hasAddCustomer);
    console.log('Redundant Add Worker Item Present:', hasAddWorker);

    if (!hasAddCustomer && !hasAddWorker && hasCustomerMgmt && hasWorkerMgmt) {
      console.log('\n>>> VERIFICATION SUCCESS: Navigation deduplication is active and working correctly on production! <<<');
    } else {
      console.log('\n>>> Verification warning: check items above. <<<');
    }

    chromeProc.kill();
    process.exit(0);
  } catch (err) {
    console.error('Test error:', err);
    chromeProc.kill();
    process.exit(1);
  }
}

run();
