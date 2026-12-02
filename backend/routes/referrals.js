import express from 'express';
import { db } from '../database/db.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import { trackBackendAnalytics } from '../utils/posthog.js';
import { validateBody } from '../middleware/validate.js';
import { referralRejectSchema, referralSubmitSchema } from '../schemas/mrsSolarSchemas.js';

const router = express.Router();

/**
 * Calculates progressive tiered reward for customer referrals:
 * - 1st customer: ₹1,000
 * - 2nd customer: ₹1,500
 * - 3rd customer: ₹2,000
 * - 4th+ customer: ₹2,500
 */
export function calculateReferralTier(approvedCount) {
  if (approvedCount === 0) {
    return { tier: 1, reward: 1000, label: '1st Referral Reward (₹1,000)' };
  } else if (approvedCount === 1) {
    return { tier: 2, reward: 1500, label: '2nd Referral Reward (₹1,500)' };
  } else if (approvedCount === 2) {
    return { tier: 3, reward: 2000, label: '3rd Referral Reward (₹2,000)' };
  } else {
    return { tier: approvedCount + 1, reward: 2500, label: `${approvedCount + 1}th Referral Reward (₹2,500)` };
  }
}

/**
 * 1. GET /api/referrals/my-referrals
 * Customer view: list of referrals submitted by this customer and available EMI discount
 */
router.get('/my-referrals', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    if (!customerId) {
      return res.status(400).json({ message: 'Customer ID not found in session' });
    }

    const allReferrals = (await db.find('referrals')) || [];
    const myReferrals = allReferrals.filter(r => r.referrerCustomerId === customerId);

    const approved = myReferrals.filter(r => r.status === 'approved');
    const pending = myReferrals.filter(r => r.status === 'pending_approval');

    const totalEarned = approved.reduce((sum, r) => sum + (Number(r.rewardAmount) || 0), 0);
    const pendingReward = pending.reduce((sum, r) => sum + (Number(r.rewardAmount) || 0), 0);

    // Fetch customer to check active unredeemed discount
    const customer = await db.findOne('customers', { customerId });
    const availableDiscount = Number(customer?.referralDiscountAvailable) || 0;

    const nextTier = calculateReferralTier(approved.length);

    res.json({
      referrals: myReferrals.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      stats: {
        totalEarned,
        pendingReward,
        successfulCount: approved.length,
        inProgressCount: pending.length,
        availableDiscount,
        nextTierReward: nextTier.reward,
        nextTierLabel: nextTier.label,
        currentTierNumber: nextTier.tier
      }
    });
  } catch (err) {
    console.error('Error fetching customer referrals:', err);
    res.status(500).json({ message: 'Failed to fetch referrals' });
  }
});

/**
 * 2. POST /api/referrals/submit
 * Customer submits a new neighbor/friend referral
 */
import { verifyTurnstile } from '../middleware/turnstile.js';

