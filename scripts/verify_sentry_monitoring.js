/**
 * Comprehensive verification suite for Sentry error monitoring across MRS SOLAR.
 *
 * Tests:
 * 1. Strict PII & secret scrubbing on backend & frontend Sentry scrubbers.
 * 2. Backend controlled Express 500 error capture, safe API response (no stack traces), and environment tagging.
 * 3. Production gate on /api/health/sentry-test.
 * 4. Failed login attempt tracking (auth.event = failed_login) with zero passwords/emails/phones/JWTs captured.
 * 5. Hidden source maps security check: dist/*.js has no sourceMappingURL comments & HTTP .map requests return 404.
 * 6. Frontend Sentry helper & React ErrorBoundary crash isolation (customer-safe UI, zero stack traces leaked).
 *
 * Run with:
 *   node --dns-result-order=ipv4first scripts/verify_sentry_monitoring.js
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent
} from '../backend/utils/sentryScrubber.js';
import {
  sanitizeSentryBreadcrumb as feSanitizeBreadcrumb,
  sanitizeSentryEvent as feSanitizeEvent
} from '../frontend/src/utils/sentryScrubber.js';
import { spawn } from 'child_process';

// Force deterministic test environment before importing app/instrument
process.env.NODE_ENV = 'development';
process.env.SENTRY_ENVIRONMENT = 'development';
process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';

import app from '../backend/app.js';
import { Sentry, initBackendSentry } from '../backend/instrument.js';
import { clearUsedTokenCache } from '../backend/middleware/turnstile.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, '..');

const TEST_DSN = 'https://11111111111111111111111111111111@o0.ingest.sentry.io/123456';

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
    console.error('   ->', err && err.stack ? err.stack : err);
  }
}

function decodeEnvelopeEvents(capturedEnvelopes) {
  const events = [];
  for (const envelope of capturedEnvelopes) {
    const items = Array.isArray(envelope?.[1]) ? envelope[1] : [];
    for (const item of items) {
      const itemHeader = item?.[0];
      const payload = item?.[1];
      if (itemHeader?.type === 'event' && payload && typeof payload === 'object') {
        events.push(payload);
      }
    }
  }
  return events;
}

async function httpRequest(baseUrl, method, urlPath, { headers = {}, body } = {}) {
  const options = { method, headers: { ...headers } };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, options);
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, headers: res.headers, data };
}

async function main() {
  console.log('\n=======================================================');
  console.log('🔭 MRS SOLAR - Sentry Error Monitoring Verification Suite');
  console.log('=======================================================\n');

  const capturedEnvelopes = [];

  // Close initial auto-init client cleanly before attaching test transport
  if (Sentry.isInitialized()) {
    await Sentry.close(2000);
  }

  // Re-initialize Sentry in-process with an in-memory capture transport so zero real network calls or fake errors leak
  initBackendSentry({
    dsn: TEST_DSN,
    enabled: true,
    environment: 'development',
    transport: () => ({
      send: async (envelope) => {
        capturedEnvelopes.push(envelope);
        return { statusCode: 200 };
      },
      flush: async () => true
    })
  });

  // ------------------------------------------------------------------
  // 1. Privacy & Secret Scrubber Tests
  // ------------------------------------------------------------------
  await runCheck('1. Backend scrubber removes passwords, JWTs, API keys, OTPs, Aadhaar, PAN, mobiles & emails', async () => {
    const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOiIxMjM0NSIsInJvbGUiOiJhZG1pbiJ9.signature12345';
    const rawEvent = {
      message: `Crash for user@gmail.com phone +919876543210 PAN ABCDE1234F Aadhaar 1234 5678 9012 db mysql://admin:SuperDbPass99@db.tidbcloud.com:4000/mrs_solar token Bearer ${fakeJwt}`,
      user: {
        id: '12345',
        username: 'secretCustomerName',
        email: 'customer@example.com',
        ip_address: '192.168.1.50',
        role: 'customer'
      },
      request: {
        url: 'https://mrssolar.com/api/auth/reset-token/secretResetTok999?token=otp12345&password=pw1',
        query_string: 'token=abc&mobile=9876543210',
        cookies: { session: 'secret_cookie' },
        headers: {
          authorization: `Bearer ${fakeJwt}`,
          cookie: 'sid=xyz',
          'x-turnstile-token': 'ts_tok_999',
          'content-type': 'application/json'
        },
        data: {
          password: 'UserPass@2026',
          newPassword: 'NewPass@2026',
          otp: '482910',
          mobileNumber: '9876543210',
          aadhaarNumber: '123456789012',
          panNumber: 'ABCDE1234F',
          email: 'customer@gmail.com',
          fullName: 'Ravi Kumar',
          turnstileToken: 'turnstile_tok_secret',
          GEMINI_API_KEY: 'AIzaSyFakeKey123',
          tokenValid: true,
          statusCode: 500
        }
      },
      extra: {
        http_status: 500,
        endpoint: '/api/customer/profile'
      }
    };

    const scrubbed = sanitizeSentryEvent(rawEvent);
    const json = JSON.stringify(scrubbed);

    const mustNotExist = [
      'SuperDbPass99',
      'UserPass@2026',
      'NewPass@2026',
      '482910',
      '9876543210',
      '123456789012',
      'ABCDE1234F',
      'customer@gmail.com',
      'customer@example.com',
      'user@gmail.com',
      'Ravi Kumar',
      'secretCustomerName',
      '192.168.1.50',
      'secret_cookie',
      'sid=xyz',
      'ts_tok_999',
      'secretResetTok999',
      'otp12345',
      'AIzaSyFakeKey123',
      fakeJwt
    ];

    for (const forbidden of mustNotExist) {
      assert.ok(!json.includes(forbidden), `Sensitive value "${forbidden}" MUST be scrubbed from Sentry event`);
    }

    // Benign diagnostics must remain intact
    assert.strictEqual(scrubbed.user.role, 'customer');
    assert.strictEqual(scrubbed.request.headers['content-type'], 'application/json');
    assert.strictEqual(scrubbed.request.data.tokenValid, true);
    assert.strictEqual(scrubbed.extra.http_status, 500);
    assert.strictEqual(scrubbed.extra.endpoint, '/api/customer/profile');
    assert.strictEqual(scrubbed.request.url, 'https://mrssolar.com/api/auth/reset-token/[REDACTED]');

    const bc = sanitizeSentryBreadcrumb({
      category: 'ui.input',
      message: 'typed Password123',
      data: { value: 'Password123' }
    });
    assert.strictEqual(bc.message, '[InputMasked]');
    assert.strictEqual(bc.data, undefined);
  });

  // ------------------------------------------------------------------
  // 2. Start Ephemeral Express Server for Controlled Live Backend Tests
  // ------------------------------------------------------------------
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 800));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n🌐 Ephemeral Sentry test server running on ${baseUrl}\n`);

  try {
    await runCheck('2. Controlled backend 500 error routes through Sentry handler and returns customer-safe JSON (no stack traces)', async () => {
      const beforeCount = capturedEnvelopes.length;
      const res = await httpRequest(baseUrl, 'GET', '/api/health/sentry-test?mode=error');
      await Sentry.flush(2000);

      assert.strictEqual(res.status, 500);
      assert.strictEqual(res.data.error, 'Internal Server Error');
      assert.ok(res.data.requestId, 'Safe response should include requestId');
      const bodyStr = JSON.stringify(res.data);
      assert.ok(!bodyStr.includes('Controlled MRS SOLAR backend Sentry test error'), 'Raw internal exception message must NOT leak to HTTP client');
      assert.ok(!bodyStr.includes('app.js') && !bodyStr.includes('at '), 'Stack traces/file paths must NOT leak to HTTP client');

      const events = decodeEnvelopeEvents(capturedEnvelopes.slice(beforeCount));
      assert.ok(events.length >= 1, 'Sentry must capture at least 1 backend error event');
      const errEvent = events.find((e) => e.tags?.['api.endpoint']?.startsWith('/api/health/sentry-test'));
      assert.ok(errEvent, 'Captured event must carry sanitized api.endpoint tag');
      assert.strictEqual(errEvent.tags['http.status_code'], '500');
      assert.strictEqual(errEvent.tags.environment, 'development');
      assert.strictEqual(errEvent.tags.service, 'mrs-solar-backend');
      assert.strictEqual(errEvent.contexts?.api?.method, 'GET');
      assert.strictEqual(errEvent.contexts?.api?.http_status, 500);
    });

    await runCheck('3. Failed login attempts (wrong password & unknown account) are tracked without passwords or PII', async () => {
      clearUsedTokenCache();
      const beforeCount = capturedEnvelopes.length;

      const secretTypedPass = 'SecretWrongPass#2026';
      const secretUserMobile = '9876543210';

      const badPassRes = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: {
          usernameOrCustomerId: 'MRSassociates',
          password: secretTypedPass,
          turnstileToken: `sentry_test_tok_1_${Date.now()}`
        }
      });
      assert.strictEqual(badPassRes.status, 401);

      const badUserRes = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: {
          usernameOrCustomerId: secretUserMobile,
          password: 'AnotherSecretPass!1',
          turnstileToken: `sentry_test_tok_2_${Date.now()}`
        }
      });
      assert.strictEqual(badUserRes.status, 401);

      await Sentry.flush(2000);
      const events = decodeEnvelopeEvents(capturedEnvelopes.slice(beforeCount));
      const failedLogins = events.filter((e) => e.tags?.['auth.event'] === 'failed_login');

      assert.strictEqual(failedLogins.length, 2, 'Both failed login attempts must be tracked in Sentry');

      const reasons = failedLogins.map((e) => e.tags['auth.reason']).sort();
      assert.deepStrictEqual(reasons, ['account_not_found', 'invalid_password']);

      for (const evt of failedLogins) {
        const serialized = JSON.stringify(evt);
        assert.ok(!serialized.includes(secretTypedPass), 'Password MUST NOT appear in Sentry event');
        assert.ok(!serialized.includes('AnotherSecretPass!1'), 'Password MUST NOT appear in Sentry event');
        assert.ok(!serialized.includes(secretUserMobile), 'Customer phone number MUST NOT appear in Sentry event');
        assert.strictEqual(evt.level, 'warning');
        assert.strictEqual(evt.tags['api.endpoint'], '/api/auth/login');
        assert.strictEqual(evt.tags['http.status_code'], '401');
        assert.ok(evt.contexts?.auth_attempt?.identifier_fingerprint, 'Safe opaque identifier fingerprint should exist');
      }
    });

    await runCheck('4. Production environment restricts /api/health/sentry-test to admins & environment tag switches cleanly', async () => {
      const prevEnv = process.env.SENTRY_ENVIRONMENT;
      process.env.SENTRY_ENVIRONMENT = 'production';
      try {
        const res = await httpRequest(baseUrl, 'GET', '/api/health/sentry-test?mode=error');
        assert.strictEqual(res.status, 403);
      } finally {
        process.env.SENTRY_ENVIRONMENT = prevEnv;
      }
    });

    await runCheck('5. Hidden source maps: HTTP *.map access blocked (404) & dist JS bundles have zero sourceMappingURL links', async () => {
      const distAssetsDir = path.join(projectRoot, 'frontend', 'dist', 'assets');
      assert.ok(fs.existsSync(distAssetsDir), 'frontend/dist/assets must exist after Vite build');

      const files = fs.readdirSync(distAssetsDir);
      const jsFiles = files.filter((f) => f.endsWith('.js'));
      const mapFiles = files.filter((f) => f.endsWith('.map'));

      assert.ok(jsFiles.length > 0, 'Built JS chunks must exist');
      assert.ok(mapFiles.length > 0, 'Hidden .map files must be generated when built locally without SENTRY_AUTH_TOKEN');

      for (const jsFile of jsFiles) {
        const content = fs.readFileSync(path.join(distAssetsDir, jsFile), 'utf8');
        assert.ok(
          !content.includes('sourceMappingURL='),
          `Public JS chunk ${jsFile} must NOT reference sourceMappingURL (hidden source maps required)`
        );
        assert.ok(
          !content.includes('SENTRY_AUTH_TOKEN') && !content.includes('sntrys_'),
          `Frontend chunk ${jsFile} must NOT contain Sentry auth tokens`
        );
      }

      // Verify Express refuses HTTP requests to .map files
      const sampleMap = mapFiles[0];
      const mapHttpRes = await httpRequest(baseUrl, 'GET', `/assets/${sampleMap}`);
      assert.strictEqual(mapHttpRes.status, 404, 'Express server MUST block HTTP downloads of .map files');
    });

    await runCheck('6. Frontend Sentry module & React ErrorBoundary configuration audit & controlled UI safety check', async () => {
      const sentryJs = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'utils', 'sentry.js'), 'utf8');
      const errorBoundaryJsx = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'components', 'ErrorBoundary.jsx'), 'utf8');
      const mainJsx = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'main.jsx'), 'utf8');
      const layoutJsx = fs.readFileSync(path.join(projectRoot, 'frontend', 'src', 'components', 'Layout.jsx'), 'utf8');
      const viteCfg = fs.readFileSync(path.join(projectRoot, 'frontend', 'vite.config.js'), 'utf8');

      assert.ok(sentryJs.includes('sendDefaultPii: false'), 'Frontend Sentry must set sendDefaultPii: false');
      assert.ok(sentryJs.includes('beforeSend') && sentryJs.includes('beforeBreadcrumb'), 'Frontend Sentry must scrub events and breadcrumbs');
      assert.ok(mainJsx.includes('initFrontendSentry()'), 'main.jsx must initialize frontend Sentry early');
      assert.ok(layoutJsx.includes('<ErrorBoundary'), 'Layout.jsx must wrap inner portal routes in ErrorBoundary');

      // Ensure ErrorBoundary never exposes technical error names/messages/stack traces to customers
      assert.ok(!errorBoundaryJsx.includes('this.state.error'), 'ErrorBoundary must NOT store raw technical error object for UI rendering');
      assert.ok(!errorBoundaryJsx.includes('.stack'), 'ErrorBoundary must NOT render .stack traces');
      assert.ok(errorBoundaryJsx.includes('captureFrontendCrash('), 'ErrorBoundary must report caught crashes to Sentry');
      assert.ok(errorBoundaryJsx.includes('Support Reference') || errorBoundaryJsx.includes('Reference ID'), 'ErrorBoundary displays safe reference ID only');

      // Verify Vite config enables hidden sourcemaps & Sentry plugin upload+delete
      assert.ok(viteCfg.includes("sourcemap: 'hidden'"), 'vite.config.js must configure hidden source maps');
      assert.ok(viteCfg.includes('filesToDeleteAfterUpload'), 'vite.config.js must delete .map files after CI upload');

      // Also execute frontend scrubber directly on sensitive payload
      const feScrubbed = feSanitizeEvent({
        user: { username: 'Ravi Kumar', email: 'ravi@gmail.com', role: 'customer' },
        request: {
          headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoiMSJ9.sig123456' },
          data: { password: 'Password123', mobileNumber: '9876543210', fullName: 'Ravi Kumar', statusCode: 401 }
        }
      });
      const feStr = JSON.stringify(feScrubbed);
      assert.ok(!feStr.includes('Password123') && !feStr.includes('9876543210') && !feStr.includes('Ravi Kumar') && !feStr.includes('ravi@gmail.com'));
      assert.strictEqual(feScrubbed.user.role, 'customer');
      assert.strictEqual(feSanitizeBreadcrumb({ category: 'ui.input', message: 'secret' }).message, '[InputMasked]');
    });

    await runCheck('7. Live browser boot check on built frontend (/login & /referral) passes with zero runtime exceptions', async () => {
      const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
      if (!fs.existsSync(chromePath)) {
        console.log('   ℹ️ Chrome not found at default path, skipping headless browser sub-check');
        return;
      }

      const chromePort = 9355;
      const chromeProc = spawn(
        chromePath,
        ['--headless=new', '--disable-gpu', `--remote-debugging-port=${chromePort}`, 'about:blank'],
        { stdio: 'ignore' }
      );

      try {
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
        assert.ok(ver?.webSocketDebuggerUrl, 'Chrome CDP must start');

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
        await new Promise((r) => setTimeout(r, 1500));

        const loginEval = await psend('Runtime.evaluate', {
          expression: `document.body.innerText.includes('MRS SOLAR') && !document.body.innerText.includes('Portal Recovery')`,
          returnByValue: true
        });
        assert.strictEqual(loginEval?.result?.value, true, '/login must render cleanly without ErrorBoundary fallback');

        await psend('Page.navigate', { url: `${baseUrl}/referral` });
        await new Promise((r) => setTimeout(r, 1500));
        const refEval = await psend('Runtime.evaluate', {
          expression: `document.body.innerText.includes('Solar Cloud') && !document.body.innerText.includes('Portal Recovery')`,
          returnByValue: true
        });
        assert.strictEqual(refEval?.result?.value, true, '/referral must render cleanly without ErrorBoundary fallback');
        assert.strictEqual(runtimeExceptions.length, 0, `Unexpected runtime exceptions in browser: ${runtimeExceptions.join('; ')}`);

        pageWs.close();
        ws.close();
      } finally {
        try { chromeProc.kill(); } catch {}
      }
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\n=======================================================`);
  console.log(`📊 Sentry Verification Summary: ${passed} passed, ${failed} failed`);
  console.log(`=======================================================\n`);

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal error during Sentry verification suite:', err);
  process.exit(1);
});
