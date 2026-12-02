import express from 'express';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import { db } from '../database/db.js';
import { buildRbacLocationSets, normalizeDistrictName } from '../utils/locationEngine.js';
import {
  ensureInventorySeeded,
  generateBrandedExcelReport,
  parseAndValidateDateRange,
  REPORT_TYPES,
  ROLE_REPORT_PERMISSIONS
} from '../utils/excelReports.js';
import { validateBody } from '../middleware/validate.js';
import { inventoryUpdateSchema } from '../schemas/mrsSolarSchemas.js';

const router = express.Router();

const REPORT_CATALOG_DEFINITIONS = [
  {
    type: 'customers',
    title: 'Customer Records & EMI Summary',
    description: 'Customer profiles, kW capacities, district breakdown, and EMI payment completion progress.',
    sheetNames: ['Customer Records'],
    roles: ['admin', 'manager']
  },
  {
    type: 'worker_performance',
    title: 'Worker Performance Report',
    description: 'Field technician task loads, approval rates, monthly target achievements, and attendance logs.',
    sheetNames: ['Worker Performance'],
    roles: ['admin', 'manager']
  },
  {
    type: 'installation_progress',
    title: 'Installation Progress Report',
    description: 'Solar system lifecycle stages (Survey to Net Metering), kW deployed, and milestone completion.',
    sheetNames: ['Installation Progress'],
    roles: ['admin', 'manager']
  },
  {
    type: 'solar_generation',
    title: 'Solar Generation & Cloud Savings',
    description: 'Daily/monthly solar kWh generated, EB grid export units, net savings (₹), and plant health.',
    sheetNames: ['Solar Generation'],
    roles: ['admin', 'manager']
  },
  {
    type: 'emi_collections',
    title: 'EMI Collection & Outstanding Ledger',
    description: 'Confidential owner financial report: principal EMIs, late fees, rebates, and paid receipt audit.',
    sheetNames: ['EMI Collections', 'Payment Receipts'],
    roles: ['admin']
  },
  {
    type: 'inventory',
    title: 'Warehouse Inventory & Valuation',
    description: 'Live solar panels, inverters, ACDB/DCDB electricals, net meters, stock health alerts, and ₹ valuation.',
    sheetNames: ['Inventory & Stock'],
    roles: ['admin', 'manager']
  },
  {
    type: 'referrals',
    title: 'Referrals & Commission Payouts',
    description: 'Referral conversions, progressive tiers (₹1,000–₹2,500), approval rate, and EMI waiver status.',
    sheetNames: ['Referrals & Commissions'],
    roles: ['admin', 'manager']
  },
  {
    type: 'consolidated',
    title: 'Consolidated Executive Workbook',
    description: 'All-in-one multi-sheet MRS SOLAR workbook containing every operational, generation, and financial tab.',
    sheetNames: [
      'Customer Records',
      'Worker Performance',
      'Installation Progress',
      'Solar Generation',
      'EMI Collections',
      'Payment Receipts',
      'Inventory & Stock',
      'Referrals & Commissions'
    ],
    roles: ['admin']
  }
];

/**
 * GET /api/reports/catalog
 * Returns role-permitted Excel report definitions and RBAC-scoped customer/district filter choices.
 */
router.get('/catalog', authenticateToken, authorizeRole(['admin', 'manager']), async (req, res) => {
  try {
    const role = String(req.user?.role || '').toLowerCase();
    const allowedSet = ROLE_REPORT_PERMISSIONS[role] || new Set();

    const [customers, employees, tasks, projects, assignments] = await Promise.all([
      db.find('customers').catch(() => []),
      db.find('employees').catch(() => []),
      db.find('tasks').catch(() => []),
      db.find('solar_projects').catch(() => []),
      db.find('customer_assignments').catch(() => [])
    ]);

    const scope = buildRbacLocationSets({
      user: req.user,
      customers: customers || [],
      employees: employees || [],
      tasks: tasks || [],
      projects: projects || [],
      assignments: assignments || []
    });

    const visibleCustomers = (customers || [])
      .filter((c) => scope.fullAccess || scope.allowedCustomerIds.has(c.customerId))
      .map((c) => ({
        customerId: c.customerId,
        fullName: c.fullName || c.customerId,
        district: normalizeDistrictName(c.district || c.city, 'Thiruvallur')
      }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName));

    const districtSet = new Set(visibleCustomers.map((c) => c.district));
    if (scope.fullAccess) {
      ['Thiruvallur', 'Chennai', 'Kanchipuram', 'Chengalpattu', 'Vellore', 'Coimbatore', 'Madurai'].forEach((d) =>
        districtSet.add(d)
      );
    }

    const reports = REPORT_CATALOG_DEFINITIONS.filter((def) => allowedSet.has(def.type));

    res.json({
      role,
      scope: scope.fullAccess ? 'organization_wide' : 'assigned_team_only',
      reports,
      districts: Array.from(districtSet).sort(),
      customers: visibleCustomers
    });
  } catch (err) {
    console.error('[Reports Catalog Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to load Excel report catalog' });
  }
});

