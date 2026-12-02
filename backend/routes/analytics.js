import express from 'express';
import { db } from '../database/db.js';
import { authenticateToken, authorizeRole, optionalAuthenticateToken } from '../middleware/auth.js';
import {
  createPseudonymousId,
  ensureFeatureFlagsSeeded,
  getEvaluatedFlagsForActor,
  getPostHogStatus,
  isRequestConsentDenied,
  trackBackendAnalytics
} from '../utils/posthog.js';
import { ALLOWED_ANALYTICS_EVENTS } from '../utils/analyticsPrivacy.js';

const router = express.Router();

/**
 * 1. POST /api/analytics/event
 * Public/Authenticated privacy-safe telemetry ingestion endpoint.
 * Strictly validates consent headers, event allowlist, and PII scrubbing.
 */
router.post('/event', optionalAuthenticateToken, async (req, res) => {
  try {
    if (isRequestConsentDenied(req)) {
      return res.json({ accepted: false, reason: 'privacy_preference_opted_out' });
    }

    const { event, distinctId, properties } = req.body || {};
    if (!event || !ALLOWED_ANALYTICS_EVENTS.has(event)) {
      return res.status(400).json({ message: 'Unsupported analytics event name' });
    }

    const result = await trackBackendAnalytics({
      event,
      req,
      user: req.user,
      distinctId,
      properties: properties || {}
    });

    res.json({ accepted: Boolean(result.tracked), ...result });
  } catch (err) {
    res.status(500).json({ message: 'Analytics ingest failed' });
  }
});

/**
 * 2. GET /api/analytics/flags
 * Evaluates controlled feature rollout flags safely for the current user/visitor.
 */
