import express from 'express';
import { db } from '../database/db.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import {
  buildCustomerSolarCloudData,
  resolveReferralAssociations,
  getIstDateKey
} from '../utils/solarCloudEngine.js';
import { validateBody } from '../middleware/validate.js';
import {
  solarCloudSettingsSchema,
  solarCloudSyncBodySchema
} from '../schemas/mrsSolarSchemas.js';

const router = express.Router();

/**
 * Helper to fetch or initialize the cloud sync record for a customer.
 */
async function getOrCreateCloudRecord(customerId) {
  let record = await db.findOne('solar_cloud_records', { customerId });
  return record || null;
}

async function upsertCloudRecord(customerId, { devicePlatform = 'Web Browser', syncType = 'auto', syncedCount = 0, autoSyncEnabled } = {}) {
  const nowIso = new Date().toISOString();
  const existing = await db.findOne('solar_cloud_records', { customerId });

  const platformsSet = new Set(Array.isArray(existing?.syncedPlatforms) ? existing.syncedPlatforms : ['Web Browser', 'Android App']);
  if (devicePlatform) platformsSet.add(devicePlatform);

  const event = {
    timestamp: nowIso,
    devicePlatform,
    syncType,
    syncedCount
  };
  const updatedHistory = [event, ...(Array.isArray(existing?.syncHistory) ? existing.syncHistory : [])].slice(0, 20);

  if (existing) {
    return await db.updateOne('solar_cloud_records', { _id: existing._id }, {
      lastSyncedAt: nowIso,
      lastSyncDevice: devicePlatform,
      syncedPlatforms: Array.from(platformsSet),
      autoSyncEnabled: autoSyncEnabled !== undefined ? Boolean(autoSyncEnabled) : (existing.autoSyncEnabled ?? true),
      syncHistory: updatedHistory
    });
  }

  return await db.create('solar_cloud_records', {
    customerId,
    lastSyncedAt: nowIso,
    lastSyncDevice: devicePlatform,
    syncedPlatforms: Array.from(platformsSet),
    autoSyncEnabled: autoSyncEnabled !== undefined ? Boolean(autoSyncEnabled) : true,
    syncIntervalSeconds: 30,
    syncHistory: updatedHistory
  });
}

/**
 * 1. GET /api/solar-cloud/dashboard
 * Returns strictly authorized Solar Cloud dashboard data inside Referral Portal.
 * - Customer role: strictly own account only (403 if requesting another customer).
 * - Admin / Manager role: selected account + fleet overview of referral-linked installations.
 */
