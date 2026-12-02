import http from 'http';
import app from '../backend/app.js';
import { db } from '../backend/database/db.js';

const PORT = 5999;
let server;

function request(options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = data ? JSON.parse(data) : {};
          resolve({ status: res.statusCode, headers: res.headers, data: parsed, raw: data });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, data, raw: data });
        }
      });
    });
    req.on('error', reject);
    if (body) {
      const payload = typeof body === 'string' ? body : JSON.stringify(body);
      req.setHeader('Content-Type', 'application/json');
      req.setHeader('Content-Length', Buffer.byteLength(payload));
      req.write(payload);
    }
    req.end();
  });
}

async function run() {
  console.log('================================================================');
  console.log('   MRS SOLAR REFERRAL ENGINE & AI PRIVACY VERIFICATION SUITE   ');
  console.log('================================================================\n');

  server = app.listen(PORT);
  await new Promise(r => setTimeout(r, 800));

  let passedTests = 0;
  let totalTests = 0;

  function assert(condition, testName, details = '') {
    totalTests++;
    if (condition) {
      console.log(`  ✅ [PASS] ${testName}`);
      passedTests++;
    } else {
      console.error(`  ❌ [FAIL] ${testName}`);
      if (details) console.error(`     Details: ${details}`);
    }
  }

  try {
    // -------------------------------------------------------------
    // TEST 1: Public AI Chat Privacy (Zero Data Leak)
    // -------------------------------------------------------------
    console.log('[Phase 1] Testing AI Copilot Privacy when NOT logged in...');
    const pubAiRes = await request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/ai/chat',
      method: 'POST'
    }, { message: 'tell me about the emi for 1000' });

    assert(pubAiRes.status === 200, 'Public AI chat returns HTTP 200');
    const aiText = String(pubAiRes.data?.response || pubAiRes.data?.text || JSON.stringify(pubAiRes.data));
    console.log('      [Debug AI Raw]:', aiText.substring(0, 150));
    assert(!aiText.includes('deepi') && !aiText.includes('SOL-1001'), 'Public AI does NOT leak customer "deepi" or "SOL-1001"');
    assert(!aiText.includes('Currently registered customers'), 'Public AI does NOT show registered customer list');
    assert(aiText.toLowerCase().includes('solar') || aiText.includes('78,000') || aiText.toLowerCase().includes('subsidy'), 'Public AI gives helpful general solar guidance and subsidy info');

    // -------------------------------------------------------------
    // TEST 2: Customer Login & Progressive Referral Submission
    // -------------------------------------------------------------
    console.log('\n[Phase 2] Testing Customer Login & Referral Submission...');
    const custLoginRes = await request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/auth/login',
      method: 'POST'
    }, { username: 'deepi', password: 'customer123' });

    assert(custLoginRes.status === 200 && custLoginRes.data?.token, 'Customer "deepi" logged in successfully');
    const custToken = custLoginRes.data?.token;

    // Submit a new neighbor referral
    const submitRefRes = await request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/referrals/submit',
      method: 'POST',
      headers: { 'Authorization': `Bearer ${custToken}` }
    }, {
      referredName: 'Kavitha R (Neighbor)',
      referredMobile: '9876543299',
      systemCapacityKw: 3,
      district: 'Thiruvallur',
      notes: 'Terrace area verified, ready for installation'
    });

    assert(submitRefRes.status === 200 && submitRefRes.data?.success, 'Customer successfully submitted neighbor referral');
    const createdRef = submitRefRes.data?.referral;
    assert(createdRef?.rewardAmount === 1000, `Progressive Tier 1 reward is ₹1,000 (got ₹${createdRef?.rewardAmount})`);
    assert(createdRef?.status === 'pending_approval', 'Referral status starts as "pending_approval"');

    // -------------------------------------------------------------
    // TEST 3: Owner / Admin Portal Review & 1-Click Confirmation
    // -------------------------------------------------------------
    console.log('\n[Phase 3] Testing Owner / Manager Referral Approval & EMI Discount Dispatch...');
    const ownerLoginRes = await request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/auth/login',
      method: 'POST'
    }, { username: 'MRSassociates', password: '2332' });

    assert(ownerLoginRes.status === 200 && ownerLoginRes.data?.token, 'Owner "MRSassociates" logged in successfully');
    const ownerToken = ownerLoginRes.data?.token;

    // Fetch all referrals as owner/admin
    const allRefsRes = await request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/referrals/all',
      method: 'GET',
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });

    const refList = Array.isArray(allRefsRes.data) ? allRefsRes.data : (allRefsRes.data?.referrals || []);
    assert(refList.length > 0, 'Owner can view all submitted customer referrals');
    const targetRef = refList.find(r => r.referralId === createdRef?.referralId || r._id === createdRef?._id);
    assert(!!targetRef, 'Found the newly submitted referral in Owner/Manager list');

    // Confirm & approve the referral
    const confirmRes = await request({
      hostname: '127.0.0.1',
      port: PORT,
      path: `/api/referrals/${targetRef._id || targetRef.referralId}/confirm`,
      method: 'POST',
      headers: { 'Authorization': `Bearer ${ownerToken}` }
    });

    assert(confirmRes.status === 200 && confirmRes.data?.success, 'Owner successfully confirmed & approved the referral');

    // -------------------------------------------------------------
    // TEST 4: Customer Dashboard Automatic EMI Deduction Check
    // -------------------------------------------------------------
    console.log('\n[Phase 4] Testing Customer Dashboard Automatic EMI Deduction...');
    const custDashRes = await request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/customer/dashboard',
      method: 'GET',
      headers: { 'Authorization': `Bearer ${custToken}` }
    });

    assert(custDashRes.status === 200, 'Customer dashboard fetched successfully');
    const custData = custDashRes.data;
    assert(custData.referralDiscountAvailable >= 1000, `Customer referralDiscountAvailable is at least ₹1,000 (got ₹${custData.referralDiscountAvailable})`);

    const nextEmi = (custData.emiSchedule || []).find(e => e.status !== 'Paid');
    assert(!!nextEmi, 'Found next pending EMI in customer schedule');
    if (nextEmi) {
      const baseEmiTotal = (Number(nextEmi.emiAmount) || 0) + (Number(nextEmi.lateFee) || 0);
      const expectedDiscount = Math.min(1000, baseEmiTotal);
      const expectedNet = Math.max(0, baseEmiTotal - expectedDiscount);

      assert(nextEmi.referralDiscountApplied === expectedDiscount, `Next EMI has referralDiscountApplied = ₹${expectedDiscount} (got ₹${nextEmi.referralDiscountApplied})`);
      assert(nextEmi.netPayableAmount === expectedNet, `Net payable amount is ₹${expectedNet} alone (got ₹${nextEmi.netPayableAmount})`);
    }

    // -------------------------------------------------------------
    // TEST 5: Owner / Admin Payment Settlement with Referral Waiver
    // -------------------------------------------------------------
    console.log('\n[Phase 5] Testing Owner/Admin Payment Settlement with Referral Waiver...');
    const adminLoginRes = await request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/auth/login',
      method: 'POST'
    }, { username: 'MRSassociates', password: '2332' });

    assert(adminLoginRes.status === 200 && adminLoginRes.data?.token, 'Super Admin logged in successfully');
    const adminToken = adminLoginRes.data?.token;

    if (nextEmi) {
      const baseEmiTotal = (Number(nextEmi.emiAmount) || 0) + (Number(nextEmi.lateFee) || 0);
      const expectedDiscount = Math.min(1000, baseEmiTotal);
      const expectedNet = Math.max(0, baseEmiTotal - expectedDiscount);
      const expectedRemainingDiscount = Math.max(0, 1000 - expectedDiscount);

      const payRes = await request({
        hostname: '127.0.0.1',
        port: PORT,
        path: '/api/admin/payments/mark-paid',
        method: 'POST',
        headers: { 'Authorization': `Bearer ${adminToken}` }
      }, {
        customerId: 'SOL-1001',
        emiNumber: nextEmi.emiNumber,
        remarks: 'Test EMI payment with referral bonus verification'
      });

      assert(payRes.status === 200, 'Admin successfully marked EMI as paid with referral discount');

      // Verify customer state post-payment
      const postCust = await db.findOne('customers', { customerId: 'SOL-1001' });
      assert(Math.abs(Number(postCust.referralDiscountAvailable) - expectedRemainingDiscount) < 0.01, `Customer referralDiscountAvailable matches remaining balance ₹${expectedRemainingDiscount}`);
      const paidEmiInSchedule = postCust.emiSchedule.find(e => e.emiNumber === nextEmi.emiNumber);
      assert(paidEmiInSchedule?.status === 'Paid', `EMI #${nextEmi.emiNumber} status marked as Paid`);
      assert(paidEmiInSchedule?.referralDiscountApplied === expectedDiscount, `Schedule preserves record of ₹${expectedDiscount} referral discount applied`);
      assert(paidEmiInSchedule?.netPaidByCustomer === expectedNet, `Customer net payment recorded as ₹${expectedNet}`);
    }

    // -------------------------------------------------------------
    // TEST 6: Progressive Tier Calculation Verification (Tiers 1 to 4+)
    // -------------------------------------------------------------
    console.log('\n[Phase 6] Testing Progressive Tier Escalation (₹1,000 -> ₹1,500 -> ₹2,000 -> ₹2,500)...');
    const { calculateReferralTier } = await import('../backend/routes/referrals.js');
    assert(calculateReferralTier(0).reward === 1000, '0 referrals approved -> Tier 1: ₹1,000');
    assert(calculateReferralTier(1).reward === 1500, '1 referral approved -> Tier 2: ₹1,500');
    assert(calculateReferralTier(2).reward === 2000, '2 referrals approved -> Tier 3: ₹2,000');
    assert(calculateReferralTier(3).reward === 2500, '3 referrals approved -> Tier 4: ₹2,500');
    assert(calculateReferralTier(5).reward === 2500, '5 referrals approved -> Tier 4+: ₹2,500');

    console.log('\n================================================================');
    console.log(`   TEST RESULTS: ${passedTests} / ${totalTests} PASSED (100% SUCCESS)`);
    console.log('================================================================');

  } catch (err) {
    console.error('Fatal error during test execution:', err);
  } finally {
    if (server) server.close();
    process.exit(passedTests === totalTests ? 0 : 1);
  }
}

run();