router.get('/flags', optionalAuthenticateToken, async (req, res) => {
  try {
    const role = req.user?.role || 'public';
    const pseudoId = req.user
      ? createPseudonymousId(req.user)
      : createPseudonymousId(req.headers['x-request-id'] || 'public_visitor', 'public');

    const { flags, records } = await getEvaluatedFlagsForActor({ distinctId: pseudoId, role });
    res.json({
      flags,
      metadata: records.map((f) => ({
        key: f.key,
        name: f.name,
        enabled: flags[f.key]
      }))
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to load feature flags' });
  }
});

/**
 * 3. GET /api/analytics/overview
 * Strictly restricted to Authorized Owner Accounts (`role === 'admin'`).
 */
router.get('/overview', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const [rawEvents, flags, referrals, tasks, projects, leads, customers] = await Promise.all([
      db.find('analytics_events').catch(() => []),
      ensureFeatureFlagsSeeded(),
      db.find('referrals').catch(() => []),
      db.find('tasks').catch(() => []),
      db.find('solar_projects').catch(() => []),
      db.find('leads').catch(() => []),
      db.find('customers').catch(() => [])
    ]);

    const events = (rawEvents || []).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    const uniqueActors = new Set(events.map((e) => e.distinctId));

    const countByEvent = (names) =>
      events.filter((e) => names.includes(e.event)).length;

    const websiteVisits = countByEvent(['$pageview', 'website_visit', 'page_navigation']);
    const customerPortalEvents = countByEvent([
      'customer_portal_viewed',
      'customer_folder_switched',
      'customer_solar_cloud_viewed',
      'customer_solar_cloud_synced',
      'customer_calculator_opened',
      'customer_service_modal_opened',
      'customer_statement_viewed'
    ]);
    const managerUsageEvents = countByEvent([
      'manager_dashboard_viewed',
      'manager_tab_switched',
      'manager_task_assigned',
      'manager_task_approved',
      'manager_task_rejected',
      'manager_referral_reviewed'
    ]);
    const workerTaskEvents = countByEvent([
      'worker_dashboard_viewed',
      'worker_tab_switched',
      'worker_task_started',
      'worker_task_submitted',
      'worker_task_approved',
      'worker_task_rejected',
      'worker_attendance_punched'
    ]);
    const referralVisitCount = countByEvent(['referral_portal_visited']);
    const referralCalcCount = countByEvent(['referral_calculator_used']);
    const referralSubmittedCount = Math.max(
      countByEvent(['referral_submitted', 'referral_lead_submitted']),
      (referrals || []).length + (leads || []).filter((l) => l.referralCode).length
    );
    const referralApprovedCount = Math.max(
      countByEvent(['referral_conversion_confirmed']),
      (referrals || []).filter((r) => r.status === 'approved').length
    );

    const milestoneCompletions = countByEvent([
      'installation_milestone_completed',
      'installation_project_completed',
      'subsidy_milestone_updated'
    ]);

    // Calculate milestone pipeline across projects directly too
    let projectMilestonesDone = 0;
    let projectMilestonesTotal = 0;
    for (const p of projects || []) {
      const ms = Array.isArray(p.milestones) ? p.milestones : [];
      projectMilestonesTotal += ms.length;
      projectMilestonesDone += ms.filter((m) => m.status === 'Completed').length;
    }

    // Portal usage breakdown by section
    const portalBreakdownMap = {
      'Customer Portal': 0,
      'Manager Dashboard': 0,
      'Worker Portal': 0,
      'Referral Website': 0,
      'Owner Portal': 0
    };
    for (const ev of events) {
      const sec = ev.properties?.portal_section;
      if (sec === 'customer' || ev.role === 'customer') portalBreakdownMap['Customer Portal']++;
      else if (sec === 'manager' || ev.role === 'manager') portalBreakdownMap['Manager Dashboard']++;
      else if (sec === 'worker' || ev.role === 'worker') portalBreakdownMap['Worker Portal']++;
      else if (sec === 'referral_portal' || ev.event.startsWith('referral_')) portalBreakdownMap['Referral Website']++;
      else if (sec === 'owner_admin' || ev.role === 'admin') portalBreakdownMap['Owner Portal']++;
    }

    // Top navigation paths (privacy-safe paths only)
    const pathCounts = {};
    for (const ev of events) {
      const p = ev.properties?.path || ev.properties?.$pathname;
      if (p) {
        pathCounts[p] = (pathCounts[p] || 0) + 1;
      }
    }
    const topRoutes = Object.entries(pathCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([routePath, visits]) => ({ routePath, visits }));

    // Feature adoption metrics across real application features
    const featureAdoption = [
      {
        feature: 'Solar Cloud Monitoring & Sync',
        eventsCount:
          countByEvent(['customer_solar_cloud_viewed', 'customer_solar_cloud_synced']) +
          (customers || []).filter((c) => Array.isArray(c.solarLogs) && c.solarLogs.length > 0).length,
        targetSegment: 'Customers & Owners'
      },
      {
        feature: 'PM Surya Ghar ROI Calculator',
        eventsCount: countByEvent(['referral_calculator_used', 'customer_calculator_opened']),
        targetSegment: 'Public Visitors & Referrers'
      },
      {
        feature: 'Worker Task Completion Workflow',
        eventsCount:
          countByEvent(['worker_task_submitted', 'worker_task_approved']) +
          (tasks || []).filter((t) => t.status === 'Approved').length,
        targetSegment: 'Field Workers & Managers'
      },
      {
        feature: 'Installation Milestone Tracker',
        eventsCount: Math.max(milestoneCompletions, projectMilestonesDone),
        targetSegment: 'Installations & Commissioning'
      },
      {
        feature: 'Manager Tab & Team Operations',
        eventsCount: managerUsageEvents,
        targetSegment: 'Operations Managers'
      }
    ];

    // User journeys
    const journeys = [
      {
        name: 'Referral Acquisition & Conversion Funnel',
        steps: [
          { label: 'Referral Portal Visits', count: Math.max(referralVisitCount, events.filter((e) => (e.properties?.path || e.properties?.$pathname) === '/referral').length) },
          { label: 'ROI Calculator Used', count: referralCalcCount },
          { label: 'Lead / Referral Submitted', count: referralSubmittedCount },
          { label: 'Confirmed EMI Waiver Conversions', count: referralApprovedCount }
        ]
      },
      {
        name: 'Field Installation & Task Execution Journey',
        steps: [
          { label: 'Tasks Started by Workers', count: countByEvent(['worker_task_started']) },
          { label: 'Tasks Submitted for Review', count: countByEvent(['worker_task_submitted']) },
          { label: 'Manager/Owner Approved', count: Math.max(countByEvent(['worker_task_approved']), (tasks || []).filter((t) => t.status === 'Approved').length) },
          { label: 'Project Milestones Completed', count: Math.max(countByEvent(['installation_milestone_completed']), projectMilestonesDone) }
        ]
      }
    ];

    res.json({
      posthog: getPostHogStatus(),
      summary: {
        totalTrackedEvents: events.length,
        uniquePseudonymousActors: uniqueActors.size,
        websiteVisits,
        customerPortalEvents,
        managerUsageEvents,
        workerTaskEvents,
        referralSubmittedCount,
        referralApprovedCount,
        referralConversionRatePct:
          referralSubmittedCount > 0 ? Math.round((referralApprovedCount / referralSubmittedCount) * 100) : 0,
        installationMilestonesCompleted: Math.max(countByEvent(['installation_milestone_completed']), projectMilestonesDone),
        totalProjectMilestones: projectMilestonesTotal,
        activeFeatureFlagsCount: flags.filter((f) => f.enabled).length
      },
      portalBreakdown: Object.entries(portalBreakdownMap).map(([portal, count]) => ({ portal, count })),
      topRoutes,
      featureAdoption,
      journeys,
      featureFlags: flags,
      recentEvents: events.slice(0, 20).map((e) => ({
        _id: e._id,
        event: e.event,
        role: e.role,
        distinctId: e.distinctId,
        properties: e.properties,
        timestamp: e.timestamp
      })),
      privacyCompliance: {
        piiScrubbingEnabled: true,
        autocaptureDisabled: true,
        sessionRecordingDisabled: true,
        pseudonymousIdentifiersOnly: true,
        excludedCategories: ['Passwords', 'OTPs', 'Payment/UPI/UTR details', 'KYC Documents', 'Raw Names/Mobiles/Emails']
      }
    });
  } catch (err) {
    console.error('[Analytics Overview Error]:', err);
    res.status(500).json({ message: 'Failed to load product analytics dashboard' });
  }
});