router.get('/dashboard', authenticateToken, authorizeRole(['customer', 'admin', 'manager']), async (req, res) => {
  try {
    const role = req.user.role;
    const requestedCustomerId = req.query.customerId ? String(req.query.customerId).trim() : null;
    const referralOnly = req.query.referralOnly === 'true';

    // Strict isolation: customers can NEVER view another customer's solar cloud data
    if (role === 'customer') {
      const ownId = req.user.customerId;
      if (!ownId) {
        return res.status(400).json({ message: 'No solar customer account linked to this user session.' });
      }
      if (requestedCustomerId && requestedCustomerId !== ownId) {
        return res.status(403).json({
          message: 'Access Denied: Customers can only view their own Solar Cloud monitoring data.'
        });
      }

      const [customer, allCustomers, allReferrals, allLeads, cloudRecord] = await Promise.all([
        db.findOne('customers', { customerId: ownId }),
        db.find('customers').catch(() => []),
        db.find('referrals').catch(() => []),
        db.find('leads').catch(() => []),
        getOrCreateCloudRecord(ownId)
      ]);

      if (!customer) {
        return res.status(404).json({ message: 'Customer installation record not found.' });
      }

      const associations = resolveReferralAssociations(allCustomers, allReferrals, allLeads);
      const myAssoc = associations.get(ownId);

      // Expose ONLY customer's own referral code / provenance label (never another customer's solar stats)
      const safeReferralContext = {
        ownReferralCode: `MRS-${ownId.replace(/[^a-zA-Z0-9]/g, '')}`,
        isReferredCustomer: Boolean(myAssoc?.isReferralLinked),
        referredUnderCode: myAssoc?.referralCode || null,
        referralStatus: myAssoc?.referralStatus || null
      };

      const dashboard = buildCustomerSolarCloudData({
        customer,
        cloudRecord,
        referralContext: safeReferralContext
      });

      return res.json({
        authorizedRole: 'customer',
        dashboard,
        fleetOverview: null
      });
    }

    // Admin / Manager access: Monitor fleet & referral-linked solar installations
    const [allCustomers, allReferrals, allLeads, allCloudRecords] = await Promise.all([
      db.find('customers'),
      db.find('referrals').catch(() => []),
      db.find('leads').catch(() => []),
      db.find('solar_cloud_records').catch(() => [])
    ]);

    const associations = resolveReferralAssociations(allCustomers, allReferrals, allLeads);
    const cloudRecordMap = new Map(allCloudRecords.map(r => [r.customerId, r]));

    // Build fleet summaries
    const fleetInstallations = allCustomers.map(c => {
      const assoc = associations.get(c.customerId) || null;
      const cRec = cloudRecordMap.get(c.customerId) || null;
      const cloudSummary = buildCustomerSolarCloudData({
        customer: c,
        cloudRecord: cRec,
        referralContext: assoc
      });

      return {
        customerId: c.customerId,
        fullName: c.fullName,
        district: c.district || 'Thiruvallur',
        solarCapacityKw: cloudSummary.account.solarCapacityKw,
        todayGenerationKwh: cloudSummary.kpis.todayGenerationKwh,
        todayIsActual: cloudSummary.kpis.todayIsActual,
        monthlyGenerationKwh: cloudSummary.kpis.monthlyGenerationKwh,
        totalEbGridExportKwh: cloudSummary.kpis.totalEbGridExportKwh,
        estimatedElectricitySavingsInr: cloudSummary.kpis.estimatedElectricitySavingsInr,
        performancePct: cloudSummary.kpis.solarSystemPerformancePct,
        performanceStatus: cloudSummary.kpis.performanceStatus,
        dropAlertsCount: cloudSummary.aiAnalytics.dropAlerts.length,
        lastSyncedAt: cloudSummary.cloudSync.lastSyncedAt,
        lastSyncDevice: cloudSummary.cloudSync.lastSyncDevice,
        hasLiveHardwareMeter: cloudSummary.account.hasLiveHardwareMeter,
        isReferralLinked: Boolean(assoc?.isReferralLinked),
        referralLinkInfo: assoc
      };
    });

    const filteredList = referralOnly
      ? fleetInstallations.filter(i => i.isReferralLinked)
      : fleetInstallations;

    // Select active customer to inspect
    let targetCustomer = null;
    if (requestedCustomerId) {
      targetCustomer = allCustomers.find(c => c.customerId === requestedCustomerId);
    } else if (filteredList.length > 0) {
      targetCustomer = allCustomers.find(c => c.customerId === filteredList[0].customerId);
    } else if (allCustomers.length > 0) {
      targetCustomer = allCustomers[0];
    }

    let selectedDashboard = null;
    if (targetCustomer) {
      const targetAssoc = associations.get(targetCustomer.customerId) || null;
      selectedDashboard = buildCustomerSolarCloudData({
        customer: targetCustomer,
        cloudRecord: cloudRecordMap.get(targetCustomer.customerId) || null,
        referralContext: {
          ownReferralCode: `MRS-${targetCustomer.customerId.replace(/[^a-zA-Z0-9]/g, '')}`,
          isReferredCustomer: Boolean(targetAssoc?.isReferralLinked),
          referredUnderCode: targetAssoc?.referralCode || null,
          referrerCustomerId: targetAssoc?.referrerCustomerId || null,
          referrerName: targetAssoc?.referrerName || null,
          referralStatus: targetAssoc?.referralStatus || null
        }
      });
    }

    const fleetOverview = {
      totalInstallations: fleetInstallations.length,
      referralLinkedCount: fleetInstallations.filter(i => i.isReferralLinked).length,
      activeDropAlertsCount: fleetInstallations.filter(i => i.dropAlertsCount > 0).length,
      totalFleetCapacityKw: Math.round(fleetInstallations.reduce((s, i) => s + (Number(i.solarCapacityKw) || 0), 0) * 10) / 10,
      installations: fleetInstallations
    };

    res.json({
      authorizedRole: role,
      dashboard: selectedDashboard,
      fleetOverview
    });
  } catch (err) {
    console.error('Solar Cloud dashboard error:', err);
    res.status(500).json({ message: 'Failed to load Solar Cloud monitoring data.' });
  }
});