/**
 * GET /api/reports/export
 * Generates and streams a branded XLSX workbook with strict RBAC & YYYY-MM-DD date validation.
 * Query params: reportType (required), fromDate, toDate, district, customerId, managerId
 */
router.get('/export', authenticateToken, async (req, res) => {
  try {
    const {
      reportType = '',
      fromDate = '',
      toDate = '',
      district = 'all',
      customerId = '',
      managerId = ''
    } = req.query;

    const cleanType = String(reportType || '').trim().toLowerCase();
    if (!cleanType || !REPORT_TYPES.includes(cleanType)) {
      return res.status(400).json({
        message: `Invalid or missing reportType. Supported types: ${REPORT_TYPES.join(', ')}`,
        code: 'INVALID_REPORT_TYPE'
      });
    }

    const dateCheck = parseAndValidateDateRange(fromDate, toDate);
    if (!dateCheck.valid) {
      return res.status(400).json({
        message: dateCheck.error,
        code: 'INVALID_DATE_RANGE'
      });
    }

    const result = await generateBrandedExcelReport({
      user: req.user,
      reportType: cleanType,
      fromDate,
      toDate,
      district,
      customerId,
      managerIdFilter: managerId
    });

    await db.create('audit_logs', {
      action: 'EXCEL_REPORT_EXPORTED',
      actorId: req.user.employeeId || req.user.customerId || req.user.userId || req.user.username || 'unknown',
      actorRole: req.user.role,
      reportType: result.reportType,
      dateRange: result.dateRange,
      districtFilter: district || 'all',
      customerFilter: customerId || '',
      timestamp: new Date().toISOString()
    }).catch(() => {});

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Report-Type', result.reportType);
    return res.status(200).send(result.buffer);
  } catch (err) {
    if (err?.statusCode === 400 || err?.statusCode === 403) {
      return res.status(err.statusCode).json({
        message: err.message,
        code: err.code || 'REPORT_EXPORT_ERROR'
      });
    }
    console.error('[Excel Report Export Error]:', err?.message || err);
    return res.status(500).json({ message: 'Failed to generate Excel report' });
  }
});

/**
 * GET /api/reports/inventory
 * Returns persisted warehouse inventory SKUs (seeding default MRS SOLAR stock on first call).
 */
router.get('/inventory', authenticateToken, authorizeRole(['admin', 'manager']), async (req, res) => {
  try {
    const items = await ensureInventorySeeded();
    const sorted = [...items].sort((a, b) => String(a.skuId || a.id || '').localeCompare(String(b.skuId || b.id || '')));
    res.json({
      items: sorted,
      count: sorted.length,
      updatedAt: sorted.reduce((latest, i) => (i.updatedAt && i.updatedAt > latest ? i.updatedAt : latest), '')
    });
  } catch (err) {
    console.error('[Inventory Fetch Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to load warehouse inventory' });
  }
});

/**
 * PUT /api/reports/inventory/:skuId
 * Persists warehouse stock count adjustments from the Manager Inventory Tracker into the database.
 */
router.put('/inventory/:skuId', authenticateToken, authorizeRole(['admin', 'manager']), validateBody(inventoryUpdateSchema), async (req, res) => {
  try {
    const skuId = String(req.params.skuId || '').trim();
    if (!skuId) {
      return res.status(400).json({ message: 'Valid SKU ID is required' });
    }

    const items = await ensureInventorySeeded();
    const existing = items.find((i) => i.skuId === skuId || i.id === skuId);
    if (!existing) {
      return res.status(404).json({ message: `Inventory SKU "${skuId}" not found` });
    }

    let nextStock;
    if (req.body.stock !== undefined && req.body.stock !== null && req.body.stock !== '') {
      nextStock = Number(req.body.stock);
    } else if (req.body.delta !== undefined && req.body.delta !== null) {
      const current = Number(existing.stock ?? existing.quantity ?? 0);
      nextStock = current + Number(req.body.delta);
    } else {
      return res.status(400).json({ message: 'Provide either "stock" or "delta" value' });
    }

    if (!Number.isFinite(nextStock) || nextStock < 0) {
      return res.status(400).json({ message: 'Stock quantity must be a non-negative number' });
    }

    const cleanStock = Math.floor(nextStock);
    const nowIso = new Date().toISOString();
    const updated = await db.updateOne(
      'inventory',
      { _id: existing._id },
      {
        stock: cleanStock,
        quantity: cleanStock,
        updatedAt: nowIso,
        updatedBy: req.user.employeeId || req.user.username || req.user.role
      }
    );

    res.json({
      message: 'Warehouse stock updated',
      item: updated
    });
  } catch (err) {
    console.error('[Inventory Update Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to update warehouse inventory' });
  }
});

export default router;