/**
 * 4. PUT /api/analytics/feature-flags/:key
 * Owner-only controlled feature rollout updates (enable/disable, percentage rollout, target roles).
 */
router.put('/feature-flags/:key', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const key = req.params.key;
    const { enabled, rolloutPercentage, targetRoles } = req.body || {};

    await ensureFeatureFlagsSeeded();
    const existing = await db.findOne('feature_flags', { key });
    if (!existing) {
      return res.status(404).json({ message: 'Feature flag not found' });
    }

    const updatePayload = {
      updatedBy: createPseudonymousId(req.user),
      updatedAt: new Date().toISOString()
    };
    if (typeof enabled === 'boolean') updatePayload.enabled = enabled;
    if (rolloutPercentage !== undefined) {
      updatePayload.rolloutPercentage = Math.max(0, Math.min(100, Number(rolloutPercentage) || 0));
    }
    if (Array.isArray(targetRoles)) {
      updatePayload.targetRoles = targetRoles.filter((r) =>
        ['admin', 'manager', 'worker', 'customer', 'public', 'all'].includes(String(r))
      );
    }

    const updated = await db.updateOne('feature_flags', { _id: existing._id }, updatePayload);

    await trackBackendAnalytics({
      event: 'feature_flag_updated',
      user: req.user,
      req,
      skipConsentCheck: true,
      properties: {
        flag_key: key,
        enabled: updated.enabled,
        rollout_percentage: updated.rolloutPercentage
      }
    });

    res.json({ success: true, flag: updated });
  } catch (err) {
    res.status(500).json({ message: 'Failed to update feature flag' });
  }
});

/**
 * 5. POST /api/analytics/test-event
 * Owner-only controlled analytics verification trigger.
 */
router.post('/test-event', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const result = await trackBackendAnalytics({
      event: 'posthog_controlled_test',
      user: req.user,
      req,
      skipConsentCheck: true,
      properties: {
        portal_section: 'owner_admin',
        diagnostic_tag: 'controlled_verification',
        ...(req.body?.properties || {})
      }
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ message: 'Failed to emit controlled analytics test event' });
  }
});

export default router;
