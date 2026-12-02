/**
 * Comprehensive verification suite for Cloudflare Turnstile integration across MRS SOLAR.
 *
 * Run with:
 *   node --dns-result-order=ipv4first scripts/verify_turnstile_protection.js
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import app from '../backend/app.js';
import { db } from '../backend/database/db.js';
import {
  verifyTurnstile,
  createTurnstileMiddleware,
  verifyTokenWithCloudflare,
  clearUsedTokenCache
} from '../backend/middleware/turnstile.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PASS_SECRET = '1x0000000000000000000000000000000AA';
const FAIL_SECRET = '2x0000000000000000000000000000000AA';
const SPENT_SECRET = '3x0000000000000000000000000000000AA';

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

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

async function httpRequest(baseUrl, method, urlPath, { headers = {}, body } = {}) {
  const options = {
    method,
    headers: { ...headers }
  };

  if (body !== undefined && typeof body === 'string') {
    options.body = body;
  } else if (body !== undefined && typeof FormData !== 'undefined' && body instanceof FormData) {
    options.body = body;
  } else if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  const res = await fetch(`${baseUrl}${urlPath}`, options);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

function walkDir(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkDir(fullPath));
    } else {
      results.push(fullPath);
    }
  }
  return results;
}

async function main() {
  console.log('\n=======================================================');
  console.log('🔐 MRS SOLAR - Cloudflare Turnstile Verification Suite');
  console.log('=======================================================\n');

  // Verify backend/.env loaded or force Always-Pass test secret key
  if (!process.env.TURNSTILE_SECRET_KEY) {
    process.env.TURNSTILE_SECRET_KEY = PASS_SECRET;
  }
  clearUsedTokenCache();

  // ------------------------------------------------------------------
  // SECTION 1: Middleware Edge Cases & Replay Protection
  // ------------------------------------------------------------------
  await runCheck('1. Fails closed (503) when TURNSTILE_SECRET_KEY is not configured', async () => {
    const mw = createTurnstileMiddleware({ secretKey: '' });
    const req = { headers: {}, body: { turnstileToken: 'tok_abc' } };
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.body.code, 'TURNSTILE_NOT_CONFIGURED');
  });

  await runCheck('2. Rejects missing token (400 TURNSTILE_MISSING_TOKEN)', async () => {
    const mw = createTurnstileMiddleware({ secretKey: PASS_SECRET });
    const req = { headers: {}, body: {} };
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.code, 'TURNSTILE_MISSING_TOKEN');
  });

  await runCheck('3. Rejects malformed/oversized/whitespace tokens (400 TURNSTILE_INVALID_TOKEN)', async () => {
    const mw = createTurnstileMiddleware({ secretKey: PASS_SECRET });
    const badReq1 = { headers: {}, body: { turnstileToken: 'has space' } };
    const res1 = createMockRes();
    await mw(badReq1, res1, () => {});
    assert.strictEqual(res1.statusCode, 400);
    assert.strictEqual(res1.body.code, 'TURNSTILE_INVALID_TOKEN');

    const badReq2 = { headers: {}, body: { turnstileToken: 'a'.repeat(2500) } };
    const res2 = createMockRes();
    await mw(badReq2, res2, () => {});
    assert.strictEqual(res2.statusCode, 400);
    assert.strictEqual(res2.body.code, 'TURNSTILE_INVALID_TOKEN');
  });

  await runCheck('4. Rejects failed verification token via mocked Cloudflare response (403)', async () => {
    clearUsedTokenCache();
    const mw = createTurnstileMiddleware({
      secretKey: PASS_SECRET,
      fetchFn: async () => ({
        ok: true,
        json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] })
      })
    });
    const req = { headers: {}, body: { turnstileToken: 'bad_token_1' } };
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.code, 'TURNSTILE_INVALID_TOKEN');
    assert.strictEqual(res.body.turnstileReset, true);
  });

  await runCheck('5. Rejects expired / timeout-or-duplicate token (403) and blocks subsequent reuse', async () => {
    clearUsedTokenCache();
    const mw = createTurnstileMiddleware({
      secretKey: PASS_SECRET,
      fetchFn: async () => ({
        ok: true,
        json: async () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] })
      })
    });
    const req1 = { headers: {}, body: { turnstileToken: 'expired_token_1' } };
    const res1 = createMockRes();
    await mw(req1, res1, () => {});
    assert.strictEqual(res1.statusCode, 403);
    assert.strictEqual(res1.body.code, 'TURNSTILE_TOKEN_EXPIRED');

    const req2 = { headers: {}, body: { turnstileToken: 'expired_token_1' } };
    const res2 = createMockRes();
    await mw(req2, res2, () => {});
    assert.strictEqual(res2.statusCode, 403);
    assert.strictEqual(res2.body.code, 'TURNSTILE_TOKEN_REUSED');
  });

  await runCheck('6. Enforces single-use replay cache & concurrent duplicate blocking', async () => {
    clearUsedTokenCache();
    let fetchCount = 0;
    const mw = createTurnstileMiddleware({
      secretKey: PASS_SECRET,
      fetchFn: async () => {
        fetchCount += 1;
        await new Promise((r) => setTimeout(r, 40));
        return {
          ok: true,
          json: async () => ({ success: true, hostname: 'localhost', challenge_ts: new Date().toISOString() })
        };
      }
    });

    const reqA = { headers: {}, body: { turnstileToken: 'unique_token_999' } };
    const reqB = { headers: {}, body: { turnstileToken: 'unique_token_999' } };
    const resA = createMockRes();
    const resB = createMockRes();
    let passedA = false;
    let passedB = false;

    await Promise.all([
      mw(reqA, resA, () => { passedA = true; }),
      mw(reqB, resB, () => { passedB = true; })
    ]);

    assert.strictEqual(passedA, true);
    assert.strictEqual(passedB, false);
    assert.strictEqual(resB.statusCode, 403);
    assert.strictEqual(resB.body.code, 'TURNSTILE_TOKEN_REUSED');

    // Third replay after completion must still be blocked without invoking Cloudflare again
    const reqC = { headers: { 'x-turnstile-token': 'unique_token_999' }, body: {} };
    const resC = createMockRes();
    let passedC = false;
    await mw(reqC, resC, () => { passedC = true; });
    assert.strictEqual(passedC, false);
    assert.strictEqual(resC.statusCode, 403);
    assert.strictEqual(resC.body.code, 'TURNSTILE_TOKEN_REUSED');
    assert.strictEqual(fetchCount, 1);
  });

  await runCheck('7. Rejects hostname mismatch when TURNSTILE_EXPECTED_HOSTNAME is enforced', async () => {
    clearUsedTokenCache();
    const mw = createTurnstileMiddleware({
      secretKey: PASS_SECRET,
      expectedHostname: 'app.mrssolar.com,localhost',
      fetchFn: async () => ({
        ok: true,
        json: async () => ({ success: true, hostname: 'malicious.example.org' })
      })
    });
    const req = { headers: {}, body: { 'cf-turnstile-response': 'host_mismatch_tok' } };
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.code, 'TURNSTILE_HOSTNAME_MISMATCH');
  });

  await runCheck('8. Verifies directly against live Cloudflare Siteverify test secrets (Always Pass / Fail / Spent)', async () => {
    const passResult = await verifyTokenWithCloudflare({
      token: 'XXXX.DUMMY.TOKEN.XXXX',
      secretKey: PASS_SECRET
    });
    assert.strictEqual(passResult.success, true);

    const failResult = await verifyTokenWithCloudflare({
      token: 'XXXX.DUMMY.TOKEN.XXXX',
      secretKey: FAIL_SECRET
    });
    assert.strictEqual(failResult.success, false);
    assert.ok(failResult['error-codes'].includes('invalid-input-response'));

    const spentResult = await verifyTokenWithCloudflare({
      token: 'XXXX.DUMMY.TOKEN.XXXX',
      secretKey: SPENT_SECRET
    });
    assert.strictEqual(spentResult.success, false);
    assert.ok(spentResult['error-codes'].includes('timeout-or-duplicate'));
  });

  // ------------------------------------------------------------------
  // SECTION 2: End-to-End Express HTTP Route & Auth Dashboard Tests
  // ------------------------------------------------------------------
  process.env.TURNSTILE_SECRET_KEY = PASS_SECRET;
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n🌐 Ephemeral test server running on ${baseUrl}\n`);

  let adminJwt = '';
  let customerJwt = '';

  try {
    // Verify DB connectivity cleanly
    await db.findOne('customers', { customerId: 'SOL-1001' });

    await runCheck('9. POST /api/auth/login rejects missing token, accepts verified token, rejects token reuse', async () => {
      clearUsedTokenCache();

      const missingRes = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: { usernameOrCustomerId: 'MRSassociates', password: '2332' }
      });
      assert.strictEqual(missingRes.status, 400);
      assert.strictEqual(missingRes.data.code, 'TURNSTILE_MISSING_TOKEN');

      const loginToken = `live_test_login_${Date.now()}_1`;
      const okRes = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: {
          usernameOrCustomerId: 'MRSassociates',
          password: '2332',
          turnstileToken: loginToken
        }
      });
      assert.strictEqual(okRes.status, 200);
      assert.ok(okRes.data.token, 'Admin JWT should be issued');
      adminJwt = okRes.data.token;

      // Reuse exact same loginToken -> blocked!
      const reuseRes = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: {
          usernameOrCustomerId: 'MRSassociates',
          password: '2332',
          turnstileToken: loginToken
        }
      });
      assert.strictEqual(reuseRes.status, 403);
      assert.strictEqual(reuseRes.data.code, 'TURNSTILE_TOKEN_REUSED');

      // Also verify customer login works normally with fresh token
      const custRes = await httpRequest(baseUrl, 'POST', '/api/auth/login', {
        body: {
          usernameOrCustomerId: 'deepi',
          password: '08072454996',
          turnstileToken: `live_test_cust_${Date.now()}_2`
        }
      });
      assert.strictEqual(custRes.status, 200);
      assert.ok(custRes.data.token, 'Customer JWT should be issued');
      customerJwt = custRes.data.token;
    });

    await runCheck('10. POST /api/auth/activate-account rejects missing & allows verified token through to handler', async () => {
      const noTok = await httpRequest(baseUrl, 'POST', '/api/auth/activate-account', {
        body: { token: 'fake', username: 'user1', password: 'Password1!' }
      });
      assert.strictEqual(noTok.status, 400);
      assert.strictEqual(noTok.data.code, 'TURNSTILE_MISSING_TOKEN');

      const withTok = await httpRequest(baseUrl, 'POST', '/api/auth/activate-account', {
        body: {
          token: 'nonexistent-activation-token',
          username: 'user1',
          password: 'Password1!',
          turnstileToken: `live_test_act_${Date.now()}`
        }
      });
      assert.ok(!String(withTok.data?.code || '').startsWith('TURNSTILE_'));
      assert.strictEqual(withTok.status, 404);
    });

    await runCheck('11. POST /api/auth/forgot-password & /reset-password enforce Turnstile', async () => {
      const fpNoTok = await httpRequest(baseUrl, 'POST', '/api/auth/forgot-password', {
        body: { emailOrUsername: 'nobody@example.com' }
      });
      assert.strictEqual(fpNoTok.status, 400);
      assert.strictEqual(fpNoTok.data.code, 'TURNSTILE_MISSING_TOKEN');

      const fpWithTok = await httpRequest(baseUrl, 'POST', '/api/auth/forgot-password', {
        body: {
          emailOrUsername: 'nobody_nonexistent_12345@example.com',
          turnstileToken: `live_test_fp_${Date.now()}`
        }
      });
      assert.ok(!String(fpWithTok.data?.code || '').startsWith('TURNSTILE_'));

      const rpNoTok = await httpRequest(baseUrl, 'POST', '/api/auth/reset-password', {
        body: { token: 'fake', newPassword: 'Password123!' }
      });
      assert.strictEqual(rpNoTok.status, 400);
      assert.strictEqual(rpNoTok.data.code, 'TURNSTILE_MISSING_TOKEN');

      const rpWithTok = await httpRequest(baseUrl, 'POST', '/api/auth/reset-password', {
        body: {
          token: 'invalid_reset_tok',
          newPassword: 'Password123!',
          turnstileToken: `live_test_rp_${Date.now()}`
        }
      });
      assert.strictEqual(rpWithTok.status, 404);
      assert.ok(!String(rpWithTok.data?.code || '').startsWith('TURNSTILE_'));
    });

    await runCheck('12. POST /api/admin/customers (multipart FormData) enforces Turnstile & preserves handler', async () => {
      const fdNoTok = new FormData();
      fdNoTok.append('mobileNumber', '9876543210');

      const noTok = await httpRequest(baseUrl, 'POST', '/api/admin/customers', {
        headers: { Authorization: `Bearer ${adminJwt}` },
        body: fdNoTok
      });
      assert.strictEqual(noTok.status, 400);
      assert.strictEqual(noTok.data.code, 'TURNSTILE_MISSING_TOKEN');

      // Missing fullName triggers handler validation AFTER Turnstile passes!
      const fdWithTok = new FormData();
      fdWithTok.append('turnstileToken', `live_test_admin_cust_${Date.now()}`);
      const withTok = await httpRequest(baseUrl, 'POST', '/api/admin/customers', {
        headers: { Authorization: `Bearer ${adminJwt}` },
        body: fdWithTok
      });
      assert.ok(!String(withTok.data?.code || '').startsWith('TURNSTILE_'));
    });

    await runCheck('13. POST /api/manager/customers, /api/workforce/employees & /api/manager/workers enforce Turnstile', async () => {
      const authHdr = { Authorization: `Bearer ${adminJwt}` };

      for (const route of ['/api/manager/customers', '/api/workforce/employees', '/api/manager/workers']) {
        const missing = await httpRequest(baseUrl, 'POST', route, {
          headers: authHdr,
          body: {}
        });
        assert.strictEqual(missing.status, 400, `${route} must reject missing token`);
        assert.strictEqual(missing.data.code, 'TURNSTILE_MISSING_TOKEN');

        const passedRes = await httpRequest(baseUrl, 'POST', route, {
          headers: authHdr,
          body: { turnstileToken: `live_test_${route.replace(/\W/g, '')}_${Date.now()}` }
        });
        assert.ok(!String(passedRes.data?.code || '').startsWith('TURNSTILE_'), `${route} should proceed past Turnstile`);
      }
    });

    await runCheck('14. POST /api/referrals/submit & POST /api/leads enforce Turnstile', async () => {
      const refNoTok = await httpRequest(baseUrl, 'POST', '/api/referrals/submit', {
        headers: { Authorization: `Bearer ${customerJwt}` },
        body: { referredName: 'Test Neighbor', referredMobile: '9876500001' }
      });
      assert.strictEqual(refNoTok.status, 400);
      assert.strictEqual(refNoTok.data.code, 'TURNSTILE_MISSING_TOKEN');

      const refWithTok = await httpRequest(baseUrl, 'POST', '/api/referrals/submit', {
        headers: { Authorization: `Bearer ${customerJwt}` },
        body: { turnstileToken: `live_test_ref_${Date.now()}` }
      });
      assert.strictEqual(refWithTok.status, 400);
      assert.ok(!String(refWithTok.data?.code || '').startsWith('TURNSTILE_'));

      const leadNoTok = await httpRequest(baseUrl, 'POST', '/api/leads', {
        body: { fullName: 'Lead Test', mobileNumber: '9998887776' }
      });
      assert.strictEqual(leadNoTok.status, 400);
      assert.strictEqual(leadNoTok.data.code, 'TURNSTILE_MISSING_TOKEN');

      const leadWithTok = await httpRequest(baseUrl, 'POST', '/api/leads', {
        body: { turnstileToken: `live_test_lead_${Date.now()}` }
      });
      assert.strictEqual(leadWithTok.status, 400);
      assert.ok(!String(leadWithTok.data?.code || '').startsWith('TURNSTILE_'));
    });

    await runCheck('15. Normal authenticated dashboard navigation & Solar Cloud operate with zero Turnstile friction', async () => {
      const adminNav = await httpRequest(baseUrl, 'GET', '/api/admin/customers', {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      assert.strictEqual(adminNav.status, 200);

      const empNav = await httpRequest(baseUrl, 'GET', '/api/workforce/employees', {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      assert.strictEqual(empNav.status, 200);

      const mgrNav = await httpRequest(baseUrl, 'GET', '/api/manager/customers', {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      assert.strictEqual(mgrNav.status, 200);

      const refNav = await httpRequest(baseUrl, 'GET', '/api/referrals/my-referrals', {
        headers: { Authorization: `Bearer ${customerJwt}` }
      });
      assert.strictEqual(refNav.status, 200);

      const cloudDash = await httpRequest(baseUrl, 'GET', '/api/solar-cloud/dashboard', {
        headers: { Authorization: `Bearer ${customerJwt}` }
      });
      assert.strictEqual(cloudDash.status, 200);

      const cloudSync = await httpRequest(baseUrl, 'POST', '/api/solar-cloud/sync', {
        headers: { Authorization: `Bearer ${customerJwt}` },
        body: { devicePlatform: 'web', syncType: 'heartbeat', readings: [], clientTimestamp: new Date().toISOString() }
      });
      assert.strictEqual(cloudSync.status, 200);
    });

    await runCheck('16. Frontend source & dist security audit: zero secret keys exposed; site key & SW bypass configured', async () => {
      const projectRoot = path.join(__dirname, '..');
      const frontendFiles = [
        ...walkDir(path.join(projectRoot, 'frontend', 'src')),
        ...walkDir(path.join(projectRoot, 'frontend', 'dist'))
      ];
      assert.ok(frontendFiles.length > 0, 'Frontend src/dist files must exist');

      const forbiddenPatterns = [
        PASS_SECRET,
        FAIL_SECRET,
        SPENT_SECRET,
        'TURNSTILE_SECRET_KEY',
        'siteverify'
      ];

      for (const filePath of frontendFiles) {
        if (!/\.(js|jsx|ts|tsx|html|css|json)$/i.test(filePath)) continue;
        const content = fs.readFileSync(filePath, 'utf8');
        for (const forbidden of forbiddenPatterns) {
          assert.ok(
            !content.includes(forbidden),
            `Secret/server string "${forbidden}" must NOT appear in frontend file: ${filePath}`
          );
        }
      }

      const swContent = fs.readFileSync(path.join(projectRoot, 'frontend', 'public', 'sw.js'), 'utf8');
      assert.ok(swContent.includes('url.origin !== self.location.origin'), 'Service worker must bypass cross-origin Turnstile assets');

      const devEnv = fs.readFileSync(path.join(projectRoot, 'frontend', '.env.development'), 'utf8');
      assert.ok(devEnv.includes('VITE_TURNSTILE_SITE_KEY='), 'frontend/.env.development must set VITE_TURNSTILE_SITE_KEY');
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\n=======================================================`);
  console.log(`📊 Verification Summary: ${passed} passed, ${failed} failed`);
  console.log(`=======================================================\n`);

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal error during Turnstile verification suite:', err);
  process.exit(1);
});
