import express from 'express';
import { verifyAndProcessResendWebhook } from '../utils/email.js';
import { getPayoutProviderConfig, verifyPayoutWebhookSignature } from '../utils/payoutProvider.js';
import { reconcilePayoutWebhookEvent } from '../utils/salaryPerformanceEngine.js';

const router = express.Router();

/**
 * POST /api/webhooks/resend
 * Verifies Svix/Resend cryptographic signature (svix-id, svix-timestamp, svix-signature)
 * using RESEND_WEBHOOK_SECRET before updating delivery status/failure logs.
 */
router.post('/resend', async (req, res) => {
  try {
    const rawBody =
      typeof req.rawBody === 'string'
        ? req.rawBody
        : Buffer.isBuffer(req.body)
          ? req.body.toString('utf8')
          : '';

    const result = await verifyAndProcessResendWebhook({
      rawBody,
      headers: req.headers
    });

    if (!result.ok) {
      return res.status(result.statusCode || 401).json({
        success: false,
        message: result.error || 'Webhook verification failed'
      });
    }

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    console.error('[Resend Webhook Route Error]:', err?.message || err);
    return res.status(500).json({ success: false, message: 'Failed to process Resend webhook event' });
  }
});

/**
 * POST /api/webhooks/payout (or /api/webhooks/payout/:provider)
 * Verifies Cashfree Payouts V2 / RazorpayX / Sandbox HMAC-SHA256 webhook signature
 * against exact rawBody before reconciling payout transactions & payroll statuses.
 */
router.post(['/payout', '/payout/:provider'], async (req, res) => {
  try {
    const cfg = await getPayoutProviderConfig();
    const provider = req.params.provider || cfg.effectiveChannel;
    const rawBody =
      typeof req.rawBody === 'string'
        ? req.rawBody
        : Buffer.isBuffer(req.body)
          ? req.body.toString('utf8')
          : JSON.stringify(req.body || {});

    const sigCheck = await verifyPayoutWebhookSignature({
      provider,
      rawBody,
      headers: req.headers
    });

    const outcome = await reconcilePayoutWebhookEvent({
      provider,
      payload: req.body || {},
      signatureValid: sigCheck.valid
    });

    if (!sigCheck.valid) {
      return res.status(sigCheck.statusCode || 401).json({
        success: false,
        message: sigCheck.error || 'Webhook signature verification failed'
      });
    }

    return res.status(200).json({ success: true, ...outcome });
  } catch (err) {
    console.error('[Payout Webhook Route Error]:', err?.message || err);
    return res.status(500).json({ success: false, message: 'Failed to process payout webhook event' });
  }
});

export default router;
