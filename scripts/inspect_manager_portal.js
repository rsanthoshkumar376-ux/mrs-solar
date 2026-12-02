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
    await sleep(2500);

    // Click Manager demo login
    await sendTab('Runtime.evaluate', {
      expression: `(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const mgrBtn = btns.find(b => b.innerText.includes('Manager') || b.innerText.includes('மேலாளர்'));
        if (mgrBtn) mgrBtn.click();
      })()`
    });
    await sleep(4000);

    const check = await sendTab('Runtime.evaluate', {
      expression: `(() => {
        const btns = Array.from(document.querySelectorAll('button, a')).map(b => b.innerText.trim()).filter(Boolean);
        const hasWhatsApp = btns.some(t => t.toLowerCase().includes('whatsapp'));
        const hasInventory = btns.some(t => t.toLowerCase().includes('inventory'));
        return {
          currentUrl: window.location.href,
          hasWhatsApp,
          hasInventory,
          sampleButtons: btns.filter(t => t.toLowerCase().includes('whatsapp') || t.toLowerCase().includes('inventory') || t.toLowerCase().includes('support') || t.toLowerCase().includes('customer'))
        };
      })()`,
      returnByValue: true
    });

    console.log('Manager Page Buttons Audit:', check?.result?.value);

  } catch (err) {
    console.error(err);
  } finally {
    try { chromeProc.kill(); } catch {}
    process.exit(0);
  }
}

run();
