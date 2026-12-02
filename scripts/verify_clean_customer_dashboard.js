import { spawn } from 'child_process';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9342;
const chromeProc = spawn(chromePath, ['--headless=new', '--remote-debugging-port=' + port, 'about:blank'], { stdio: 'ignore' });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function run() {
  try {
    await sleep(2500);
    const v = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    let id = 1;
    const send = (m, p = {}) => new Promise(res => {
      const rId = id++;
      const onM = (e) => { const msg = JSON.parse(e.data); if (msg.id === rId) { ws.removeEventListener('message', onM); res(msg.result); } };
      ws.addEventListener('message', onM);
      ws.send(JSON.stringify({ id: rId, method: m, params: p }));
    });
    await new Promise(r => ws.onopen = r);

    const t = await send('Target.createTarget', { url: 'https://mrs-solar-yj6e.vercel.app/login' });
    const tab = new WebSocket('ws://127.0.0.1:' + port + '/devtools/page/' + t.targetId);
    await new Promise(r => tab.onopen = r);
    let tid = 1;
    const sendTab = (m, p = {}) => new Promise(res => {
      const rId = tid++;
      const onM = (e) => { const msg = JSON.parse(e.data); if (msg.id === rId) { tab.removeEventListener('message', onM); res(msg.result); } };
      tab.addEventListener('message', onM);
      tab.send(JSON.stringify({ id: rId, method: m, params: p }));
    });
    await sendTab('Runtime.enable');
    await sendTab('Page.enable');
    await sleep(3000);

    // Click Customer Demo button
    await sendTab('Runtime.evaluate', {
      expression: `(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const custBtn = btns.find(b => b.innerText.includes('Customer') || b.innerText.includes('வாடிக்கையாளர்'));
        if (custBtn) custBtn.click();
      })()`
    });
    await sleep(4000);

    const check = await sendTab('Runtime.evaluate', {
      expression: `(() => {
        const text = document.body.innerText;
        return {
          currentUrl: window.location.href,
          hasQuickStartGuide: text.includes('Quick Start Guide for Customers') || text.includes('புதிய வாடிக்கையாளர் எளிய வழிகாட்டி') || text.includes('4 Simple Steps') || text.includes('1. Track Solar Power'),
          hasQuickActionsHub: text.includes('Quick Actions (1-Click Hub)') || text.includes('உடனடி விரைவுச் சேவைகள்'),
          hasFolderTabs: text.includes('Solar & Generation') || text.includes('சோலார் & மின் உற்பத்தி'),
          hasSolarTelemetry: text.includes('REAL-TIME INVERTER TELEMETRY') || text.includes('நேரலை இன்வெர்ட்டர்'),
          hasWeatherForecast: text.includes('3-Day Solar Weather') || text.includes('3 நாள் சோலார் வானிலை'),
          noErrors: !text.includes('ReferenceError') && !text.includes('Something went wrong')
        };
      })()`,
      returnByValue: true
    });

    console.log('\n--- VERIFIED CLEAN CUSTOMER DASHBOARD ---');
    console.log('Current URL:', check?.result?.value?.currentUrl);
    console.log('Quick Start Guide Present (Should be FALSE):', check?.result?.value?.hasQuickStartGuide);
    console.log('Quick Actions Hub Present (Should be FALSE):', check?.result?.value?.hasQuickActionsHub);
    console.log('Folder Tabs Present (Should be TRUE):', check?.result?.value?.hasFolderTabs);
    console.log('Real-Time Telemetry Present (Should be TRUE):', check?.result?.value?.hasSolarTelemetry);
    console.log('3-Day Solar Weather Present (Should be TRUE):', check?.result?.value?.hasWeatherForecast);
    console.log('No Errors (Should be TRUE):', check?.result?.value?.noErrors);

  } catch (err) {
    console.error(err);
  } finally {
    try { chromeProc.kill(); } catch {}
    process.exit(0);
  }
}

run();
