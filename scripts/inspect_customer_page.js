import { spawn } from 'child_process';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9338;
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
    await sleep(4000);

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

    const textRes = await sendTab('Runtime.evaluate', {
      expression: `document.body.innerText`
    });

    const fullText = textRes.result?.value || '';
    console.log('Sample text (first 1000 chars):\n', fullText.slice(0, 1000));
    console.log('\n--- KEYWORD SEARCHES ---');
    console.log('Includes "4 எளிய படிகள்":', fullText.includes('4 எளிய படிகள்'));
    console.log('Includes "1. சோலார் மின் உற்பத்தி":', fullText.includes('1. சோலார் மின் உற்பத்தி'));
    console.log('Includes "2. எளிய தவணை கட்டணம்":', fullText.includes('2. எளிய தவணை கட்டணம்'));
    console.log('Includes "3. ரூ.78,000 மத்திய மானியம்":', fullText.includes('3. ரூ.78,000 மத்திய மானியம்'));
    console.log('Includes "4. 25 வருட உத்தரவாதம் & பில்":', fullText.includes('4. 25 வருட உத்தரவாதம் & பில்'));
    console.log('Includes "விரைவுச் சேவைகள்":', fullText.includes('விரைவுச் சேவைகள்'));
    console.log('Includes "தவணை செலுத்த":', fullText.includes('தவணை செலுத்த'));
    console.log('Includes "எம்.ஆர்.எஸ் சோலார் வாடிக்கையாளர் உதவி மையம்":', fullText.includes('எம்.ஆர்.எஸ் சோலார் வாடிக்கையாளர் உதவி மையம்'));
    console.log('Includes "94447 98444":', fullText.includes('94447 98444'));

    chromeProc.kill();
    process.exit(0);
  } catch (e) {
    console.error(e);
    chromeProc.kill();
    process.exit(1);
  }
}

run();