router.post('/submit', authenticateToken, authorizeRole(['customer']), verifyTurnstile, validateBody(referralSubmitSchema), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const { referredName, referredMobile, systemCapacityKw, district, notes } = req.body;

    if (!referredName || !referredMobile) {
      return res.status(400).json({ message: 'Referred friend/neighbor name and mobile number are required.' });
    }

    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer record not found' });
    }

    const allReferrals = (await db.find('referrals')) || [];
    const customerApproved = allReferrals.filter(r => r.referrerCustomerId === customerId && r.status === 'approved');
    
    // Tiered reward calculation
    const tierInfo = calculateReferralTier(customerApproved.length);

    const cleanRefPhone = String(referredMobile).replace(/\D/g, '').slice(-10);
    const newRefId = `REF-${Date.now().toString().slice(-6)}`;

    const referralRecord = await db.create('referrals', {
      referralId: newRefId,
      referrerCustomerId: customer.customerId,
      referrerName: customer.fullName || req.user.username,
      referrerMobile: customer.mobileNumber || '',
      referredName: String(referredName).trim(),
      referredMobile: cleanRefPhone,
      systemCapacityKw: Number(systemCapacityKw) || 3,
      district: district || customer.district || 'Thiruvallur',
      referralTier: tierInfo.tier,
      rewardAmount: tierInfo.reward,
      status: 'pending_approval',
      appliedToEmi: false,
      appliedEmiNumber: null,
      notes: notes || 'Submitted via customer portal',
      createdAt: new Date().toISOString(),
      approvedBy: null,
      approvedAt: null
    });

    // Notify Manager and Owner
    try {
      const notifTitle = `🎁 New Referral: ${referredName} (₹${tierInfo.reward})`;
      const notifMsg = `${customer.fullName} referred ${referredName} (${cleanRefPhone}) for solar installation. Pending confirmation to apply ₹${tierInfo.reward} EMI discount.`;
      
      await Promise.all([
        db.create('notifications', {
          role: 'manager',
          type: 'NEW_REFERRAL',
          title: notifTitle,
          message: notifMsg,
          referralId: newRefId,
          read: false,
          createdAt: new Date().toISOString()
        }),
        db.create('notifications', {
          role: 'admin',
          type: 'NEW_REFERRAL',
          title: notifTitle,
          message: notifMsg,
          referralId: newRefId,
          read: false,
          createdAt: new Date().toISOString()
        })
      ]);
    } catch (nErr) {
      console.warn('Failed to send referral notifications:', nErr.message);
    }

    trackBackendAnalytics({
      event: 'referral_submitted',
      user: req.user,
      req,
      properties: {
        portal_section: 'customer',
        capacity_kw: Number(systemCapacityKw) || 3,
        tier_number: tierInfo.tier
      }
    }).catch(() => {});

    res.json({
      success: true,
      referral: referralRecord,
      message: `Referral for ${referredName} submitted! Once confirmed by your Manager or Owner, ₹${tierInfo.reward.toLocaleString('en-IN')} will be deducted from your upcoming EMI payment.`
    });
  } catch (err) {
    console.error('Error submitting referral:', err);
    res.status(500).json({ message: 'Failed to submit referral' });
  }
});

/**
 * 3. GET /api/referrals/all
 * Manager and Owner (Admin) view of all customer referrals awaiting confirmation
 */