/**
 * 2. POST /api/solar-cloud/sync
 * Synchronizes solar generation readings (real-time or offline batch) between Website, Android App & Cloud Storage.
 */
router.post('/sync', authenticateToken, authorizeRole(['customer', 'admin', 'manager']), validateBody(solarCloudSyncBodySchema), async (req, res) => {
  try {
    const role = req.user.role;
    const { customerId: requestedId, readings, reading, devicePlatform = 'Web Browser', syncType = 'manual' } = req.body;

    let targetCustomerId = requestedId;
    if (role === 'customer') {
      if (requestedId && requestedId !== req.user.customerId) {
        return res.status(403).json({
          message: 'Access Denied: Cannot synchronize Solar Cloud readings for another customer.'
        });
      }
      targetCustomerId = req.user.customerId;
    }

    if (!targetCustomerId) {
      return res.status(400).json({ message: 'Customer ID is required for Solar Cloud synchronization.' });
    }

    const customer = await db.findOne('customers', { customerId: targetCustomerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer solar account not found.' });
    }

    // Normalize incoming single or batch offline readings
    const incomingList = [];
    if (Array.isArray(readings)) {
      incomingList.push(...readings);
    } else if (reading && typeof reading === 'object') {
      incomingList.push(reading);
    }

    const logs = Array.isArray(customer.solarLogs) ? [...customer.solarLogs] : [];
    let syncedCount = 0;

    for (const item of incomingList) {
      if (!item || item.unitsGenerated === undefined || item.unitsGenerated === null || item.unitsGenerated === '') {
        continue;
      }
      const logDate = item.date || getIstDateKey();
      const unitsGen = Math.max(0, Number(item.unitsGenerated) || 0);
      const runtime = item.runtimeHours !== undefined && item.runtimeHours !== '' ? Number(item.runtimeHours) : 7.5;
      const consumed = item.unitsConsumed !== undefined && item.unitsConsumed !== ''
        ? Math.max(0, Number(item.unitsConsumed))
        : Math.round(unitsGen * 0.68 * 10) / 10;
      const exported = item.gridExport !== undefined && item.gridExport !== ''
        ? Math.max(0, Number(item.gridExport))
        : Math.max(0, Math.round((unitsGen - consumed) * 10) / 10);
      const imported = item.gridImport !== undefined && item.gridImport !== ''
        ? Math.max(0, Number(item.gridImport))
        : Math.round(consumed * 0.40 * 10) / 10;

      const entry = {
        date: logDate,
        unitsGenerated: Math.round(unitsGen * 10) / 10,
        runtimeHours: Math.round(runtime * 10) / 10,
        unitsConsumed: Math.round(consumed * 10) / 10,
        gridExport: Math.round(exported * 10) / 10,
        gridImport: Math.round(imported * 10) / 10,
        notes: item.notes || `Synced from ${devicePlatform}`,
        devicePlatform: item.devicePlatform || devicePlatform,
        syncedFromOffline: Boolean(item.syncedFromOffline),
        isActual: true,
        loggedAt: item.recordedAt || new Date().toISOString(),
        loggedBy: req.user.username || req.user.customerId
      };

      const existingIdx = logs.findIndex(l => l.date === logDate);
      if (existingIdx >= 0) {
        logs[existingIdx] = { ...logs[existingIdx], ...entry };
      } else {
        logs.push(entry);
      }
      syncedCount++;
    }

    if (syncedCount > 0) {
      logs.sort((a, b) => new Date(b.date) - new Date(a.date));
      await db.updateOne('customers', { _id: customer._id }, { solarLogs: logs });
    }

    const updatedCloudRecord = await upsertCloudRecord(targetCustomerId, {
      devicePlatform,
      syncType: syncedCount > 0 ? (incomingList.some(r => r.syncedFromOffline) ? 'offline_flush' : syncType) : 'cloud_refresh',
      syncedCount
    });

    const refreshedCustomer = await db.findOne('customers', { _id: customer._id });
    const dashboard = buildCustomerSolarCloudData({
      customer: refreshedCustomer,
      cloudRecord: updatedCloudRecord
    });

    res.json({
      success: true,
      syncedCount,
      lastSyncedAt: updatedCloudRecord.lastSyncedAt,
      devicePlatform,
      message: syncedCount > 0
        ? `Synced ${syncedCount} solar reading(s) from ${devicePlatform} to Cloud.`
        : `Solar Cloud synchronized with ${devicePlatform}.`,
      dashboard
    });
  } catch (err) {
    console.error('Solar Cloud sync error:', err);
    res.status(500).json({ message: 'Failed to synchronize Solar Cloud data.' });
  }
});

/**
 * 3. POST /api/solar-cloud/settings
 * Updates cloud auto-sync preferences cleanly across devices.
 */
router.post('/settings', authenticateToken, authorizeRole(['customer', 'admin', 'manager']), validateBody(solarCloudSettingsSchema), async (req, res) => {
  try {
    const role = req.user.role;
    const { customerId: requestedId, autoSyncEnabled, devicePlatform = 'Web Browser' } = req.body;

    if (role === 'customer' && requestedId && requestedId !== req.user.customerId) {
      return res.status(403).json({ message: 'Access Denied' });
    }
    const targetId = role === 'customer' ? req.user.customerId : (requestedId || req.user.customerId);
    if (!targetId) {
      return res.status(400).json({ message: 'Customer ID is required.' });
    }

    const updatedRecord = await upsertCloudRecord(targetId, {
      devicePlatform,
      syncType: 'settings_update',
      autoSyncEnabled: Boolean(autoSyncEnabled)
    });

    res.json({
      success: true,
      autoSyncEnabled: updatedRecord.autoSyncEnabled,
      lastSyncedAt: updatedRecord.lastSyncedAt
    });
  } catch (err) {
    console.error('Solar Cloud settings error:', err);
    res.status(500).json({ message: 'Failed to update Solar Cloud sync preferences.' });
  }
});

/**
 * 4. GET /api/solar-cloud/report
 * Generates & stores an automated monthly solar report snapshot in cloud DB + downloadable CSV.
 */
router.get('/report', authenticateToken, authorizeRole(['customer', 'admin', 'manager']), async (req, res) => {
  try {
    const role = req.user.role;
    const requestedId = req.query.customerId ? String(req.query.customerId).trim() : null;

    if (role === 'customer' && requestedId && requestedId !== req.user.customerId) {
      return res.status(403).json({ message: 'Access Denied: Cannot generate report for another customer.' });
    }

    const targetId = role === 'customer' ? req.user.customerId : requestedId;
    if (!targetId) {
      return res.status(400).json({ message: 'Customer ID required to generate monthly report.' });
    }

    const [customer, cloudRecord] = await Promise.all([
      db.findOne('customers', { customerId: targetId }),
      getOrCreateCloudRecord(targetId)
    ]);

    if (!customer) {
      return res.status(404).json({ message: 'Customer account not found.' });
    }

    const dashboard = buildCustomerSolarCloudData({ customer, cloudRecord });
    const report = dashboard.aiAnalytics.monthlyReport;

    // Persist snapshot into cloud reports table
    await db.create('solar_cloud_reports', {
      ...report,
      generatedBy: req.user.username || req.user.customerId,
      generatedRole: role
    }).catch(() => {});

    res.json({
      success: true,
      report
    });
  } catch (err) {
    console.error('Solar Cloud report error:', err);
    res.status(500).json({ message: 'Failed to generate automated monthly Solar Cloud report.' });
  }
});

export default router;
