import { spawn } from 'child_process';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9337;
const chromeProc = spawn(chromePath, ['--headless=new', '--remote-debugging-port=' + port, 'about:blank'], { stdio: 'ignore' });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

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

    tabWs.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = msg.params.args.map(a => a.value || a.description || JSON.stringify(a)).join(' ');
        if (msg.params.type === 'error') console.log('[BROWSER ERROR]:', text);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        console.error('[UNCAUGHT EXCEPTION]:', JSON.stringify(msg.params.exceptionDetails, null, 2));
      }
    };

    await sendTab('Runtime.enable');
    await sendTab('Page.enable');

    console.log('Waiting for login page...');
    await sleep(4000);

    console.log('Clicking Customer Demo login...');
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

    await sleep(5000);

    const currentUrl = await sendTab('Runtime.evaluate', { expression: 'window.location.href' });
    console.log('Current URL after customer login:', currentUrl.result?.value);

    // Check page text for user friendly sections
    const pageCheck = await sendTab('Runtime.evaluate', {
      expression: `
        ({
          hasQuickGuide: document.body.innerText.includes('Quick Start Guide') || document.body.innerText.includes('எளிய வழிகாட்டி'),
          hasQuickActions: document.body.innerText.includes('Quick Actions') || document.body.innerText.includes('விரைவுச் சேவைகள்'),
          hasSupportHub: document.body.innerText.includes('Customer Care') || document.body.innerText.includes('வாடிக்கையாளர் உதவி'),
          hasRecoveryError: document.body.innerText.includes('MRS SOLAR Portal Recovery')
        })
      `,
      returnByValue: true
    });

    console.log('\n--- CUSTOMER DASHBOARD VERIFICATION ---');
    console.log('Quick Start Guide Present:', pageCheck.result?.value?.hasQuickGuide);
    console.log('Quick Actions 1-Click Hub Present:', pageCheck.result?.value?.hasQuickActions);
    console.log('Dedicated Support Hub Present:', pageCheck.result?.value?.hasSupportHub);
    console.log('Any Recovery / View Error:', pageCheck.result?.value?.hasRecoveryError);

    chromeProc.kill();
    process.exit(0);
  } catch (err) {
    console.error('Test error:', err);
    chromeProc.kill();
    process.exit(1);
  }
}

run();