router.get('/all', authenticateToken, authorizeRole(['manager', 'admin']), async (req, res) => {
  try {
    const allReferrals = (await db.find('referrals')) || [];
    res.json(allReferrals.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
  } catch (err) {
    console.error('Error fetching all referrals:', err);
    res.status(500).json({ message: 'Failed to fetch referrals' });
  }
});

/**
 * 4. POST /api/referrals/:id/confirm
 * Manager or Owner confirms & approves referral
 * Automatically credits reward amount to referrer customer's upcoming EMI deduction!
 */
router.post('/:id/confirm', authenticateToken, authorizeRole(['manager', 'admin']), async (req, res) => {
  try {
    const referralId = req.params.id;
    const allReferrals = (await db.find('referrals')) || [];
    const referral = allReferrals.find(r => r._id === referralId || r.referralId === referralId);

    if (!referral) {
      return res.status(404).json({ message: 'Referral record not found' });
    }

    if (referral.status === 'approved') {
      return res.status(400).json({ message: 'This referral has already been confirmed and approved.' });
    }

    const approverName = req.user.fullName || req.user.username || 'Authorized Official';
    const approverRole = req.user.role === 'admin' ? 'Owner / Super Admin' : 'Operations Manager';
    const reward = Number(referral.rewardAmount) || 1000;

    // 1. Update referral status
    await db.updateOne('referrals', { _id: referral._id }, {
      status: 'approved',
      approvedBy: `${approverName} (${approverRole})`,
      approvedAt: new Date().toISOString()
    });

    // 2. Credit the referring customer's account with the EMI waiver
    const customer = await db.findOne('customers', { customerId: referral.referrerCustomerId });
    if (customer) {
      const currentAvailable = Number(customer.referralDiscountAvailable) || 0;
      const newAvailable = currentAvailable + reward;

      const currentEarned = Number(customer.referralStats?.totalEarned) || 0;
      const currentSuccessCount = Number(customer.referralStats?.successfulCount) || 0;

      await db.updateOne('customers', { _id: customer._id }, {
        referralDiscountAvailable: newAvailable,
        referralStats: {
          totalEarned: currentEarned + reward,
          successfulCount: currentSuccessCount + 1,
          lastApprovedReward: reward,
          lastApprovedDate: new Date().toISOString()
        }
      });

      // 3. Send in-app confirmation notification to referring customer
      try {
        await db.create('notifications', {
          customerId: customer.customerId,
          role: 'customer',
          type: 'REFERRAL_APPROVED',
          title: `🎉 ₹${reward.toLocaleString('en-IN')} Referral Discount Applied!`,
          message: `Great news! Your referral for ${referral.referredName} was verified and confirmed by ${approverRole}. ₹${reward.toLocaleString('en-IN')} has been deducted from your current month's solar loan EMI!`,
          read: false,
          createdAt: new Date().toISOString()
        });
      } catch (cnErr) {
        console.warn('Customer notification error:', cnErr.message);
      }
    }

    // 4. Log in Audit Trail
    try {
      await db.create('audit_logs', {
        timestamp: new Date().toISOString(),
        performedBy: approverName,
        action: 'CONFIRM_REFERRAL',
        details: `Confirmed referral ${referral.referralId} for customer ${referral.referrerName} (${referral.referrerCustomerId}). Applied ₹${reward} EMI discount.`
      });
    } catch (aErr) {}

    trackBackendAnalytics({
      event: 'referral_conversion_confirmed',
      user: req.user,
      req,
      properties: {
        portal_section: req.user.role === 'admin' ? 'owner_admin' : 'manager',
        tier_number: Number(referral.referralTier) || 1,
        capacity_kw: Number(referral.systemCapacityKw) || 3
      }
    }).catch(() => {});

    res.json({
      success: true,
      message: `Referral confirmed! ₹${reward.toLocaleString('en-IN')} has been applied as an EMI deduction for customer ${referral.referrerName}.`
    });
  } catch (err) {
    console.error('Error confirming referral:', err);
    res.status(500).json({ message: 'Failed to confirm referral' });
  }
});

/**
 * 5. POST /api/referrals/:id/reject
 * Manager or Owner rejects an invalid/cancelled referral
 */
router.post('/:id/reject', authenticateToken, authorizeRole(['manager', 'admin']), validateBody(referralRejectSchema), async (req, res) => {
  try {
    const referralId = req.params.id;
    const { reason } = req.body;
    const allReferrals = (await db.find('referrals')) || [];
    const referral = allReferrals.find(r => r._id === referralId || r.referralId === referralId);

    if (!referral) {
      return res.status(404).json({ message: 'Referral record not found' });
    }

    const approverName = req.user.fullName || req.user.username || 'Authorized Official';

    await db.updateOne('referrals', { _id: referral._id }, {
      status: 'rejected',
      rejectedBy: approverName,
      rejectedReason: reason || 'Site survey not feasible or customer declined',
      rejectedAt: new Date().toISOString()
    });

    trackBackendAnalytics({
      event: 'referral_rejected',
      user: req.user,
      req,
      properties: {
        portal_section: req.user.role === 'admin' ? 'owner_admin' : 'manager'
      }
    }).catch(() => {});

    res.json({
      success: true,
      message: `Referral for ${referral.referredName} has been rejected.`
    });
  } catch (err) {
    console.error('Error rejecting referral:', err);
    res.status(500).json({ message: 'Failed to reject referral' });
  }
});

export default router;
