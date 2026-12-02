import { spawn } from 'child_process';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9341;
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

    await sendTab('Runtime.enable');
    await sendTab('Page.enable');
    await sleep(3000);

    // Clear and login as customer
    await sendTab('Runtime.evaluate', {
      expression: `
        localStorage.clear();
        window.location.href = '/login';
      `
    });
    await sleep(3500);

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

    const innerText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText' })).result?.value || '';
    
    console.log('Includes "Quick Actions":', innerText.includes('Quick Actions'));
    console.log('Includes "Folder #1":', innerText.includes('Folder #1'));
    console.log('Includes "Folder #2":', innerText.includes('Folder #2'));
    console.log('Includes "Solar & Generation":', innerText.includes('Solar & Generation'));
    console.log('Includes "Payment Option":', innerText.includes('Payment Option'));
    console.log('Includes "PM Surya Ghar":', innerText.includes('PM Surya Ghar'));
    console.log('Includes "Documents":', innerText.includes('Documents'));

    if (!innerText.includes('Quick Actions')) {
      console.log('\nText around Quick Start Guide:');
      const idx = innerText.indexOf('Quick Start Guide');
      if (idx !== -1) {
        console.log(innerText.slice(idx, idx + 800));
      } else {
        console.log('Full innerText:\n', innerText.slice(0, 1500));
      }
    }

    chromeProc.kill();
    process.exit(0);
  } catch (err) {
    console.error(err);
    chromeProc.kill();
    process.exit(1);
  }
}

run();
