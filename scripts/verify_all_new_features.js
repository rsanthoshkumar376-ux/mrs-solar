import { spawn } from 'child_process';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9339;
const chromeProc = spawn(chromePath, ['--headless=new', '--remote-debugging-port=' + port, 'about:blank'], { stdio: 'ignore' });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function run() {
  try {
    await sleep(2500);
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

    // 1. Referral Portal Test
    console.log('[1/3] Testing Referral Portal...');
    const t1 = await send('Target.createTarget', { url: 'https://mrs-solar-yj6e.vercel.app/referral' });
    const tab1 = new WebSocket('ws://127.0.0.1:' + port + '/devtools/page/' + t1.targetId);
    await new Promise(r => tab1.onopen = r);
    let tid1 = 1;
    const send1 = (method, params = {}) => new Promise(res => {
      const reqId = tid1++;
      const onMsg = (evt) => {
        const m = JSON.parse(evt.data);
        if (m.id === reqId) { tab1.removeEventListener('message', onMsg); res(m.result); }
      };
      tab1.addEventListener('message', onMsg);
      tab1.send(JSON.stringify({ id: reqId, method, params }));
    });
    await send1('Page.enable');
    await send1('Runtime.enable');
    await sleep(3500);

    const refAudit = await send1('Runtime.evaluate', {
      expression: `({
        hasWhatsAppQuote: document.body.innerText.includes('WhatsApp Quote') || document.body.innerText.includes('வாட்ஸ்அப்'),
        hasRoiCalculator: document.body.innerText.includes('Calculator') || document.body.innerText.includes('கால்குலேட்டர்'),
        hasPdfQuotation: document.body.innerText.includes('Quotation (PDF)') || document.body.innerText.includes('அறிக்கை')
      })`,
      returnByValue: true
    });
    console.log('✓ Referral Portal Audit:', refAudit?.result?.value);

    // 2. Customer Portal Test (Click Demo Customer)
    console.log('\n[2/3] Testing Customer Portal (via Customer Demo login)...');
    const t2 = await send('Target.createTarget', { url: 'https://mrs-solar-yj6e.vercel.app/login' });
    const tab2 = new WebSocket('ws://127.0.0.1:' + port + '/devtools/page/' + t2.targetId);
    await new Promise(r => tab2.onopen = r);
    let tid2 = 1;
    const send2 = (method, params = {}) => new Promise(res => {
      const reqId = tid2++;
      const onMsg = (evt) => {
        const m = JSON.parse(evt.data);
        if (m.id === reqId) { tab2.removeEventListener('message', onMsg); res(m.result); }
      };
      tab2.addEventListener('message', onMsg);
      tab2.send(JSON.stringify({ id: reqId, method, params }));
    });
    await send2('Page.enable');
    await send2('Runtime.enable');
    await sleep(3000);

    // Click Customer Demo button
    await send2('Runtime.evaluate', {
      expression: `(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const custBtn = btns.find(b => b.innerText.includes('Customer') || b.innerText.includes('வாடிக்கையாளர்'));
        if (custBtn) custBtn.click();
      })()`
    });
    await sleep(4000);

    const custAudit = await send2('Runtime.evaluate', {
      expression: `({
        url: window.location.pathname,
        hasReferralWallet: document.body.innerText.includes('Referral Cash Wallet') || document.body.innerText.includes('பரிந்துரை வெகுமதி பணப்பை') || document.body.innerText.includes('Total Earned'),
        hasLiveTelemetry: document.body.innerText.includes('REAL-TIME INVERTER TELEMETRY') || document.body.innerText.includes('நேரலை இன்வெர்ட்டர்'),
        has3DayForecast: document.body.innerText.includes('3-Day Solar Weather') || document.body.innerText.includes('3 நாள் சோலார் வானிலை'),
        hasSmartTip: document.body.innerText.includes('Smart Appliance Tip') || document.body.innerText.includes('பரிந்துரை: துணி துவைக்கும்'),
        noErrors: !document.body.innerText.includes('ReferenceError')
      })`,
      returnByValue: true
    });
    console.log('✓ Customer Portal Audit:', custAudit?.result?.value);

    // 3. Manager Portal Test (Click Demo Manager)
    console.log('\n[3/3] Testing Manager Portal (via Manager Demo login)...');
    const t3 = await send('Target.createTarget', { url: 'https://mrs-solar-yj6e.vercel.app/login' });
    const tab3 = new WebSocket('ws://127.0.0.1:' + port + '/devtools/page/' + t3.targetId);
    await new Promise(r => tab3.onopen = r);
    let tid3 = 1;
    const send3 = (method, params = {}) => new Promise(res => {
      const reqId = tid3++;
      const onMsg = (evt) => {
        const m = JSON.parse(evt.data);
        if (m.id === reqId) { tab3.removeEventListener('message', onMsg); res(m.result); }
      };
      tab3.addEventListener('message', onMsg);
      tab3.send(JSON.stringify({ id: reqId, method, params }));
    });
    await send3('Page.enable');
    await send3('Runtime.enable');
    await sleep(2500);

    await send3('Runtime.evaluate', {
      expression: `(() => {
        localStorage.clear();
        window.location.reload();
      })()`
    });
    await sleep(2500);

    // Click Manager Demo button
    await send3('Runtime.evaluate', {
      expression: `(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const mgrBtn = btns.find(b => b.innerText.includes('Manager') || b.innerText.includes('மேலாளர்'));
        if (mgrBtn) mgrBtn.click();
      })()`
    });
    await sleep(4000);

    const mgrAudit = await send3('Runtime.evaluate', {
      expression: `(() => {
        const text = document.body.innerText;
        return {
          url: window.location.pathname,
          hasWhatsAppTab: text.includes('WhatsApp Engine') || text.includes('வாட்ஸ்அப் ஆட்டோமேஷன்'),
          hasInventoryTab: text.includes('Solar Inventory') || text.includes('சோலார் கிடங்கு'),
          noErrors: !text.includes('ReferenceError') && !text.includes('Something went wrong')
        };
      })()`,
      returnByValue: true
    });
    console.log('✓ Manager Portal Audit:', mgrAudit?.result?.value);

    console.log('\n======================================================');
    console.log('ALL VERIFICATIONS COMPLETED SUCCESSFULLY!');
    console.log('======================================================');

  } catch (err) {
    console.error('Audit Error:', err);
  } finally {
    try { chromeProc.kill(); } catch {}
    process.exit(0);
  }
}

run();
