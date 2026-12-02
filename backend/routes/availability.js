import express from 'express';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import {
  ensureUptimeRobotMonitors,
  getOwnerAvailabilityDashboard,
  handleUptimeRobotWebhook,
  runAvailabilityProbe
} from '../utils/uptimeMonitor.js';
import { dispatchAvailabilityNotification } from '../utils/uptimeMonitor.js';

const router = express.Router();

/**
 * 1. GET /api/availability/status
 * Strictly Owner-only live availability overview showing Frontend, Backend, DB status, history, and incidents.
 */
router.get('/status', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const dashboard = await getOwnerAvailabilityDashboard();
    res.json(dashboard);
  } catch (err) {
    console.error('[Availability Status Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to load availability status' });
  }
});

/**
 * 2. POST /api/availability/probe
 * Triggers an immediate multi-layer HTTP + Database availability check.
 */
router.post('/probe', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { frontendUrl, backendHealthUrl } = req.body || {};
    const result = await runAvailabilityProbe({
      triggeredBy: 'owner_manual_probe',
      frontendUrl: typeof frontendUrl === 'string' && frontendUrl.startsWith('http') ? frontendUrl : undefined,
      backendHealthUrl: typeof backendHealthUrl === 'string' && backendHealthUrl.startsWith('http') ? backendHealthUrl : undefined,
      sendAlerts: true
    });
    const dashboard = await getOwnerAvailabilityDashboard();
    res.json({ success: true, latestProbe: result.snapshot, transitions: result.transitions, dashboard });
  } catch (err) {
    console.error('[Availability Probe Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to run availability check' });
  }
});

/**
 * 3. POST /api/availability/uptimerobot/provision
 * Creates/syncs MRS SOLAR Frontend & Backend monitors in UptimeRobot using UPTIMEROBOT_API_KEY.
 */
router.post('/uptimerobot/provision', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const result = await ensureUptimeRobotMonitors();
    const statusCode = result.configured ? 200 : 400;
    res.status(statusCode).json(result);
  } catch (err) {
    console.error('[UptimeRobot Provision Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to sync UptimeRobot monitors' });
  }
});

/**
 * 4. POST /api/availability/test-alert
 * Controlled verification trigger testing downtime and recovery notifications cleanly.
 */
router.post('/test-alert', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const serviceKey = ['frontend', 'backend', 'database'].includes(req.body?.serviceKey)
      ? req.body.serviceKey
      : 'backend';
    const serviceLabel =
      serviceKey === 'frontend'
        ? 'Frontend Website'
        : serviceKey === 'database'
          ? 'Database Connectivity'
          : 'Backend API (/api/health)';

    const downAlert = await dispatchAvailabilityNotification({
      type: 'downtime',
      serviceKey,
      serviceLabel,
      httpStatus: 503,
      source: 'controlled_owner_test',
      isTest: true
    });

    const recoveryAlert = await dispatchAvailabilityNotification({
      type: 'recovery',
      serviceKey,
      serviceLabel,
      httpStatus: 200,
      durationSeconds: 12,
      source: 'controlled_owner_test',
      isTest: true
    });

    res.json({
      success: true,
      downAlert,
      recoveryAlert
    });
  } catch (err) {
    console.error('[Availability Test Alert Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to trigger controlled downtime/recovery test alerts' });
  }
});

/**
 * 5. GET & POST /api/availability/webhook
 * Incoming UptimeRobot Downtime (alertType=1) and Recovery (alertType=2) webhook receiver.
 */
async function webhookHandler(req, res) {
  try {
    const configuredSecret = (process.env.UPTIMEROBOT_WEBHOOK_SECRET || '').trim();
    if (!configuredSecret) {
      return res.status(503).json({ message: 'Availability webhook secret is not configured' });
    }

    const supplied = String(req.headers['x-uptimerobot-secret'] || req.query?.secret || req.body?.secret || '').trim();
    if (!supplied || supplied !== configuredSecret) {
      return res.status(403).json({ message: 'Invalid webhook secret' });
    }

    const payload = { ...(req.query || {}), ...(req.body || {}) };
    const result = await handleUptimeRobotWebhook({ payload });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[Availability Webhook Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to process availability webhook' });
  }
}

router.post('/webhook', webhookHandler);
router.get('/webhook', webhookHandler);

export default router;
